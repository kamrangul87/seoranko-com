/**
 * Live failure, minsofurniture.co.uk run 2079b93d (23 Dec): after all 167
 * pages were checked, post-crawl ticks failed with "canceling statement due
 * to statement timeout", made no progress and re-chained every 20–35 s until
 * Supabase returned 521. The Audit page's polling also ran ticks.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryFindingsStore, resetMemoryFindingsStore, useMemoryFindingsStore } from './index'
import { processCrawlTick } from './orchestrator'
import { runLeasedCrawlTick, requestCrawlTick, requestCrawlTickStatus } from './tick-runner'
import { crawlPollStatus } from './poll-status'
import { ACTIVE_CRAWL_MESSAGE, findActiveCrawlRun } from './active-crawl'
import {
  CRAWL_STATUS_MESSAGES,
  canStartCrawl,
  crawlStatusStateFor,
  postCrawlStepLabel,
} from './crawl-progress-ui'
import { CRAWL_MAX_NO_PROGRESS_TICKS, POST_CRAWL_PHASE_IDS } from './constants'
import { compactInternalEmits } from './emit-compaction'

const applyPostCrawlTickMock = vi.hoisted(() => vi.fn())
vi.mock('./post-crawl', async (orig) => ({
  ...(await orig<typeof import('./post-crawl')>()),
  applyPostCrawlTick: (...args: unknown[]) => applyPostCrawlTickMock(...args),
}))
vi.mock('./run-detectors', async (orig) => ({
  ...(await orig<typeof import('./run-detectors')>()),
  rollupAndClassify: () => ({ findings: [], internalEvidence: [] }),
}))

async function drainedRunAt(store: ReturnType<typeof createMemoryFindingsStore>, phase: 'topic_22') {
  const run = await store.createRun({ siteId: 'site-b', userId: 'u', origin: 'https://shop.example.test' })
  await store.enqueueUrls(run.id, ['https://shop.example.test/'])
  const [job] = await store.claimUrlChunk(run.id, 1)
  await store.updateUrlJob(job!.id, { status: 'crawled', httpStatus: 200, html: '<html></html>' })
  await store.updateRun(run.id, {
    status: 'running',
    urlsDiscovered: 1,
    urlsFound: 1,
    urlsCrawled: 1,
    postCrawlPhase: phase,
  })
  return run
}

describe('post-crawl no-progress breaker', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    applyPostCrawlTickMock.mockReset()
  })

  it(`${CRAWL_MAX_NO_PROGRESS_TICKS} no-progress ticks → the stuck phase is marked failed with the reason and skipped; no chaining while stuck`, async () => {
    const store = createMemoryFindingsStore()
    const run = await drainedRunAt(store, 'topic_22')
    applyPostCrawlTickMock.mockRejectedValue(new Error('canceling statement due to statement timeout'))
    const chained: string[] = []
    const deps = {
      claim: async () => true,
      release: async () => undefined,
      tick: (id: string) => processCrawlTick(id, { store, deadlineMs: 10_000 }),
      chain: (id: string) => chained.push(id),
      log: () => undefined,
    }
    for (let i = 1; i < CRAWL_MAX_NO_PROGRESS_TICKS; i++) {
      const r = await runLeasedCrawlTick(run.id, deps)
      expect(r.outcome === 'ticked' && r.chainStopped).toBe('no_progress')
      const now = (await store.getRun(run.id))!
      expect(now.noProgressTicks).toBe(i)
      expect(Date.parse(now.nextTickNotBefore!)).toBeGreaterThan(Date.now()) // backoff
    }
    expect(chained).toEqual([]) // never re-chained a stuck tick
    await runLeasedCrawlTick(run.id, deps)
    const after = (await store.getRun(run.id))!
    expect(after.postCrawlErrors).toHaveLength(1)
    expect(after.postCrawlErrors![0]).toMatchObject({
      phase: 'topic_22',
      reason: 'post-crawl failed: canceling statement due to statement timeout',
    })
    expect(after.postCrawlPhase).toBe('topic_24') // skipped, moved on
    expect(after.noProgressTicks).toBe(0)

    // The rest finishes → "Complete with errors", listing the check that did not run.
    applyPostCrawlTickMock.mockImplementation(async ({ run: r }: { run: { id: string } }) => {
      await store.updateRun(r.id, { postCrawlPhase: 'done' })
      return { phase: 'done', complete: true, notes: [], didRollup: false, topicEmits: [] }
    })
    const last = await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    expect(last.done).toBe(true)
    const end = (await store.getRun(run.id))!
    expect(end.status).toBe('partial')
    expect(end.partialReason).toMatch(
      /^Complete with errors: post-crawl checks not run: topic_22 \(post-crawl failed: canceling statement due to statement timeout\)/,
    )
  })
})

describe('chaining', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('a 508 (Vercel loop detection) stops the chain', async () => {
    process.env.CRON_SECRET = 'test-secret'
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test'
    vi.stubGlobal('fetch', vi.fn(async () => new Response('loop', { status: 508 })))
    expect(await requestCrawlTickStatus('r')).toBe('loop_detected')
    expect(await requestCrawlTick('r')).toBe(false)
  })

  it('the global concurrent-tick cap (429) is "busy", not a success', async () => {
    process.env.CRON_SECRET = 'test-secret'
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test'
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 429 })))
    expect(await requestCrawlTickStatus('r')).toBe('busy')
  })

  it('stops chaining at the per-run chain cap', async () => {
    const chained: string[] = []
    const r = await runLeasedCrawlTick('r', {
      claim: async () => true,
      release: async () => undefined,
      tick: async () => ({ done: false, processedThisTick: 5, status: 'running', tickCount: 10_000 }),
      chain: (id) => chained.push(id),
      log: () => undefined,
    })
    expect(r.outcome === 'ticked' && r.chainStopped).toBe('chain_cap')
    expect(chained).toEqual([])
  })
})

describe('the Audit page polling endpoint only reads', () => {
  it('crawlPollStatus returns status without ticking', async () => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    const store = createMemoryFindingsStore()
    const run = await store.createRun({ siteId: 's', userId: 'u', origin: 'https://x.example.test' })
    await store.enqueueUrls(run.id, ['https://x.example.test/'])
    const before = await store.listJobsForRun(run.id)
    const polled = await crawlPollStatus(store, run.id)
    expect(polled).toMatchObject({ readOnly: true, processedThisTick: 0, done: false })
    expect(await store.listJobsForRun(run.id)).toEqual(before) // nothing claimed or fetched
  })

  it('the crawl API route no longer imports or calls processCrawlTick / claimTickLease', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/app/api/fix-strategies/findings/crawl/route.ts'),
      'utf8',
    )
    expect(src).not.toMatch(/processCrawlTick/)
    expect(src).not.toMatch(/claimTickLease/)
    expect(src).toMatch(/crawlPollStatus/)
  })
})

describe('Audit page status states', () => {
  it('401 → expired session; 5xx / network → cannot load; never "Run crawl" enabled', () => {
    expect(crawlStatusStateFor(401)).toBe('expired')
    expect(crawlStatusStateFor(500)).toBe('unavailable')
    expect(crawlStatusStateFor(521)).toBe('unavailable')
    expect(crawlStatusStateFor(null)).toBe('unavailable')
    expect(CRAWL_STATUS_MESSAGES.expired).toBe('Your session expired: sign in again')
    expect(CRAWL_STATUS_MESSAGES.unavailable).toBe("Can't load crawl status")
    for (const statusState of ['expired', 'unavailable', 'loading'] as const) {
      expect(canStartCrawl({ statusState, crawlStatus: null, crawling: false, hasTarget: true })).toBe(false)
    }
    expect(canStartCrawl({ statusState: 'ok', crawlStatus: 'running', crawling: false, hasTarget: true })).toBe(false)
    expect(canStartCrawl({ statusState: 'ok', crawlStatus: 'complete', crawling: false, hasTarget: true })).toBe(true)
  })

  it('post-crawl steps in plain words', () => {
    const i = POST_CRAWL_PHASE_IDS.indexOf('topic_22')
    expect(postCrawlStepLabel('topic_22', POST_CRAWL_PHASE_IDS)).toBe(
      `Analysing results: step ${i + 1} of ${POST_CRAWL_PHASE_IDS.length} (robots.txt)`,
    )
  })
})

describe('starting a crawl while one is active', () => {
  it('finds the active run (the route answers 409 with this message)', () => {
    expect(findActiveCrawlRun([{ id: 'a', status: 'complete' }, { id: 'b', status: 'running' }])?.id).toBe('b')
    expect(findActiveCrawlRun([{ id: 'a', status: 'cancelled' }])).toBeNull()
    expect(ACTIVE_CRAWL_MESSAGE).toBe('A crawl is already running: cancel it to start again.')
    const src = readFileSync(join(process.cwd(), 'src/app/api/fix-strategies/findings/crawl/route.ts'), 'utf8')
    // Both start paths check before startCrawlRun and answer 409.
    expect(src.match(/findActiveCrawlRun\(/g)).toHaveLength(2)
    expect(src.match(/status: 409/g)!.length).toBeGreaterThanOrEqual(2)
  })
})

describe('run_emits volume', () => {
  it('collapses internal emits per (topic, verdict, page), keeps actionable ones', () => {
    const e = (bucket: 'internal' | 'actionable', topicId: string, pageUrl: string) => ({
      topicId,
      kind: 'k',
      verdict: bucket === 'internal' ? 'ok' : 'finding',
      severity: null,
      detail: 'd',
      pageUrl,
      declarationSite: null,
      autoFixable: false,
      proposedDiff: null,
      evidenceValues: null,
      bucket,
    })
    const emits = [
      ...Array.from({ length: 300 }, () => e('internal', '74', 'https://x/p')),
      e('actionable', '30', 'https://x/p'),
    ]
    const out = compactInternalEmits(emits)
    expect(out).toHaveLength(2)
    expect(out.find((x) => x.bucket === 'internal')!.evidenceValues).toMatchObject({ compactedCount: 300 })
  })
})
