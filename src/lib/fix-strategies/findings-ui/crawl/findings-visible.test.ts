/**
 * Run 0f13283c (minsofurniture.co.uk, 24 Dec): 167/167 pages checked, then
 * the topic_21 site-wide check stalled (CPU-bound) and every tick was killed
 * at the 300 s limit. The run ended "Failed" with 0 findings and "partial
 * coverage". Page findings must never depend on a site-wide check.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryFindingsStore, resetMemoryFindingsStore, useMemoryFindingsStore } from './index'
import { processCrawlTick } from './orchestrator'
import { advancePostCrawlPhases, crawlFetchCache } from './post-crawl'
import { recoverFailedRunsWithCheckedPages } from './page-findings'
import { finishRunStorage } from './run-storage'
import { compactStoredHtml } from './html-compact'
import { aggregateInternalEmits } from './emit-compaction'
import {
  crawlCoverageLine,
  crawlProgressLabel,
  skippedCheckLine,
} from './crawl-progress-ui'
import { CRAWL_MAX_NO_PROGRESS_TICKS } from './constants'

const applyMock = vi.hoisted(() => ({ impl: null as null | ((input: unknown) => Promise<unknown>) }))
vi.mock('./post-crawl', async (orig) => {
  const real = await orig<typeof import('./post-crawl')>()
  return {
    ...real,
    applyPostCrawlTick: (input: Parameters<typeof real.applyPostCrawlTick>[0]) =>
      applyMock.impl ? applyMock.impl(input) : real.applyPostCrawlTick(input),
  }
})
vi.mock('./run-detectors', async (orig) => ({
  ...(await orig<typeof import('./run-detectors')>()),
  // One actionable finding per page emit, as the real rollup would.
  rollupAndClassify: (emits: Array<{ topicId: string; pageUrl: string | null; verdict: string }>) => ({
    findings: emits.map((e) => ({
      topicId: e.topicId,
      kind: 'k',
      verdict: e.verdict,
      severity: 'high',
      detail: 'd',
      pageUrl: e.pageUrl,
      declarationSite: null,
      autoFixable: false,
      proposedDiff: null,
      evidenceValues: null,
      bucket: 'actionable',
    })),
    internalEvidence: [],
  }),
}))

type Store = ReturnType<typeof createMemoryFindingsStore>

/** Every page checked, one page finding staged, post-crawl not started. */
async function pagesCheckedRun(store: Store, pages = 3) {
  const run = await store.createRun({ siteId: 'shop', userId: 'u', origin: 'https://shop.example.test' })
  const urls = Array.from({ length: pages }, (_, i) => `https://shop.example.test/p/${i}`)
  await store.enqueueUrls(run.id, urls)
  for (const job of await store.claimUrlChunk(run.id, pages)) {
    await store.updateUrlJob(job.id, {
      status: 'crawled',
      httpStatus: 200,
      html: '<html><head><meta name="generator" content="WordPress 6.4"></head><body>x</body></html>',
    })
  }
  await store.appendRunEmits(run.id, [
    {
      topicId: '30',
      kind: 'k',
      verdict: 'missing-title',
      severity: 'high',
      detail: 'd',
      pageUrl: urls[0]!,
      declarationSite: null,
      autoFixable: false,
      proposedDiff: null,
      evidenceValues: null,
      bucket: 'actionable',
    },
  ] as never)
  await store.updateRun(run.id, { status: 'running', urlsDiscovered: pages, urlsFound: pages, urlsCrawled: pages })
  return run
}

