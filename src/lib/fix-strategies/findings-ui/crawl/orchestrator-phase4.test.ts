/**
 * Phase 4 tick behaviour: NUL bodies stored (sanitised, counted), storage
 * errors recorded as failures with a reason, complete despite failed URLs,
 * partial only with a recorded reason, render-budget deferral re-queues.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryFindingsStore, resetMemoryFindingsStore, useMemoryFindingsStore } from './index'
import { checkProgressInvariant, partialReasonFor, processCrawlTick } from './orchestrator'

const crawlOneUrlMock = vi.hoisted(() => vi.fn())
vi.mock('./fetch-page', () => ({
  crawlOneUrl: (...args: unknown[]) => crawlOneUrlMock(...args),
}))
vi.mock('./run-detectors', () => ({
  runDetectorsOnPages: async () => [],
  rollupAndClassify: () => ({ findings: [], internalEvidence: [] }),
}))
vi.mock('./crawler-identity', async (orig) => ({
  ...(await orig<typeof import('./crawler-identity')>()),
}))

function page(url: string, over: Record<string, unknown> = {}) {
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
    ...over,
  }
}

async function seed(store: ReturnType<typeof createMemoryFindingsStore>, urls: string[], extra: Record<string, unknown> = {}) {
  const run = await store.createRun({ siteId: 'site-p4', userId: 'u', origin: 'https://p4.example' })
  await store.enqueueUrls(run.id, urls)
  await store.updateRun(run.id, {
    status: 'queued',
    urlsDiscovered: urls.length,
    urlsFound: urls.length,
    postCrawlPhase: 'done',
    ...extra,
  })
  return run
}

describe('Phase 4 crawl tick', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    crawlOneUrlMock.mockReset()
  })

  it('a page body with NUL bytes is stored sanitised and counted, never lost', async () => {
    const store = createMemoryFindingsStore()
    const run = await seed(store, ['https://p4.example/nul'])
    const dirty = '<html><body><p>bad\u0000byte</p></body></html>'
    crawlOneUrlMock.mockImplementation(async (url: string) => page(url, { html: dirty, rawHtml: dirty }))
    const tick = await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    expect(tick.status).toBe('complete')
    const [job] = await store.listJobsForRun(run.id)
    expect(job!.status).toBe('crawled')
    // The finished run's page HTML is cleared (storage retention); what was
    // stored was sanitised and that is recorded on the job.
    expect(job!.html).toBeNull()
    expect(job!.bodySanitised).toBe(true)
    expect(job!.rawBodySha256).toMatch(/^[0-9a-f]{64}$/)
    expect((await store.getRun(run.id))!.pagesSanitised).toBe(1)
  })

  it('a storage error on one page is recorded as failed with the reason', async () => {
    const store = createMemoryFindingsStore()
    const run = await seed(store, ['https://p4.example/a'])
    crawlOneUrlMock.mockImplementation(async (url: string) => page(url))
    const realUpdate = store.updateUrlJob.bind(store)
    let thrown = false
    store.updateUrlJob = async (id, patch) => {
      // The body is stored while the job is still claimed (running).
      if (patch.status === 'running' && patch.html !== undefined && !thrown) {
        thrown = true
        throw new Error('unsupported Unicode escape sequence')
      }
      return realUpdate(id, patch)
    }
    await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    const [job] = await store.listJobsForRun(run.id)
    expect(job!.status).toBe('failed')
    expect(job!.errorDetail).toBe('storage_failed: unsupported Unicode escape sequence')
  })

  it('complete when every discovered URL was attempted, even if some failed', async () => {
    const store = createMemoryFindingsStore()
    const run = await seed(store, ['https://p4.example/ok', 'https://p4.example/gone'])
    crawlOneUrlMock.mockImplementation(async (url: string) =>
      url.endsWith('/gone') ? page(url, { status: 404, errorDetail: 'http_404' }) : page(url),
    )
    const tick = await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    expect(tick.done).toBe(true)
    expect(tick.status).toBe('complete')
    const r = (await store.getRun(run.id))!
    expect(r.urlsFailed).toBe(1)
    expect(r.partialReason).toBeNull()
    expect(r.progressPhase).toBe('complete')
    expect(r.coverageNotes.some((n) => n.code === 'fetch_failure' && n.url === 'https://p4.example/gone')).toBe(true)
  })

  it('partial when the crawl stopped before attempting everything, with the reason', async () => {
    const store = createMemoryFindingsStore()
    const run = await seed(store, ['https://p4.example/a'], { urlsFound: 5, urlCap: 1 })
    crawlOneUrlMock.mockImplementation(async (url: string) => page(url))
    const tick = await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    expect(tick.status).toBe('partial')
    expect((await store.getRun(run.id))!.partialReason).toMatch(/^cap: found 5 URLs, attempted 1/)
  })

  it('render budget spent → URL re-queued (never judged on the shell), run stays running', async () => {
    const store = createMemoryFindingsStore()
    const run = await seed(store, ['https://p4.example/shell'])
    crawlOneUrlMock.mockImplementation(async (url: string) =>
      page(url, {
        renderMode: 'render_failed',
        renderEvidence: { renderNeeded: true, renderError: 'skip_render', renderNeededReasons: ['spa_shell'] },
      }),
    )
    const tick = await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    expect(tick.done).toBe(false)
    const [job] = await store.listJobsForRun(run.id)
    expect(job!.status).toBe('queued')
  })

  it('writes last_progress_at and the phase on every batch', async () => {
    const store = createMemoryFindingsStore()
    const run = await seed(store, ['https://p4.example/a', 'https://p4.example/b'])
    crawlOneUrlMock.mockImplementation(async (url: string) => page(url))
    const phases: string[] = []
    const real = store.updateRun.bind(store)
    store.updateRun = async (id, patch) => {
      if (patch.lastProgressAt && patch.progressPhase) phases.push(patch.progressPhase)
      return real(id, patch)
    }
    await processCrawlTick(run.id, { store, chunkSize: 1, deadlineMs: 10_000 })
    expect(phases.filter((p) => p === 'crawling').length).toBeGreaterThanOrEqual(2)
    expect((await store.getRun(run.id))!.lastProgressAt).toBeTruthy()
  })

  it('invariant crawled + failed ≤ discovered is checked and described', () => {
    expect(checkProgressInvariant({ crawled: 10, failed: 2, clientOnly: 0, discovered: 12 })).toBeNull()
    expect(checkProgressInvariant({ crawled: 1533, failed: 0, clientOnly: 0, discovered: 1000 })).toMatch(
      /1533 > discovered 1000/,
    )
  })

  it('robots-only skip notes do not make a crawl partial', () => {
    expect(
      partialReasonFor({
        run: { coverageNotes: [], urlCap: null, isPartial: false, partialReason: null },
        notes: [{ code: 'discovery_cap', detail: 'Skipped 3 URL(s) disallowed by robots.txt for SEORANKO crawler' }],
        urlsFound: 10,
        urlsDiscovered: 10,
        postCrawlFailed: false,
      }),
    ).toBeNull()
  })
})
