import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryFindingsStore, resetMemoryFindingsStore, useMemoryFindingsStore } from './index'
import { FREE_PLAN_LIMITS, planLimitsForPlanId } from '@/lib/stripe/plan-limits'
import { MAX_OPEN_SCHEDULED_RUNS, runScheduledRecrawlPass } from './scheduled-recrawl'
import { processCrawlTick } from './orchestrator'
import {
  alertOverdueScheduledCrawls,
  dueRecrawlSites,
  nextCrawlAfter,
  openScheduledRuns,
  overdueScheduledCrawls,
  planCrawlSchedule,
  type RecrawlSite,
  type SchedulePatch,
  type ScheduledRunLite,
} from './scheduled-recrawl-due'

vi.mock('./rate-limit', async (original) => ({
  ...(await original<object>()),
  reserveCrawlStart: async () => ({ allowed: true, blockedReason: null, count: 1 }),
  releaseCrawlStart: async () => undefined,
}))
const plan = vi.hoisted(() => ({ crawlEveryDays: 7 as number | null }))
vi.mock('@/lib/stripe/entitlements', () => ({
  planLimitsForUser: async () => ({ crawlRunsPerDay: 10, crawlPagesPerRun: 100, planLabel: 'Agency', ...plan }),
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

  it.each([
    ['free', FREE_PLAN_LIMITS],
    ['Starter', planLimitsForPlanId('seoranko_starter')],
    ['Pro', planLimitsForPlanId('seoranko_pro')],
    ['Agency (also the complimentary plan)', planLimitsForPlanId('seoranko_agency')],
  ])('%s: scheduled crawls as the pricing page says', async (_name, limits) => {
    const t = table([site('a')])
    const runs = [run('a', 'complete', '2026-12-28T07:00:00Z')]
    const [a] = await planCrawlSchedule(t.sites(), runs, TUESDAY, { store: t, everyDaysFor: async () => limits.crawlEveryDays })
    if (limits.isFree) {
      expect(a).toMatchObject({ nextCrawlAt: null, everyDays: null, skipReason: 'not_in_plan' })
      expect(dueRecrawlSites([a], TUESDAY + 60 * 24 * HOUR)).toEqual([])
      expect(overdueScheduledCrawls([a], TUESDAY + 60 * 24 * HOUR)).toEqual([])
    } else {
      expect(a).toMatchObject({ everyDays: 7, skipReason: null })
      expect(Date.parse(a.nextCrawlAt!)).toBeGreaterThan(TUESDAY)
    }
  })

  it('upgrade and downgrade: the date appears and goes away with the plan', async () => {
    const t = table([site('a', { skipReason: 'not_in_plan' })])
    const everyDaysFor = vi.fn(async (): Promise<number | null> => null)
    await planCrawlSchedule(t.sites(), [], TUESDAY, { store: t, everyDaysFor })
    // A stored "not in this plan" is not looked up again on every call.
    expect(everyDaysFor).not.toHaveBeenCalled()
    // What the database trigger does when a subscription or grant changes.
    const changed = () => t.save({ id: 'a' }, { nextCrawlAt: t.sites()[0].nextCrawlAt, everyDays: null, skipReason: null })
    await changed()
    everyDaysFor.mockResolvedValue(7)
    expect((await planCrawlSchedule(t.sites(), [], TUESDAY, { store: t, everyDaysFor }))[0]).toMatchObject({ everyDays: 7, skipReason: null, nextCrawlAt: expect.any(String) })
    await changed()
    everyDaysFor.mockResolvedValue(null)
    expect((await planCrawlSchedule(t.sites(), [], TUESDAY, { store: t, everyDaysFor }))[0]).toMatchObject({ nextCrawlAt: null, skipReason: 'not_in_plan' })
  })

  it('a site whose crawls are switched off stays off, whatever its plan', async () => {
    const t = table([site('a', { skipReason: 'switched_off' })])
    const [a] = await planCrawlSchedule(t.sites(), [], TUESDAY, { store: t, everyDaysFor: weekly })
    expect(a).toMatchObject({ nextCrawlAt: null, skipReason: 'switched_off' })
    expect(dueRecrawlSites([a], TUESDAY)).toEqual([])
    expect(overdueScheduledCrawls([a], TUESDAY)).toEqual([])
  })

  it('a due date left over from a paid plan starts nothing on the free plan', async () => {
    plan.crawlEveryDays = null
    try {
      const at = '2026-12-29T10:00:00.000Z'
      const t = table([site('a', { nextCrawlAt: at, everyDays: 7 })])
      const pass = await runScheduledRecrawlPass([{ siteId: 'a', userId: 'u', origin: 'https://a.seoranko-demo.com', nextCrawlAt: at }], {
        store: createMemoryFindingsStore(),
        nowMs: TUESDAY,
        schedule: t,
      })
      expect(pass.processed[0].decision).toMatchObject({ action: 'skip', reason: 'not_in_plan' })
      expect(pass.started).toBe(0)
      expect(t.sites()[0]).toMatchObject({ nextCrawlAt: null, skipReason: 'not_in_plan' })
    } finally {
      plan.crawlEveryDays = 7
    }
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
    expect(dueRecrawlSites(t.sites(), TUESDAY)).toEqual([])
    expect(overdueScheduledCrawls(t.sites(), TUESDAY)).toEqual([])
  })

  it('spreads sites over the day', () => {
    const times = new Set(Array.from({ length: 40 }, (_, i) => nextCrawlAfter(`site-${i}`, TUESDAY, 7).slice(11, 16)))
    expect(times.size).toBeGreaterThan(25)
  })
})

describe('dueRecrawlSites', () => {
  it('the longest waiting first; nothing before its date', () => {
    const sites = [
      site('later', { nextCrawlAt: '2026-12-29T10:06:00Z' }),
      site('b', { nextCrawlAt: '2026-12-29T09:00:00Z' }),
      site('a', { nextCrawlAt: '2026-12-29T08:00:00Z' }),
    ]
    expect(dueRecrawlSites(sites, TUESDAY).map((s) => s.id)).toEqual(['a', 'b'])
  })
})

describe('the scheduler only creates crawls', () => {
  const page = '<!doctype html><html lang="en"><head><title>Shop</title></head><body><h1>Shop</h1><p>Text</p></body></html>'
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
  })
  const setup = (ids: string[]) => {
    const store = createMemoryFindingsStore()
    const t = table(ids.map((id) => site(id, { nextCrawlAt: '2026-12-29T10:00:00.000Z', everyDays: 7 })))
    const runs = async () => (await Promise.all(ids.map((id) => store.listRunsForSite(id)))).flat()
    const pass = async (nowMs: number, storageCheck: (n: number) => Promise<unknown> = async () => null) =>
      runScheduledRecrawlPass(
        dueRecrawlSites(t.sites(), nowMs).map((s) => ({ siteId: s.id, userId: s.userId, origin: `https://${s.domain}`, nextCrawlAt: s.nextCrawlAt })),
        {
          store,
          nowMs,
          schedule: t,
          storageCheck,
          maxNewStarts: MAX_OPEN_SCHEDULED_RUNS - openScheduledRuns((await runs()).map((r) => ({ ...r, siteId: r.siteId! }))),
        },
      )
    return { store, t, runs, pass }
  }
  afterEach(() => vi.unstubAllGlobals())

  it('60 sites due and every site hanging: the call returns at once and asks none of them anything', async () => {
    const fetchSpy = vi.fn(() => new Promise<Response>(() => undefined))
    vi.stubGlobal('fetch', fetchSpy)
    const { t, runs, pass } = setup(Array.from({ length: 60 }, (_, i) => `s${i}`))
    const started = Date.now()
    const first = await pass(TUESDAY)
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(first).toMatchObject({ started: MAX_OPEN_SCHEDULED_RUNS, left: 60 - MAX_OPEN_SCHEDULED_RUNS })
    for (const r of await runs()) {
      expect(r).toMatchObject({ status: 'queued', trigger: 'scheduled', pendingDiscovery: { maxUrls: 100, planLabel: 'Agency' } })
    }
    // Nothing new while those are open; the other sites keep their place.
    expect(await pass(TUESDAY + HOUR / 4)).toMatchObject({ started: 0, processed: [] })
    expect(dueRecrawlSites(t.sites(), TUESDAY)).toHaveLength(60 - MAX_OPEN_SCHEDULED_RUNS)
  })

  it('stops at its time budget and leaves the rest for the next call', async () => {
    const { pass } = setup(['a', 'b'])
    const slow = async () => new Promise((r) => setTimeout(r, 30))
    const { store, t } = setup(['a', 'b'])
    const r = await runScheduledRecrawlPass(
      t.sites().map((s) => ({ siteId: s.id, userId: s.userId, origin: `https://${s.domain}`, nextCrawlAt: s.nextCrawlAt })),
      { store, nowMs: TUESDAY, schedule: t, storageCheck: slow, budgetMs: 10 },
    )
    expect(r).toMatchObject({ started: 1, left: 1 })
    expect((await pass(TUESDAY)).left).toBe(0)
  })

  it('the first tick finds the pages, crawls them and the site is due again next week', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const { pathname } = new URL(String(input))
        return pathname === '/' ? new Response(page, { headers: { 'content-type': 'text/html' } }) : new Response('no', { status: 404 })
      }),
    )
    process.env.CRAWL_RENDER_DISABLED = '1'
    try {
      const { store, t, runs, pass } = setup(['a'])
      await pass(TUESDAY)
      const [{ id }] = await runs()
      await processCrawlTick(id, { store, storageCheck: async () => null })
      const run = (await store.getRun(id))!
      expect(run.pendingDiscovery).toBeNull()
      expect(run).toMatchObject({ urlsDiscovered: 1, urlCap: 100 })
      expect(run.urlsCrawled + run.urlsFailed).toBe(1)
      expect(Date.parse(t.sites()[0].nextCrawlAt!)).toBeGreaterThan(TUESDAY + 6 * 24 * HOUR)
      const capture = vi.fn()
      for (let h = 0; h < 24; h++) await alertOverdueScheduledCrawls(TUESDAY + h * HOUR, async () => ({ sites: t.sites() }), capture)
      expect(capture).not.toHaveBeenCalled()
    } finally {
      delete process.env.CRAWL_RENDER_DISABLED
    }
  }, 30_000)

  it('no room in the database: refused before a run exists, and tried again tomorrow', async () => {
    const { t, runs, pass } = setup(['a'])
    const r = await pass(TUESDAY, async () => {
      throw new Error('Storage limit reached')
    })
    expect(r).toMatchObject({ started: 0, failed: 1 })
    expect(await runs()).toEqual([])
    expect(Date.parse(t.sites()[0].nextCrawlAt!)).toBeLessThan(TUESDAY + 2 * 24 * HOUR)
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