describe('page findings are published before any site-wide check', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    applyMock.impl = null
  })

  it('a post-crawl check forced to fail still publishes the page findings, and the run ends "Complete with errors"', async () => {
    const store = createMemoryFindingsStore()
    const run = await pagesCheckedRun(store)
    applyMock.impl = async () => {
      throw new Error('forced post-crawl failure')
    }
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    // Findings visible after the first tick that saw every page checked.
    const findings = await store.listFindings({ siteId: 'shop' })
    expect(findings.map((f) => f.verdict)).toEqual(['missing-title'])
    expect((await store.getRun(run.id))!.pageFindingsPublishedAt).toBeTruthy()

    // The site-wide check keeps failing: it is skipped, never hides findings.
    for (let i = 0; i < 2 * CRAWL_MAX_NO_PROGRESS_TICKS + 2; i++) {
      await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    }
    const mid = (await store.getRun(run.id))!
    expect(mid.postCrawlErrors?.[0]?.phase).toBe('persist_inspection')
    expect((await store.listFindings({ siteId: 'shop' })).length).toBe(1)
    err.mockRestore()
  })

  it('a failed run whose pages were all checked is recovered: findings published, "Complete with errors", checks named in plain words', async () => {
    const store = createMemoryFindingsStore()
    const run = await pagesCheckedRun(store, 167)
    await store.updateRun(run.id, {
      status: 'failed',
      postCrawlPhase: 'topic_21',
      errorDetail: 'post-crawl topic_21 CPU stall',
      finishedAt: new Date().toISOString(),
    })
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    expect(await recoverFailedRunsWithCheckedPages(store)).toEqual([run.id])
    info.mockRestore()
    const after = (await store.getRun(run.id))!
    expect(after.status).toBe('partial')
    expect(await store.listFindings({ siteId: 'shop' })).toHaveLength(1)
    expect(after.partialReason).toMatch(/^Complete with errors: Blocked CSS\/JS check didn't finish: results for it aren't included; Search Console checks didn't run/)
    expect(crawlProgressLabel(after)).toBe('Complete with errors')
    expect(
      crawlCoverageLine({ ...after, postCrawlErrors: after.postCrawlErrors }),
    ).toBe("All 167 pages checked · 6 site-wide checks didn't finish")
  })

  it('a run stopped before all pages were reached is NOT relabelled (partial coverage stays honest)', async () => {
    const store = createMemoryFindingsStore()
    const run = await pagesCheckedRun(store, 3)
    await store.updateRun(run.id, { status: 'failed', urlsDiscovered: 10, urlsFound: 10 })
    expect(await recoverFailedRunsWithCheckedPages(store)).toEqual([])
    expect((await store.getRun(run.id))!.status).toBe('failed')
  })

  it('coverage line: one site-wide check', () => {
    expect(
      crawlCoverageLine({ urlsFound: 167, urlsCrawled: 167, postCrawlErrors: [{ phase: 'topic_21' }] }),
    ).toBe("All 167 pages checked · 1 site-wide check didn't finish")
    expect(skippedCheckLine('topic_26')).toBe("Sitemap URL check didn't finish: results for it aren't included")
    expect(crawlCoverageLine({ urlsFound: 167, urlsCrawled: 120 })).toBeNull()
  })
})

describe('a tick killed at the time limit still counts', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    applyMock.impl = null
  })

  it('the no-progress count is on the row while the tick runs (a killed tick leaves it)', async () => {
    const store = createMemoryFindingsStore()
    const run = await pagesCheckedRun(store)
    await store.updateRun(run.id, { postCrawlPhase: 'topic_21', pageFindingsPublishedAt: new Date().toISOString() })
    let midTick = -1
    applyMock.impl = async () => {
      midTick = (await store.getRun(run.id))!.noProgressTicks ?? 0
      throw new Error('stalled')
    }
    await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    expect(midTick).toBe(1)
  })

  it(`after ${CRAWL_MAX_NO_PROGRESS_TICKS} killed ticks the phase is skipped before it runs again`, async () => {
    const store = createMemoryFindingsStore()
    const run = await pagesCheckedRun(store)
    await store.updateRun(run.id, {
      postCrawlPhase: 'topic_21',
      noProgressTicks: CRAWL_MAX_NO_PROGRESS_TICKS,
      pageFindingsPublishedAt: new Date().toISOString(),
    })
    let phaseSeen: string | null = null
    applyMock.impl = async (input) => {
      phaseSeen = (input as { run: { postCrawlPhase: string } }).run.postCrawlPhase
      return { phase: 'topic_55_59', complete: false, notes: [], didRollup: false, topicEmits: [], persistMs: 0 }
    }
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    expect(phaseSeen).toBe('topic_55_59')
    const after = (await store.getRun(run.id))!
    expect(after.postCrawlErrors?.[0]?.phase).toBe('topic_21')
    expect(err).toHaveBeenCalledWith(
      '[crawl-breaker] post-crawl phase failed — skipped',
      expect.objectContaining({ phase: 'topic_21', trigger: 'killed_or_stalled_ticks' }),
    )
    err.mockRestore()
  })
})

