/**
 * minsofurniture.co.uk run b2b55687 (24 Dec): 167/167 pages in 6.5 min, then
 * every post-crawl tick failed before any check ran — listJobsForRun read
 * select=* (54 MB of page HTML) in 100-row statements and hit the 8 s
 * statement timeout. Ticks were started by the minute heartbeat only (the
 * breaker stops chaining), 17–47 s each, one phase skipped per 3 ticks.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryFindingsStore, resetMemoryFindingsStore, useMemoryFindingsStore } from './index'
import { processCrawlTick } from './orchestrator'
import {
  advancePostCrawlPhases,
  postCrawlPhaseNeedsPages,
} from './post-crawl'
import {
  CRAWL_MAX_NO_PROGRESS_TICKS,
  CRAWL_POST_CRAWL_PHASE_BUDGET_MS,
  POST_CRAWL_PHASE_IDS,
} from './constants'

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
  rollupAndClassify: () => ({ findings: [], internalEvidence: [] }),
}))

type Store = ReturnType<typeof createMemoryFindingsStore>

async function drainedRun(store: Store, phase: string, extra: Record<string, unknown> = {}) {
  const run = await store.createRun({ siteId: 'shop', userId: 'u', origin: 'https://shop.example.test' })
  await store.enqueueUrls(run.id, ['https://shop.example.test/', 'https://shop.example.test/p'])
  for (const job of await store.claimUrlChunk(run.id, 2)) {
    await store.updateUrlJob(job.id, { status: 'crawled', httpStatus: 200, html: '<html><body>x</body></html>' })
  }
  await store.updateRun(run.id, {
    status: 'running',
    urlsDiscovered: 2,
    urlsFound: 2,
    urlsCrawled: 2,
    postCrawlPhase: phase as never,
    ...extra,
  })
  return run
}

/** A heartbeat tick: a fresh store handle each time, never chained. */
const heartbeatTick = (runId: string) =>
  processCrawlTick(runId, { store: createMemoryFindingsStore(), deadlineMs: 10_000 })

describe('post-crawl ticks started only by the heartbeat', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    applyMock.impl = null
  })

  it(`the no-progress count is persisted on the run; after ${CRAWL_MAX_NO_PROGRESS_TICKS} ticks the phase is failed, logged and the next phase runs`, async () => {
    const store = createMemoryFindingsStore()
    const run = await drainedRun(store, 'topic_24')
    applyMock.impl = async () => {
      throw new Error('canceling statement due to statement timeout')
    }
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (let i = 1; i < CRAWL_MAX_NO_PROGRESS_TICKS; i++) {
      await heartbeatTick(run.id)
      const r = (await store.getRun(run.id))!
      expect(r.noProgressTicks).toBe(i) // survives across separate heartbeat ticks
      expect(r.postCrawlPhase).toBe('topic_24')
    }
    await heartbeatTick(run.id)
    const after = (await store.getRun(run.id))!
    expect(after.postCrawlPhase).toBe('topic_25')
    expect(after.noProgressTicks).toBe(0)
    expect(after.postCrawlErrors).toEqual([
      expect.objectContaining({ phase: 'topic_24', reason: 'post-crawl failed: canceling statement due to statement timeout' }),
    ])
    expect(err).toHaveBeenCalledWith(
      '[crawl-breaker] post-crawl phase failed — skipped',
      expect.objectContaining({ phase: 'topic_24', next: 'topic_25', trigger: 'no_progress_ticks' }),
    )
    err.mockRestore()
  })

  it(`a phase over its ${CRAWL_POST_CRAWL_PHASE_BUDGET_MS / 1000} s budget across ticks is failed and skipped even while it moves its cursor`, async () => {
    const store = createMemoryFindingsStore()
    const run = await drainedRun(store, 'topic_71', { postCrawlPhaseMs: CRAWL_POST_CRAWL_PHASE_BUDGET_MS - 20 })
    let n = 0
    applyMock.impl = async (input) => {
      const { run: r } = input as { run: { id: string } }
      await new Promise((res) => setTimeout(res, 60))
      // Moves its cursor every tick — never a "no-progress" tick.
      await store.updateRun(r.id, { postCrawlCursor: { pageIndex: ++n } as never })
      return { phase: 'topic_71', complete: false, notes: [], didRollup: false, topicEmits: [], persistMs: 0 }
    }
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await heartbeatTick(run.id)
    const after = (await store.getRun(run.id))!
    expect(after.postCrawlPhase).toBe('topic_72')
    expect(after.postCrawlPhaseMs).toBe(0)
    expect(after.postCrawlErrors?.[0]?.phase).toBe('topic_71')
    expect(after.postCrawlErrors?.[0]?.reason).toMatch(/over its 60 s budget/)
    expect(err).toHaveBeenCalledWith(
      '[crawl-breaker] post-crawl phase failed — skipped',
      expect.objectContaining({ phase: 'topic_71', trigger: 'phase_budget' }),
    )
    err.mockRestore()
  })

  it('phase time accumulates across ticks on the same phase and resets when the phase changes', async () => {
    const store = createMemoryFindingsStore()
    const run = await drainedRun(store, 'topic_71')
    let n = 0
    applyMock.impl = async (input) => {
      const { run: r } = input as { run: { id: string } }
      await new Promise((res) => setTimeout(res, 30))
      await store.updateRun(r.id, { postCrawlCursor: { pageIndex: ++n } as never })
      return { phase: 'topic_71', complete: false, notes: [], didRollup: false, topicEmits: [], persistMs: 0 }
    }
    await heartbeatTick(run.id)
    const first = (await store.getRun(run.id))!.postCrawlPhaseMs ?? 0
    await heartbeatTick(run.id)
    const second = (await store.getRun(run.id))!.postCrawlPhaseMs ?? 0
    expect(first).toBeGreaterThanOrEqual(25)
    expect(second).toBeGreaterThan(first)
    applyMock.impl = async (input) => {
      const { run: r } = input as { run: { id: string } }
      await store.updateRun(r.id, { postCrawlPhase: 'topic_72', postCrawlCursor: null })
      return { phase: 'topic_72', complete: false, notes: [], didRollup: false, topicEmits: [], persistMs: 0 }
    }
    await heartbeatTick(run.id)
    expect((await store.getRun(run.id))!.postCrawlPhaseMs).toBe(0)
  })
})

