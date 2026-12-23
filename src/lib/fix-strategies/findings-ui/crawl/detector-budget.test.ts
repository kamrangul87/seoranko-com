/**
 * Phase 4b — live failure on minsofurniture.co.uk (run 4f873366, 23 Dec):
 * every 20-page batch hit step_timeout:detectors:245788ms, the pages stayed
 * "crawled" with no verdicts, and the batch was re-queued forever.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryFindingsStore, resetMemoryFindingsStore, useMemoryFindingsStore } from './index'
import { processCrawlTick } from './orchestrator'
import { createCrawlEvidenceSource } from './crawl-evidence-source'
import { parseRobotsForCrawler } from './crawler-identity'
import { makeGapFetchDeps } from './run-detectors'
import { CRAWL_MAX_JOB_ATTEMPTS } from './constants'
import { detectImgMissingDimensions } from '@/lib/fix-strategies/topic-49/detect'

const crawlOneUrlMock = vi.hoisted(() => vi.fn())
const detectorsMock = vi.hoisted(() => vi.fn())
vi.mock('./fetch-page', () => ({
  crawlOneUrl: (...args: unknown[]) => crawlOneUrlMock(...args),
}))
vi.mock('./run-detectors', async (orig) => {
  const real = await orig<typeof import('./run-detectors')>()
  return {
    ...real,
    runDetectorsOnPages: (...args: unknown[]) => detectorsMock(...args),
    rollupAndClassify: () => ({ findings: [], internalEvidence: [] }),
  }
})

function page(url: string) {
  const html = '<html><body><h1>ok</h1><p>content</p></body></html>'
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

async function seed(store: ReturnType<typeof createMemoryFindingsStore>, urls: string[]) {
  const run = await store.createRun({ siteId: 'site-4b', userId: 'u', origin: 'https://shop.example.test' })
  await store.enqueueUrls(run.id, urls)
  await store.updateRun(run.id, {
    status: 'queued',
    urlsDiscovered: urls.length,
    urlsFound: urls.length,
    postCrawlPhase: 'done',
  })
  return run
}

const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://shop.example.test/p${i}`)

describe('Phase 4b detector budget', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    crawlOneUrlMock.mockReset()
    detectorsMock.mockReset()
    crawlOneUrlMock.mockImplementation(async (u: string) => page(u))
  })

  it('a page is "crawled" only once its detectors finished; during detectors it is still running', async () => {
    const store = createMemoryFindingsStore()
    const run = await seed(store, urls(2))
    const seen: string[] = []
    detectorsMock.mockImplementation(async () => {
      for (const j of await store.listJobsForRun(run.id)) seen.push(j.status)
      return []
    })
    await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    expect(seen.every((s) => s === 'running')).toBe(true)
    const jobs = await store.listJobsForRun(run.id)
    expect(jobs.every((j) => j.status === 'crawled')).toBe(true)
  })

  it('detector overrun → pages recorded detector_failed (counted failed, not crawled, not re-queued) and the verdict says so', async () => {
    const store = createMemoryFindingsStore()
    const run = await seed(store, urls(3))
    let sawAbort = false
    detectorsMock.mockImplementation(async (_o: string, _p: unknown, _x: unknown, opts: { signal: AbortSignal }) => {
      await new Promise<void>((resolve) => {
        opts.signal.addEventListener('abort', () => {
          sawAbort = true
          resolve()
        })
      })
      return []
    })
    const tick = await processCrawlTick(run.id, { store, deadlineMs: 10_000, detectorBudgetMs: 50 })
    expect(sawAbort).toBe(true) // in-flight probes are told to stop
    const jobs = await store.listJobsForRun(run.id)
    expect(jobs.every((j) => j.status === 'failed')).toBe(true)
    expect(jobs.every((j) => (j.errorDetail ?? '').startsWith('detector_failed: '))).toBe(true)
    expect(tick.done).toBe(true)
    expect(tick.status).toBe('partial')
    const r = (await store.getRun(run.id))!
    expect(r.urlsCrawled).toBe(0)
    expect(r.urlsFailed).toBe(3)
    expect(r.partialReason).toBe('Not fully checked: 3 page(s) — checks timed out or failed')
    expect(r.urlsDetectorFailed).toBe(3)
    expect(r.coverageNotes.filter((n) => n.code === 'detector_failed').every((n) => n.detail === 'Not fully checked: checks timed out')).toBe(true)
    expect(r.coverageNotes.some((n) => n.code === 'fetch_failure' && /detector/.test(n.detail))).toBe(false)
  })

  it('progress counters match the job rows after every batch (not only at tick end)', async () => {
    const store = createMemoryFindingsStore()
    const run = await seed(store, urls(4))
    detectorsMock.mockResolvedValue([])
    const snapshots: Array<{ counter: number; rows: number }> = []
    const real = store.updateActiveRun.bind(store)
    store.updateActiveRun = async (id, patch) => {
      if (patch.urlsCrawled != null && patch.progressPhase === 'crawling') {
        const rows = (await store.listJobsForRun(id)).filter((j) => j.status === 'crawled').length
        snapshots.push({ counter: patch.urlsCrawled, rows })
      }
      return real(id, patch)
    }
    await processCrawlTick(run.id, { store, chunkSize: 1, deadlineMs: 10_000 })
    expect(snapshots.length).toBeGreaterThanOrEqual(4)
    for (const s of snapshots) expect(s.counter).toBe(s.rows)
  })

  it('a stop written mid-tick sticks: the tick never writes running back and does not chain', async () => {
    const store = createMemoryFindingsStore()
    const run = await seed(store, urls(3))
    detectorsMock.mockImplementation(async () => {
      // Operator stops the run while this batch's detectors run.
      await store.updateRun(run.id, { status: 'failed', errorDetail: 'Stopped by operator' })
      return []
    })
    const tick = await processCrawlTick(run.id, { store, chunkSize: 1, deadlineMs: 10_000 })
    expect(tick.done).toBe(true)
    const r = (await store.getRun(run.id))!
    expect(r.status).toBe('failed')
    expect(r.errorDetail).toBe('Stopped by operator')
  })

  it(`a job fetched ${CRAWL_MAX_JOB_ATTEMPTS}× whose tick died before detectors finished is failed, never looped`, async () => {
    const store = createMemoryFindingsStore()
    const run = await seed(store, urls(1))
    for (let i = 0; i < CRAWL_MAX_JOB_ATTEMPTS; i++) {
      await store.claimUrlChunk(run.id, 1) // claimed…
      await store.requeueOrphanedRunningJobs(run.id) // …tick died
    }
    const [job] = await store.listJobsForRun(run.id)
    expect(job!.status).toBe('failed')
    expect(job!.errorDetail).toMatch(/^detector_failed: tick ended before detectors finished/)
  })

  it('batch size adapts to the measured detector time per page', async () => {
    const store = createMemoryFindingsStore()
    const run = await seed(store, urls(12))
    const batchSizes: number[] = []
    detectorsMock.mockImplementation(async (_o: string, pages: unknown[]) => {
      batchSizes.push(pages.length)
      await new Promise((r) => setTimeout(r, 30 * pages.length)) // 30 ms / page
      return []
    })
    await processCrawlTick(run.id, { store, chunkSize: 10, deadlineMs: 20_000, detectorBudgetMs: 100 })
    // First batch CRAWL_TICK_FIRST_BATCH_SIZE (5), then ≤ 0.6 × 100 / 30 = 2.
    expect(batchSizes[0]).toBe(5)
    expect(Math.max(...batchSizes.slice(1))).toBeLessThanOrEqual(2)
  })
})

describe('crawl-wide link-target evidence (post-crawl link_status)', () => {
  const robots = parseRobotsForCrawler('User-agent: *\nDisallow: /*?*add-to-cart=\n')

  it('answers crawled targets from the crawl itself, never probes robots-disallowed targets, caps the rest', async () => {
    const fetchSpy = vi.fn(async () => new Response('', { status: 200 }))
    const source = createCrawlEvidenceSource({
      pages: [{ url: 'https://shop.example.test/sofas/', status: 200, html: '<html></html>' }],
      jobs: [
        {
          id: 'j',
          runId: 'r',
          url: 'https://shop.example.test/gone',
          status: 'failed',
          httpStatus: 404,
          finalUrl: null,
          streamComplete: true,
          clientOnly: false,
          crawlerCausedBackoff: false,
          errorDetail: 'http_404',
          renderMode: null,
          rawHtmlHash: null,
          renderedHtmlHash: null,
          processedAt: null,
        },
      ],
      robotsRules: robots,
      deps: { fetch: fetchSpy as unknown as typeof fetch, sleep: async () => undefined, now: () => Date.now() },
      maxProbes: 1,
    })
    const crawled = await source.evidenceFor('https://shop.example.test/sofas')
    expect(crawled.stable && crawled.outcome.kind === 'http' && crawled.outcome.status).toBe(200)
    const gone = await source.evidenceFor('https://shop.example.test/gone')
    expect(gone.stable && gone.outcome.kind === 'http' && gone.outcome.status).toBe(404)
    const cart = await source.evidenceFor('https://shop.example.test/sofas/?add-to-cart=222')
    expect(cart.stable).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
    await source.evidenceFor('https://shop.example.test/new-1') // probe 1 of 1
    await source.evidenceFor('https://shop.example.test/new-1') // deduplicated
    await source.evidenceFor('https://shop.example.test/new-2') // over cap
    expect(source.probesUsed()).toBe(1)
    expect(source.notChecked()).toBe(2) // add-to-cart + over cap
  })

  it('detector probes stop immediately once the batch budget is spent, and never go to disallowed URLs', async () => {
    const controller = new AbortController()
    const deps = makeGapFetchDeps({ signal: controller.signal, robotsRules: robots })
    const disallowed = await deps.fetch('https://shop.example.test/x/?add-to-cart=1')
    expect(disallowed.headers.get('x-seoranko-transport-message')).toMatch(/robots_disallowed_not_probed/)
    controller.abort()
    const t0 = Date.now()
    const aborted = await deps.fetch('https://shop.example.test/x/')
    expect(Date.now() - t0).toBeLessThan(200)
    expect(aborted.headers.get('x-seoranko-transport-message')).toMatch(/detector_budget_spent/)
  })

  it('topic 49 measures at most N images per page, missing-dimension images first', async () => {
    const html = `<html><body>${Array.from({ length: 10 }, (_, i) =>
      i < 2 ? `<img src="/a${i}.jpg">` : `<img src="/b${i}.jpg" width="10" height="10">`,
    ).join('')}</body></html>`
    const fetched: string[] = []
    const res = await detectImgMissingDimensions(html, 'https://shop.example.test/p', {
      fetch: (async (u: string) => {
        fetched.push(String(u))
        return new Response(new Uint8Array(0), { status: 200 })
      }) as unknown as typeof fetch,
      maxImageProbes: 3,
    })
    expect(fetched).toHaveLength(3)
    expect(fetched.slice(0, 2).every((u) => /\/a\d\.jpg/.test(u))).toBe(true)
    expect(res.notProbed).toBe(7)
  })
})