describe('post-crawl requests and writes', () => {
  it('topic_26 answers from the crawl for pages it fetched (2xx) and only fetches the rest', async () => {
    const cache = crawlFetchCache([
      { url: 'https://shop.example.test/a', html: '<html>a</html>', status: 200, clientOnly: false },
      { url: 'https://shop.example.test/b', html: '<html>b</html>', status: 404, clientOnly: false },
    ])
    const real = vi.fn(async () => new Response('net', { status: 200 }))
    const f = cache.wrap(real as never)
    expect(await (await f('https://shop.example.test/a/')).text()).toBe('<html>a</html>')
    await f('https://shop.example.test/b')
    await f('https://elsewhere.example.test/')
    expect(cache.stats).toEqual({ reused: 1, fetched: 2 })
    expect(real).toHaveBeenCalledTimes(2)
  })

  it('checkpoints are written once per phase, not per batch', async () => {
    const checkpoints: string[] = []
    await advancePostCrawlPhases({
      origin: 'https://shop.example.test',
      pages: [],
      phase: 'topic_22',
      cursor: null,
      sitemapInspection: null,
      linkGraph: null,
      deadlineAt: Date.now() + 20_000,
      pagesLoaded: false,
      onCheckpoint: async (s) => {
        checkpoints.push(s.phase)
      },
    })
    // 22 → 24 → 25 → 28 → (26 needs pages) all finish within
    // POST_CRAWL_CHECKPOINT_MIN_MS: they share the caller's final write
    // instead of one write each (never more than one per phase).
    expect(checkpoints).toEqual([])
  })

  it('a phase change writes a checkpoint once 5 s have passed since the last one', async () => {
    const checkpoints: string[] = []
    let now = Date.now()
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => (now += 3_000))
    try {
      await advancePostCrawlPhases({
        origin: 'https://shop.example.test',
        pages: [],
        phase: 'topic_22',
        cursor: null,
        sitemapInspection: null,
        linkGraph: null,
        deadlineAt: now + 600_000,
        pagesLoaded: false,
        onCheckpoint: async (s) => {
          checkpoints.push(s.phase)
        },
      })
    } finally {
      spy.mockRestore()
    }
    expect(checkpoints.length).toBeGreaterThan(0)
    expect(new Set(checkpoints).size).toBe(checkpoints.length)
  })
})

describe('storage', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
  })

  it('stored HTML drops <style>/<svg> contents but keeps every tag and the head', () => {
    const html =
      '<html><head><meta name="robots" content="noindex"><link rel="canonical" href="/a"><style>.a{b:c}</style></head><body><svg viewBox="0 0 1 1"><path d="M0"/></svg><a href="/x">x</a></body></html>'
    expect(compactStoredHtml(html)).toBe(
      '<html><head><meta name="robots" content="noindex"><link rel="canonical" href="/a"><style></style></head><body><svg viewBox="0 0 1 1"></svg><a href="/x">x</a></body></html>',
    )
  })

  it('a finished run keeps its platform fingerprint and leaves no page HTML', async () => {
    const store = createMemoryFindingsStore()
    const run = await pagesCheckedRun(store)
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const r = await finishRunStorage(store, run.id)
    info.mockRestore()
    expect(r).toEqual({
      platform: 'wordpress',
      bodiesCleared: 3,
      internalEmitsBefore: 0,
      internalEmitsAfter: 0,
      linkEdgesDeleted: 0,
    })
    expect((await store.listJobsForRun(run.id)).every((j) => j.html == null)).toBe(true)
    expect((await store.getRun(run.id))!.detectedPlatform).toBe('wordpress')
  })
})

describe('"left alone" emits after a run finishes', () => {
  const emit = (verdict: string, page: string, bucket = 'internal') =>
    ({
      topicId: '74',
      kind: 'k',
      verdict,
      severity: null,
      detail: 'd',
      pageUrl: page,
      declarationSite: null,
      autoFixable: false,
      proposedDiff: null,
      evidenceValues: null,
      bucket,
    }) as never

  it('are kept aggregated only: one row per (check, verdict), page count, five sample pages', () => {
    const pages = Array.from({ length: 167 }, (_, i) => `https://shop.example.test/p/${i}`)
    const out = aggregateInternalEmits([
      ...pages.map((p) => emit('not_origin_prefixed_external', p)),
      ...pages.slice(0, 10).map((p) => emit('suppress-unknown-type', p)),
      emit('missing-title', pages[0]!, 'actionable'),
    ])
    expect(out).toHaveLength(2)
    expect(out[0]!.evidenceValues).toEqual({ aggregated: true, pages: 167, samplePages: pages.slice(0, 5) })
    expect(out[1]!.evidenceValues).toMatchObject({ aggregated: true, pages: 10 })
    // Re-aggregating aggregated rows keeps the counts.
    expect(aggregateInternalEmits(out)[0]!.evidenceValues).toMatchObject({ pages: 167 })
  })

  it('finishRunStorage replaces a finished run\'s internal emits with the aggregate', async () => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    const store = createMemoryFindingsStore()
    const run = await pagesCheckedRun(store)
    await store.appendRunEmits(run.id, [emit('a', 'https://s/1'), emit('a', 'https://s/2'), emit('b', 'https://s/1')])
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const r = await finishRunStorage(store, run.id)
    info.mockRestore()
    expect(r).toMatchObject({ internalEmitsBefore: 3, internalEmitsAfter: 2 })
    const left = await store.listRunEmits(run.id)
    expect(left.filter((e) => e.bucket === 'actionable')).toHaveLength(1)
    expect(left.filter((e) => e.bucket === 'internal')).toHaveLength(2)
  })
})
