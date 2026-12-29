import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createMemoryFindingsStore,
  decideScheduledRecrawl,
  resetMemoryFindingsStore,
  runScheduledRecrawlForSite,
  useMemoryFindingsStore,
  type CrawlRunRecord,
} from './index'

function baseRun(
  overrides: Partial<CrawlRunRecord> & Pick<CrawlRunRecord, 'id' | 'status'>,
): CrawlRunRecord {
  const now = new Date().toISOString()
  const base: CrawlRunRecord = {
    id: overrides.id,
    siteId: 'site-a',
    detectOnly: false,
    detectOrigin: null,
    userId: 'user-a',
    origin: 'https://example.com',
    trigger: 'scheduled',
    status: overrides.status,
    chunkSize: 5,
    urlsFound: 0,
    urlsDiscovered: 0,
    urlsCrawled: 0,
    urlsFailed: 0,
    urlsClientOnly: 0,
    urlsSkippedOffHost: 0,
    urlCap: null,
    pagesRendered: 0,
    pagesRenderFailed: 0,
    totalRenderTimeMs: 0,
    discoverySeeds: null,
    coverageNotes: [],
    isPartial: false,
    errorDetail: null,
    postCrawlPhase: null,
    postCrawlCursor: null,
    sitemapInspection: null,
    linkGraph: null,
    startedAt: null,
    finishedAt: null,
    createdAt: now,
    updatedAt: now,
  }
  return {
    ...base,
    ...overrides,
    id: overrides.id,
    status: overrides.status,
    postCrawlPhase: overrides.postCrawlPhase ?? null,
    postCrawlCursor: overrides.postCrawlCursor ?? null,
    sitemapInspection: overrides.sitemapInspection ?? null,
    linkGraph: overrides.linkGraph ?? null,
    errorDetail: overrides.errorDetail ?? null,
    finishedAt: overrides.finishedAt ?? null,
    createdAt: overrides.createdAt ?? now,
  }
}

const NOW = Date.parse('2026-09-30T12:00:00.000Z')
const DUE = '2026-09-30T11:45:00.000Z'

describe('decideScheduledRecrawl', () => {
  it('runs when the date has passed, on any day of the week', () => {
    expect(decideScheduledRecrawl([], DUE, NOW)).toEqual({ action: 'run' })
    const done = baseRun({ id: 'r', status: 'complete', createdAt: '2026-09-28T08:00:00.000Z' })
    expect(decideScheduledRecrawl([done], DUE, NOW)).toEqual({ action: 'run' })
  })

  it('waits until the date, and never runs without one', () => {
    for (const at of ['2026-09-30T12:00:01.000Z', null, undefined]) {
      expect(decideScheduledRecrawl([], at, NOW)).toMatchObject({ action: 'skip', reason: 'not_due' })
    }
  })

  it('continues an unfinished scheduled crawl instead of starting another', () => {
    const open = baseRun({ id: 'r-open', status: 'running', createdAt: '2026-09-30T11:00:00.000Z' })
    expect(decideScheduledRecrawl([open], DUE, NOW)).toMatchObject({ action: 'skip', reason: 'in_progress' })
  })

  it('skips one crawl after two failures, then retries', () => {
    const failures = [
      baseRun({ id: 'f2', status: 'failed', createdAt: '2026-09-23T08:00:00.000Z', errorDetail: 'timeout' }),
      baseRun({ id: 'f1', status: 'failed', createdAt: '2026-09-16T08:00:00.000Z', errorDetail: 'dns' }),
    ]
    const d = decideScheduledRecrawl(failures, DUE, NOW)
    expect(d).toMatchObject({ action: 'skip', reason: 'two_consecutive_scheduled_failures' })
    expect(d.action === 'skip' && d.detail).toMatch(/timeout; dns/)
    expect(decideScheduledRecrawl(failures, '2026-10-07T11:45:00.000Z', Date.parse('2026-10-07T12:00:00Z')).action).toBe('run')
  })
})