describe('a post-crawl tick loads only what its phase needs', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    applyMock.impl = null
  })

  it('robots/sitemap phases (22, 24, 25, 28) never load page HTML; page phases do', () => {
    for (const p of ['persist_inspection', 'topic_22', 'topic_24', 'topic_25', 'topic_28', 'rollup', 'resolve_sources']) {
      expect(postCrawlPhaseNeedsPages(p as never)).toBe(false)
    }
    // topic_26 reads the crawl's stored pages so it re-requests only URLs the
    // crawl never fetched.
    for (const p of ['persist_graph', 'link_status', 'topic_26', 'topic_15', 'topic_19', 'topic_21', 'topic_55_59', 'topic_71', 'topic_72', 'full_snapshot']) {
      expect(postCrawlPhaseNeedsPages(p as never)).toBe(true)
    }
    for (const p of POST_CRAWL_PHASE_IDS) expect(typeof postCrawlPhaseNeedsPages(p)).toBe('boolean')
  })

  it('a topic_24 tick reads no page bodies and no full job list', async () => {
    const store = createMemoryFindingsStore()
    const run = await drainedRun(store, 'topic_24')
    const bodies = vi.spyOn(store, 'listJobBodies')
    const fullJobs = vi.spyOn(store, 'listJobsForRun')
    let seenPages = -1
    applyMock.impl = async (input) => {
      seenPages = (input as { pages: unknown[] }).pages.length
      return { phase: 'topic_25', complete: false, notes: [], didRollup: false, topicEmits: [], persistMs: 0 }
    }
    await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    expect(bodies).not.toHaveBeenCalled()
    expect(fullJobs).not.toHaveBeenCalled()
    expect(seenPages).toBe(0)
  })

  it('a page phase loads bodies by id (never the full job list with HTML)', async () => {
    const store = createMemoryFindingsStore()
    const run = await drainedRun(store, 'topic_15')
    const bodies = vi.spyOn(store, 'listJobBodies')
    const fullJobs = vi.spyOn(store, 'listJobsForRun')
    let seen: Array<{ html: string }> = []
    applyMock.impl = async (input) => {
      // The phase loop asks for pages when it reaches a page phase.
      const loaded = await (input as { loadPages: () => Promise<{ pages: Array<{ html: string }> }> }).loadPages()
      seen = loaded.pages
      return { phase: 'topic_19', complete: false, notes: [], didRollup: false, topicEmits: [], persistMs: 0 }
    }
    await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    expect(bodies).toHaveBeenCalledTimes(1)
    expect(bodies.mock.calls[0]![1]).toHaveLength(2)
    expect(fullJobs).not.toHaveBeenCalled()
    expect(seen.map((p) => p.html)).toEqual(['<html><body>x</body></html>', '<html><body>x</body></html>'])
  })

  it('the phase loop stops before a page phase when this tick loaded no pages — never runs a page check on nothing', async () => {
    const adv = await advancePostCrawlPhases({
      origin: 'https://shop.example.test',
      pages: [],
      siteId: 'shop',
      phase: 'topic_28',
      cursor: null,
      sitemapInspection: null,
      linkGraph: null,
      deadlineAt: Date.now() + 20_000,
      pagesLoaded: false,
    })
    // topic_28 ran (no inspection → nothing to report); topic_26 reads pages,
    // so with no loader it is left for a tick that has them.
    expect(adv.phase).toBe('topic_26')
    expect(adv.complete).toBe(false)
  })

  it('every tick logs per-step timings and the time outside check work', async () => {
    const store = createMemoryFindingsStore()
    const run = await drainedRun(store, 'topic_24')
    applyMock.impl = async () => ({ phase: 'topic_25', complete: false, notes: [], didRollup: false, topicEmits: [], persistMs: 3 })
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const tick = await processCrawlTick(run.id, { store, deadlineMs: 10_000 })
    expect(tick.timings?.steps).toEqual(
      expect.objectContaining({ getRun: expect.any(Number), startRun: expect.any(Number), counts: expect.any(Number), 'pc.markPhase': expect.any(Number), finalWrite: expect.any(Number) }),
    )
    expect(tick.timings?.steps).not.toHaveProperty('pc.pageBodies')
    expect(tick.timings?.overheadMs).toEqual(expect.any(Number))
    expect(info).toHaveBeenCalledWith('[crawl-tick]', expect.objectContaining({ steps: expect.any(Object), overheadMs: expect.any(Number) }))
    info.mockRestore()
  })
})
