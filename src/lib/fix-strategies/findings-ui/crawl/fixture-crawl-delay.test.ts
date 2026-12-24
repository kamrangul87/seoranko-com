/**
 * Fixture e2e 35171b33 / crawl run 2be177e8 (24 Dec): the fixture's robots.txt
 * has `Crawl-delay: 10`. Since #299 page fetches honour it, and the 30 s fetch
 * step timeout wrapped the wait for the host's politeness slot. With 4 fetches
 * started together, the 4th and 5th pages waited 30 s and 40 s for their turn
 * and failed `step_timeout:fetch:30000ms` before sending a request
 * (about.html and /blog/). The run then ended "complete" with 3 of 6 crawled.
 *
 * Same shape here, scaled down: 4 sitemap URLs, 2 more reached only by
 * link-graph expansion from the homepage (about.html, /blog/), robots
 * `Crawl-delay: 1`, fetch step timeout 2.5 s, concurrency 4. Real politeness
 * slot (acquireHostFetchSlot), fake network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryFindingsStore, resetMemoryFindingsStore, useMemoryFindingsStore } from './index'
import { processCrawlTick } from './orchestrator'
import { acquireHostFetchSlot, setHostCrawlDelay } from './rate-limit'
import { parseRobotsForCrawler } from './crawler-identity'

const ORIGIN = 'https://fixture.example.test'
const ROBOTS = 'User-agent: *\nAllow: /\n# Topic 22\nCrawl-delay: 1\nDisallow:\n'

const LINKS: Record<string, string[]> = {
  '/': ['/about.html', '/blog/', '/privacy.html', '/gone.html'],
  '/about.html': ['/'],
  '/blog/': ['/'],
  '/privacy.html': ['/'],
  '/old-blog': [],
}

const fetchStarts: Array<{ path: string; at: number }> = []

const crawlOneUrlMock = vi.hoisted(() => vi.fn())
vi.mock('./fetch-page', () => ({
  crawlOneUrl: (...args: unknown[]) => crawlOneUrlMock(...args),
}))
// The tick reads robots.txt itself (robotsForRun) and registers Crawl-delay.
vi.mock('./safe-crawl-fetch', () => ({
  safeCrawlFetch: async (url: string) =>
    url.endsWith('/robots.txt')
      ? { ok: true, status: 200, text: ROBOTS }
      : { ok: false, status: 404, text: '' },
}))
vi.mock('@/lib/fetch-page-content', async (orig) => ({
  ...(await orig<typeof import('@/lib/fetch-page-content')>()),
  isSafePublicUrl: () => true,
}))
vi.mock('./run-detectors', () => ({
  runDetectorsOnPages: async () => [],
  rollupAndClassify: () => ({ findings: [], internalEvidence: [] }),
}))

/** Fake fetch that goes through the real host politeness slot, as crawlOneUrl does. */
async function fakeCrawlOneUrl(
  url: string,
  opts?: { slotDeadlineAt?: number; onSlotAcquired?: () => void },
) {
  const release = await acquireHostFetchSlot(url, {
    deadlineAt: opts?.slotDeadlineAt,
    onAcquired: opts?.onSlotAcquired,
  })
  try {
    const path = new URL(url).pathname
    fetchStarts.push({ path, at: Date.now() })
    await new Promise((r) => setTimeout(r, 50))
    const status = path === '/gone.html' ? 404 : 200
    const html = `<html><body><h1>${path}</h1>${(LINKS[path] ?? [])
      .map((p) => `<a href="${p}">${p}</a>`)
      .join('')}</body></html>`
    return {
      requestedUrl: url,
      finalUrl: url,
      status,
      html: status === 200 ? html : null,
      rawHtml: status === 200 ? html : null,
      headers: new Headers({ 'content-type': 'text/html' }),
      streamComplete: true,
      clientOnly: false,
      stable: true,
      crawlerCausedBackoff: false,
      evidence: { attempts: [] },
      errorDetail: status === 404 ? 'http_404' : null,
      renderMode: 'http' as const,
      rawHtmlHash: null,
      renderedHtmlHash: null,
      renderEvidence: null,
    }
  } finally {
    release()
  }
}