describe('runScheduledRecrawlForSite', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => vi.restoreAllMocks())

  const site = (origin = 'https://shop.seoranko-demo.com') => ({ siteId: 'site-q', userId: 'user-q', origin, nextCrawlAt: DUE as string | null })
  function setup() {
    const moves: Array<{ from: string; to: string | null; reason: string | null }> = []
    const reserve = vi.fn(async () => ({ allowed: true, blockedReason: null as string | null, count: 1 }))
    const release = vi.fn(async () => undefined)
    const store = createMemoryFindingsStore()
    const opts = {
      store,
      nowMs: NOW,
      reserve,
      release,
      dailyLimit: 1,
      maxPages: 25,
      planLabel: 'Free',
      everyDays: 7,
      resolves: async () => true,
      storageCheck: async (): Promise<unknown> => null,
      schedule: {
        save: async () => undefined,
        move: async (_id: string, from: string, p: { nextCrawlAt: string | null; skipReason: string | null }) => {
          moves.push({ from, to: p.nextCrawlAt, reason: p.skipReason })
          return true
        },
      },
    }
    return { moves, reserve, release, store, opts }
  }
  const daysAhead = (iso: string | null) => (Date.parse(iso!) - NOW) / 86_400_000

  it('does nothing before the date', async () => {
    const t = setup()
    const r = await runScheduledRecrawlForSite({ ...site(), nextCrawlAt: '2026-10-01T00:00:00.000Z' }, t.opts)
    expect(r.decision).toMatchObject({ action: 'skip', reason: 'not_due' })
    expect(t.reserve).not.toHaveBeenCalled()
    expect(t.moves).toEqual([])
  })

  it('daily quota used up: no crawl, and the next try is tomorrow, not in a week', async () => {
    const t = setup()
    t.reserve.mockResolvedValue({ allowed: false, blockedReason: 'Daily crawl quota reached.', count: 1 })
    const r = await runScheduledRecrawlForSite(site(), t.opts)
    expect(r.decision).toMatchObject({ action: 'skip', reason: 'crawl_quota' })
    expect(await t.store.listRunsForSite('site-q')).toHaveLength(0)
    expect(daysAhead(t.moves[0].to)).toBeLessThan(2)
  })

  it('another call took it first: nothing starts and the quota is given back', async () => {
    const t = setup()
    t.opts.schedule.move = async () => false
    const r = await runScheduledRecrawlForSite(site(), t.opts)
    expect(r.decision).toMatchObject({ action: 'skip', reason: 'taken_by_another_call' })
    expect(t.release).toHaveBeenCalledTimes(1)
    expect(await t.store.listRunsForSite('site-q')).toHaveLength(0)
  })

  it('waits for a manual crawl of the same site', async () => {
    const t = setup()
    await t.store.createRun({ siteId: 'site-q', userId: 'user-q', origin: site().origin, trigger: 'manual' })
    const r = await runScheduledRecrawlForSite(site(), t.opts)
    expect(r.decision).toMatchObject({ action: 'skip', reason: 'crawl_active' })
    expect(daysAhead(t.moves[0].to)).toBeCloseTo(30 / 1440)
  })

  it('never crawls a placeholder domain, whatever its date says', async () => {
    const t = setup()
    const resolves = vi.fn(async () => true)
    const r = await runScheduledRecrawlForSite(site('https://safety-check.example'), { ...t.opts, resolves })
    expect(r.decision).toMatchObject({ action: 'skip', reason: 'placeholder_domain' })
    expect(resolves).not.toHaveBeenCalled()
    expect(t.reserve).not.toHaveBeenCalled()
  })

  it('skips a domain without DNS, says so once, and looks again next time', async () => {
    const t = setup()
    const opts = { ...t.opts, resolves: async () => false }
    const r = await runScheduledRecrawlForSite(site(), opts)
    expect(r.decision).toMatchObject({ action: 'skip', reason: 'does_not_resolve' })
    expect(t.moves[0].reason).toBe('does_not_resolve')
    expect(daysAhead(t.moves[0].to)).toBeGreaterThan(6)
    await runScheduledRecrawlForSite({ ...site(), skipReason: 'does_not_resolve' }, opts)
    expect(console.info).toHaveBeenCalledTimes(1)
  })
})
