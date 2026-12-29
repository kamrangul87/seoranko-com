import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryFindingsStore, resetMemoryFindingsStore, useMemoryFindingsStore } from './index'
import { runScheduledRecrawlPass } from './scheduled-recrawl'
import {
  alertOverdueScheduledCrawls,
  dueRecrawlSites,
  nextCrawlAfter,
  overdueScheduledCrawls,
  planCrawlSchedule,
  type RecrawlSite,
  type SchedulePatch,
  type ScheduledRunLite,
} from './scheduled-recrawl-due'

const { startCrawlRun } = vi.hoisted(() => ({ startCrawlRun: vi.fn() }))
vi.mock('./orchestrator', async (original) => ({ ...(await original<object>()), startCrawlRun }))
vi.mock('./rate-limit', async (original) => ({
  ...(await original<object>()),
  reserveCrawlStart: async () => ({ allowed: true, blockedReason: null, count: 1 }),
  releaseCrawlStart: async () => undefined,
}))
vi.mock('@/lib/stripe/entitlements', () => ({
  planLimitsForUser: async () => ({ crawlRunsPerDay: 10, crawlPagesPerRun: 100, planLabel: 'Agency', crawlEveryDays: 7 }),
}))
vi.mock('@/lib/domain-resolves', () => ({ domainResolves: async () => true }))

const TUESDAY = Date.parse('2026-12-29T10:05:00Z')
const HOUR = 3_600_000
const site = (id: string, over: Partial<RecrawlSite> = {}): RecrawlSite => ({
  id,
  userId: 'u',
  domain: `${id}.seoranko-demo.com`,
  createdAt: '2026-09-01T00:00:00Z',
  nextCrawlAt: null,
  everyDays: null,
  skipReason: null,
  updatedAt: null,
  ...over,
})
const run = (siteId: string, status: ScheduledRunLite['status'], createdAt: string): ScheduledRunLite => ({
  id: `${siteId}-${createdAt}`,
  siteId,
  status,
  createdAt,
  errorDetail: null,
})

/** crawl_schedule in memory. */
function table(sites: RecrawlSite[]) {
  const rows = new Map(sites.map((s) => [s.id, { ...s }]))
  return {
    sites: () => [...rows.values()].map((r) => ({ ...r })),
    save: async (s: { id: string }, p: SchedulePatch) => void Object.assign(rows.get(s.id)!, p),
    move: async (id: string, from: string, p: SchedulePatch) => {
      if (rows.get(id)!.nextCrawlAt !== from) return false
      Object.assign(rows.get(id)!, p)
      return true
    },
  }
}
const weekly = async () => 7

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => vi.restoreAllMocks())

describe('planCrawlSchedule', () => {
  it('counts from the last scheduled crawl; a site that missed its turn is due now', async () => {
    const t = table([site('late'), site('done')])
    const runs = [run('done', 'complete', '2026-12-28T07:00:00Z')]
    const [late, done] = await planCrawlSchedule(t.sites(), runs, TUESDAY, { store: t, everyDaysFor: weekly })
    expect(late.nextCrawlAt).toBe(new Date(TUESDAY).toISOString())
    const days = (Date.parse(done.nextCrawlAt!) - Date.parse('2026-12-28T07:00:00Z')) / (24 * HOUR)
    expect(days).toBeGreaterThanOrEqual(6.5)
    expect(days).toBeLessThan(7.5)
    expect(t.sites()[1].everyDays).toBe(7)
  })

  it('works the date out again when the plan changed, and only then', async () => {
    const runs = [run('a', 'complete', '2026-12-28T07:00:00Z')]
    const t = table([site('a')])
    const everyDaysFor = vi.fn(weekly)
    const [first] = await planCrawlSchedule(t.sites(), runs, TUESDAY, { store: t, everyDaysFor })
    await planCrawlSchedule(t.sites(), runs, TUESDAY, { store: t, everyDaysFor })
    expect(everyDaysFor).toHaveBeenCalledTimes(1)
    // The database trigger clears every_days when a subscription changes.
    await t.save({ id: 'a' }, { nextCrawlAt: first.nextCrawlAt, everyDays: null, skipReason: null })
    const [daily] = await planCrawlSchedule(t.sites(), runs, TUESDAY, { store: t, everyDaysFor: async () => 1 })
    expect(Date.parse(daily.nextCrawlAt!)).toBeLessThan(Date.parse(first.nextCrawlAt!) - 4 * 24 * HOUR)
    expect(daily.everyDays).toBe(1)
  })

  it('plan unreadable: keeps the old date and tries again next time', async () => {
    const old = '2027-01-02T00:00:00Z'
    const t = table([site('a', { nextCrawlAt: old })])
    const everyDaysFor = async () => {
      throw new Error('stripe down')
    }
    expect((await planCrawlSchedule(t.sites(), [], TUESDAY, { store: t, everyDaysFor }))[0]).toMatchObject({ nextCrawlAt: old, everyDays: null })
  })

  it('gives a placeholder domain no date and logs it once', async () => {
    const t = table([site('x', { domain: 'safety-check.example', nextCrawlAt: '2026-12-01T00:00:00Z' })])
    for (let i = 0; i < 3; i++) await planCrawlSchedule(t.sites(), [], TUESDAY, { store: t, everyDaysFor: weekly })
    expect(t.sites()[0]).toMatchObject({ nextCrawlAt: null, skipReason: 'placeholder_domain' })
    expect(console.info).toHaveBeenCalledTimes(1)
    expect(dueRecrawlSites(t.sites(), [], TUESDAY)).toEqual([])
    expect(overdueScheduledCrawls(t.sites(), TUESDAY)).toEqual([])
  })

  it('spreads sites over the day', () => {
    const times = new Set(Array.from({ length: 40 }, (_, i) => nextCrawlAfter(`site-${i}`, TUESDAY, 7).slice(11, 16)))
    expect(times.size).toBeGreaterThan(25)
  })
})