describe('fixture crawl under robots Crawl-delay (e2e 35171b33)', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    fetchStarts.length = 0
    crawlOneUrlMock.mockReset()
    crawlOneUrlMock.mockImplementation(fakeCrawlOneUrl)
    // The parse the tick applies via robotsForRun → setHostCrawlDelay.
    expect(parseRobotsForCrawler(ROBOTS).crawlDelaySeconds).toBe(1)
  })
  afterEach(() => setHostCrawlDelay(ORIGIN, null))

  it('crawls every page — sitemap and link-expanded — before completing; the Crawl-delay wait never times a page out', async () => {
    const store = createMemoryFindingsStore()
    const run = await store.createRun({ siteId: 'fixture', userId: 'u', origin: ORIGIN })
    const seed = ['/', '/privacy.html', '/old-blog', '/gone.html'].map((p) => ORIGIN + p)
    await store.enqueueUrls(run.id, seed)
    await store.updateRun(run.id, {
      status: 'queued',
      urlsDiscovered: seed.length,
      urlsFound: seed.length,
      postCrawlPhase: 'done',
    })

    let tick = await processCrawlTick(run.id, {
      store,
      deadlineMs: 20_000,
      stepTimeoutMs: 2_500,
      concurrency: 4,
    })
    for (let i = 0; i < 5 && !tick.done; i++) {
      tick = await processCrawlTick(run.id, { store, deadlineMs: 20_000, stepTimeoutMs: 2_500, concurrency: 4 })
    }

    const jobs = await store.listJobsForRun(run.id)
    const byPath = Object.fromEntries(jobs.map((j) => [new URL(j.url).pathname, j]))
    expect(Object.keys(byPath).sort()).toEqual(
      ['/', '/about.html', '/blog/', '/gone.html', '/old-blog', '/privacy.html'].sort(),
    )
    // The two pages that failed live: crawled, not step_timeout.
    expect(byPath['/about.html']!.status).toBe('crawled')
    expect(byPath['/blog/']!.status).toBe('crawled')
    for (const j of jobs) expect(j.errorDetail ?? '').not.toMatch(/step_timeout/)
    expect(byPath['/gone.html']!.status).toBe('failed') // the seeded 404 only
    // Politeness kept: page fetches at least the Crawl-delay apart.
    const starts = fetchStarts.map((f) => f.at).sort((a, b) => a - b)
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(990)
    // Complete only with an empty queue and nothing left to expand.
    const end = (await store.getRun(run.id))!
    expect(tick.done).toBe(true)
    expect(end.status).toBe('complete')
    expect(jobs.filter((j) => j.status === 'queued' || j.status === 'running')).toEqual([])
    expect(end.urlsCrawled).toBe(5)
  }, 60_000)

  it('a page whose politeness turn falls after the tick goes back on the queue, not failed', async () => {
    const store = createMemoryFindingsStore()
    const run = await store.createRun({ siteId: 'fixture', userId: 'u', origin: ORIGIN })
    const urls = ['/', '/privacy.html', '/old-blog'].map((p) => ORIGIN + p)
    await store.enqueueUrls(run.id, urls)
    await store.updateRun(run.id, { status: 'queued', urlsDiscovered: 3, urlsFound: 3, postCrawlPhase: 'done' })
    // Hard deadline ≈ 30 s + soft; step 29 s → slot deadline ≈ 1.1 s: only the
    // first page gets its turn this tick.
    const tick = await processCrawlTick(run.id, { store, deadlineMs: 100, stepTimeoutMs: 29_000, concurrency: 4 })
    expect(tick.done).toBe(false)
    const jobs = await store.listJobsForRun(run.id)
    expect(jobs.filter((j) => j.status === 'failed')).toEqual([])
    expect(jobs.some((j) => j.status === 'queued')).toBe(true)
  }, 30_000)
})
