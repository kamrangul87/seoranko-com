/**
 * Cancel crawl: terminal + sticky, a running tick exits after its chunk,
 * results kept but never a complete check, a new crawl starts fresh; and the
 * Audit page counters equal the job rows at every chunk.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryFindingsStore, resetMemoryFindingsStore, useMemoryFindingsStore } from './index'
import { processCrawlTick, startCrawlRun } from './orchestrator'
import { cancelCrawlRun, cancelledLabel } from './cancel-crawl'
import { crawlCounters, crawlCountsLine } from './crawl-progress-ui'
import { summarizePartialCoverage } from './partial-coverage'

const crawlOneUrlMock = vi.hoisted(() => vi.fn())
const detectorsMock = vi.hoisted(() => vi.fn())
vi.mock('./fetch-page', () => ({
  crawlOneUrl: (...args: unknown[]) => crawlOneUrlMock(...args),
}))
vi.mock('./discover', async (orig) => ({
  ...(await orig<typeof import('./discover')>()),
  discoverSameHostUrls: async () => ({
    urls: Array.from({ length: 6 }, (_, i) => `https://shop.example.test/p${i}`),
    foundTotal: 6,
    skippedOffHost: 0,
    skippedRobots: 0,
    capped: false,
    notes: [],
    seeds: { fromRobotsSitemaps: 6, fromSitemapFallback: 0, fromHomepage: 0, fromLinkGraph: 0 },
    robotsRules: { disallows: [], allows: [] },
  }),
  extractSameHostLinks: () => [],
}))
vi.mock('./run-detectors', async (orig) => ({
  ...(await orig<typeof import('./run-detectors')>()),
  runDetectorsOnPages: (...args: unknown[]) => detectorsMock(...args),
  rollupAndClassify: () => ({ findings: [], internalEvidence: [] }),
}))

function page(url: string) {
  const html = '<html><body><h1>ok</h1></body></html>'
  return {
    requestedUrl: url,
    finalUrl: url,
    status: 200,
    html,
    rawHtml: html,
    headers: new Headers({ 'content-type': 'text/html' }),
    streamComplete: true,
    clientOnly: false,
    stable: true,
    crawlerCausedBackoff: false,
    evidence: { attempts: [] },
    errorDetail: null,
    renderMode: 'http' as const,
    rawHtmlHash: null,
    renderedHtmlHash: null,
    renderEvidence: null,
  }
}

const start = (store: ReturnType<typeof createMemoryFindingsStore>) =>
  startCrawlRun({ siteId: 'site-c', userId: 'owner', origin: 'https://shop.example.test', store })

describe('cancel crawl', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    crawlOneUrlMock.mockReset()
    detectorsMock.mockReset()
    crawlOneUrlMock.mockImplementation(async (u: string) => page(u))
    detectorsMock.mockResolvedValue([])
  })

  it('cancel while queued: status cancelled with who/when, lease released, label "Cancelled after 0 of 6 pages"; no work afterwards', async () => {
    const store = createMemoryFindingsStore()
    const { runId } = await start(store)
    const released: string[] = []
    const r = await cancelCrawlRun({
      store,
      runId,
      userId: 'owner',
      releaseLease: async (id) => released.push(id),
    })
    expect(r.ok).toBe(true)
    const run = (await store.getRun(runId))!
    expect(run.status).toBe('cancelled')
    expect(run.cancelledBy).toBe('owner')
    expect(run.cancelledAt).toBeTruthy()
    expect(run.partialReason).toBe('Cancelled after 0 of 6 pages')
    expect(released).toEqual([runId])
    const tick = await processCrawlTick(runId, { store, deadlineMs: 10_000 })
    expect(tick.done).toBe(true)
    expect(crawlOneUrlMock).not.toHaveBeenCalled()
  })

  it('only the run owner can cancel', async () => {
    const store = createMemoryFindingsStore()
    const { runId } = await start(store)
    expect(await cancelCrawlRun({ store, runId, userId: 'someone-else' })).toEqual({
      ok: false,
      reason: 'not_owner',
    })
  })

  it('cancel mid-tick: the tick finishes its current chunk, then exits without claiming more or chaining', async () => {
    const store = createMemoryFindingsStore()
    const { runId } = await start(store)
    let batches = 0
    detectorsMock.mockImplementation(async () => {
      batches++
      if (batches === 1) await cancelCrawlRun({ store, runId, userId: 'owner' })
      return []
    })
    const tick = await processCrawlTick(runId, { store, chunkSize: 2, deadlineMs: 10_000 })
    expect(tick.done).toBe(true) // → no chain
    expect(batches).toBe(1)
    expect(crawlOneUrlMock).toHaveBeenCalledTimes(2) // first chunk only
    const jobs = await store.listJobsForRun(runId)
    expect(jobs.filter((j) => j.status === 'crawled')).toHaveLength(2) // chunk kept
    expect(jobs.filter((j) => j.status === 'queued')).toHaveLength(4) // never claimed
    const after = (await store.getRun(runId))!
    expect(after.status).toBe('cancelled')
    expect(after.partialReason).toBe('Cancelled after 2 of 6 pages')
    expect(after.urlsCrawled).toBe(2)
  })

  it('cancelled never goes back to running, and cannot be cancelled twice', async () => {
    const store = createMemoryFindingsStore()
    const { runId } = await start(store)
    await cancelCrawlRun({ store, runId, userId: 'owner' })
    expect(await store.updateActiveRun(runId, { status: 'running' })).toBeNull()
    expect((await store.getRun(runId))!.status).toBe('cancelled')
    expect((await cancelCrawlRun({ store, runId, userId: 'owner' })).ok).toBe(false)
  })

  it('a cancelled run never resolves findings; "Run crawl" afterwards starts a NEW run from the beginning', async () => {
    const store = createMemoryFindingsStore()
    const first = await start(store)
    await store.upsertFindings({
      siteId: 'site-c',
      userId: 'owner',
      runId: first.runId,
      findings: [
        {
          topicId: '13',
          kind: 'canonical/tag-absent',
          verdict: 'auto-add-canonical',
          severity: 'medium',
          detail: 'no canonical',
          pageUrl: 'https://shop.example.test/p0',
          declarationSite: null,
          rollupKey: '13|p0',
          affectedUrlCount: 1,
          rolledUp: false,
          bucket: 'actionable',
          autoFixable: true,
          reportOnly: false,
          surfaceClass: 'auto-fixable',
          proposedDiff: null,
          evidenceValues: null,
          sourceRows: [],
        },
      ],
      internalEvidence: [],
    })
    const second = await start(store)
    let batches = 0
    detectorsMock.mockImplementation(async () => {
      if (++batches === 1) await cancelCrawlRun({ store, runId: second.runId, userId: 'owner' })
      return []
    })
    await processCrawlTick(second.runId, { store, chunkSize: 2, deadlineMs: 10_000 })
    const [f] = await store.listFindings({ siteId: 'site-c', includeInformational: false })
    expect(f!.status).toBe('open') // p0 was checked by the cancelled run, but cancelled ≠ a check
    const third = await start(store)
    expect(third.runId).not.toBe(second.runId)
    const jobs = await store.listJobsForRun(third.runId)
    expect(jobs).toHaveLength(6)
    expect(jobs.every((j) => j.status === 'queued')).toBe(true)
  })

  it('the counters the Audit page renders equal the job rows at every chunk (one source of truth)', async () => {
    const store = createMemoryFindingsStore()
    const { runId } = await start(store)
    // Fail detectors on the second chunk so all counter kinds appear.
    let n = 0
    detectorsMock.mockImplementation(async () => {
      if (++n === 2) throw new Error('step_timeout:detectors:1ms')
      return []
    })
    const mismatches: string[] = []
    const real = store.updateActiveRun.bind(store)
    store.updateActiveRun = async (id, patch) => {
      const next = await real(id, patch)
      if (next && patch.progressPhase === 'crawling') {
        const jobs = await store.listJobsForRun(id)
        const k = crawlCounters(next)
        const rows = {
          checked: jobs.filter((j) => j.status === 'crawled').length,
          failed: jobs.filter((j) => j.status === 'failed').length,
          notFully: jobs.filter((j) => (j.errorDetail ?? '').startsWith('detector_failed')).length,
          total: jobs.length,
        }
        if (
          k.checked !== rows.checked ||
          k.notFullyChecked + k.fetchFailed !== rows.failed ||
          k.notFullyChecked !== rows.notFully ||
          k.discovered !== rows.total ||
          k.attempted > k.discovered
        ) {
          mismatches.push(JSON.stringify({ k, rows }))
        }
      }
      return next
    }
    await processCrawlTick(runId, { store, chunkSize: 2, deadlineMs: 10_000 })
    expect(mismatches).toEqual([])
    const final = crawlCounters((await store.getRun(runId))!)
    expect(crawlCountsLine(final)).toBe('6 of 6 pages · 4 checked · 2 not fully checked')
  })

  it('labels: detector timeouts read "Not fully checked", never "Fetch failed"', () => {
    const s = summarizePartialCoverage([
      { code: 'detector_failed', detail: 'Not fully checked: checks timed out', url: 'https://x/a' },
      { code: 'fetch_failure', detail: 'HTTP 404', url: 'https://x/b' },
    ])
    const labels = Object.fromEntries(s.buckets.map((b) => [b.code, b.label]))
    expect(labels.detector_failed).toBe('Not fully checked')
    expect(labels.fetch_failure).toBe('Fetch failed')
    expect(cancelledLabel(75, 158)).toBe('Cancelled after 75 of 158 pages')
  })
})