describe('dueRecrawlSites', () => {
  it('unfinished runs first, then the longest waiting; nothing before its date', () => {
    const sites = [
      site('later', { nextCrawlAt: '2026-12-29T10:06:00Z' }),
      site('b', { nextCrawlAt: '2026-12-29T09:00:00Z' }),
      site('a', { nextCrawlAt: '2026-12-29T08:00:00Z' }),
      site('open', { nextCrawlAt: '2027-01-05T08:00:00Z' }),
    ]
    const runs = [run('open', 'running', '2026-12-29T09:50:00Z')]
    expect(dueRecrawlSites(sites, runs, TUESDAY).map((s) => s.id)).toEqual(['open', 'a', 'b'])
  })
})

describe('a site due on a Tuesday', () => {
  it('is crawled on that Tuesday, moves to next week, and the missed-crawl alert stays quiet', async () => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    const store = createMemoryFindingsStore()
    startCrawlRun.mockImplementation(async (i: { siteId: string; userId: string; origin: string }) => {
      const r = await store.createRun({ ...i, trigger: 'scheduled' })
      await store.updateRun(r.id, { status: 'complete', finishedAt: new Date(TUESDAY).toISOString() })
      return { runId: r.id, urlsDiscovered: 1, urlsFound: 1 }
    })
    const t = table(['a', 'b', 'c'].map((id) => site(id, { nextCrawlAt: '2026-12-29T10:00:00.000Z', everyDays: 7 })))
    const pass = (nowMs: number) =>
      runScheduledRecrawlPass(
        dueRecrawlSites(t.sites(), [], nowMs).map((s) => ({ siteId: s.id, userId: s.userId, origin: `https://${s.domain}`, nextCrawlAt: s.nextCrawlAt })),
        { store, nowMs, maxNewStarts: 2, schedule: t },
      )
    // Two starts per call; the third site gets the next call.
    expect((await pass(TUESDAY)).processed.map((p) => p.siteId)).toEqual(['a', 'b'])
    expect((await pass(TUESDAY + HOUR / 4)).processed.map((p) => p.siteId)).toEqual(['c'])
    expect((await pass(TUESDAY + HOUR / 2)).processed).toEqual([])
    expect(startCrawlRun).toHaveBeenCalledTimes(3)
    for (const s of t.sites()) expect(Date.parse(s.nextCrawlAt!)).toBeGreaterThan(TUESDAY + 6 * 24 * HOUR)

    const capture = vi.fn()
    for (let h = 0; h < 24; h++) await alertOverdueScheduledCrawls(TUESDAY + h * HOUR, async () => ({ sites: t.sites() }), capture)
    expect(capture).not.toHaveBeenCalled()
  })
})

describe('overdue alert', () => {
  it('names a site an hour after its date, or an hour without a date', () => {
    const at = (iso: string) => site('a', { nextCrawlAt: iso, everyDays: 7 })
    expect(overdueScheduledCrawls([at('2026-12-29T09:04:00Z')], TUESDAY)).toHaveLength(1)
    expect(overdueScheduledCrawls([at('2026-12-29T09:06:00Z')], TUESDAY)).toHaveLength(0)
    expect(overdueScheduledCrawls([site('n', { updatedAt: '2026-12-29T09:50:00Z' })], TUESDAY)).toHaveLength(0)
    expect(overdueScheduledCrawls([site('n', { updatedAt: '2026-12-29T08:50:00Z' })], TUESDAY)).toHaveLength(1)
  })

  it('sends one event, once an hour', async () => {
    const capture = vi.fn()
    const load = vi.fn(async () => ({ sites: [site('a'), site('b')] }))
    expect(await alertOverdueScheduledCrawls(TUESDAY, load, capture)).toBe(2)
    expect(capture).toHaveBeenCalledTimes(1)
    expect(await alertOverdueScheduledCrawls(TUESDAY + 60_000, load, capture)).toBe(0)
    expect(load).toHaveBeenCalledTimes(1)
  })
})
