/**
 * Chunked crawl orchestrator for Findings UI.
 *
 * Chunk size = CRAWL_URL_CHUNK_SIZE (5). A tick claims multiple chunks while
 * the soft deadline allows (leaving headroom for detectors + post-crawl) so a
 * ~15-page site finishes in one invocation. Soft budget ~240s under Hobby
 * maxDuration=300; remaining URLs resume on the next /tick after lease release.
 *
 * Status:
 * - complete = frontier exhausted (no cap), queue empty, no coverage gaps
 * - partial = discovery/maxUrls cap, or client_only / fetch failures / backoff
 *   / stream_incomplete after the queue drains. Mid-tick time_limit with URLs
 *   still queued → stays running (resume on next tick).
 * - failed = ticks stopped reaching the run (abandoned) past CRAWL_ABANDONED_MS,
 *   or an unrecoverable tick error after reclaim.
 *
 * Stuck-running root cause (fixed): claimUrlChunk sets jobs to `running`; if the
 * serverless tick is killed before those jobs are terminal, they stay `running`,
 * `done` (queued===0 && running===0) never becomes true, and finished_at stays
 * null. Fix: reclaim orphaned `running` jobs at tick start + abandon timeout.
 */

import { attachPageStatus } from '../page-status'
import * as Sentry from '@sentry/nextjs'
import { mergeToolLimitationNotes } from './not-measured'
import {
  CRAWL_ABANDONED_MS,
  CRAWL_DETECTOR_BATCH_BUDGET_MS,
  CRAWL_FETCH_CONCURRENCY,
  CRAWL_TICK_FIRST_BATCH_SIZE,
  CRAWL_MAX_DISCOVERED,
  CRAWL_MAX_JOB_ATTEMPTS,
  CRAWL_MAX_NO_PROGRESS_TICKS,
  postCrawlPhaseBudgetMs,
  CRAWL_NO_PROGRESS_BACKOFF_BASE_MS,
  CRAWL_NO_PROGRESS_BACKOFF_MAX_MS,
  CRAWL_PROGRESSIVE_UPSERT_MAX_URLS,
  CRAWL_RENDER_MAX_PER_TICK,
  CRAWL_ROLLUP_RESERVE_MS,
  CRAWL_RENDER_WORST_CASE_MS,
  CRAWL_STEP_TIMEOUT_MS,
  CRAWL_TICK_BATCH_SIZE,
  CRAWL_TICK_HARD_DEADLINE_MS,
  CRAWL_TICK_TIME_BUDGET_MS,
  type CoverageNote,
  type CrawlProgressPhase,
  type CrawlRunRecord,
  type CrawlUrlJob,
  type PendingDiscovery,
} from './constants'
import { sanitisePgText, sha256OfOriginal } from './pg-text'
import { isHostSlotDeadlineError, setHostCrawlDelay } from './rate-limit'
import { detectorStatsTable, type DetectorStats } from './detector-stats'
import { compactInternalEmits } from './emit-compaction'
import { compactStoredHtml } from './html-compact'
import { buildPageDigest } from './page-digest'
import { jsContentDeps } from './js-content-deps'
import { summarisePage } from '@/lib/crawl-render/read-facts'
import { completeWithErrorsReason, publishPageFindings } from './page-findings'
import { finishRunStorage } from './run-storage'
import {
  isStepTimeoutError,
  withStepTimeout,
  withStepTimeoutFromStart,
} from './step-timeout'
import { discoverSameHostUrls, extractSameHostLinks } from './discover'
import { crawlOneUrl, type CrawledPage } from './fetch-page'
import {
  runDetectorsOnPages,
  rollupAndClassify,
  type PriorFiveXXObservation,
} from './run-detectors'
import {
  applyPostCrawlTick,
  isPostCrawlComplete,
  nextPostCrawlPhase,
  postCrawlPhaseNeedsLargeJson,
  wholeSitePagesFromJobs,
} from './post-crawl'
import { getFindingsStore, type FindingsStore } from './store'
import { isSafePublicUrl } from '@/lib/fetch-page-content'
import {
  isDisallowedByRobots,
  parseRobotsForCrawler,
  type RobotsRules,
} from './crawler-identity'
import { safeCrawlFetch } from './safe-crawl-fetch'
import { assertCrawlFitsStorage } from './storage-budget'
import { buildRawRenderMismatch } from '@/lib/crawl-render/raw-render-mismatch'
// Per-page link-edge rows are no longer written during the crawl: nothing
// reads them (the link graph is built from page HTML in persist_graph) and
// the upserts (5,801 rows on a 167-page shop) stalled the free-plan DB.

export type StartCrawlInput = {
  /**
   * Storage budget check with the discovered URL count, before any page is
   * stored (Supabase free plan). Throws StorageLimitError to refuse.
   */
  storageCheck?: (pages: number) => Promise<unknown>
  /** Connected site id, or null for detection-only. */
  siteId: string | null
  userId: string
  origin: string
  /** Public URL, no connected_sites row, no repo credentials. */
  detectOnly?: boolean
  store?: FindingsStore
  /**
   * Optional extra enqueue cap (tests / plan page limit). Hitting this
   * (or CRAWL_MAX_DISCOVERED) marks the run partial — never complete.
   */
  maxUrls?: number
  /**
   * When set with maxUrls, emit an explicit plan_page_limit coverage note
   * naming the plan (never silent truncation).
   */
  planPageLimit?: {
    planLabel: string
  }
  /** Change Monitoring weekly cron vs owner/API start. */
  trigger?: 'manual' | 'scheduled'
}

export type TickPhaseTimings = {
  /** Wall ms spent fetching/rendering URLs this tick. */
  urlFetchMs: number
  /** Wall ms spent in per-page detectors this tick. */
  detectorsMs: number
  /** Wall ms spent in post-crawl phases this tick. */
  postCrawlMs: number
  /** Wall ms spent rollup+upserting findings this tick. */
  upsertMs: number
  /** Wall ms spent in resolve_sources this tick. */
  resolveSourcesMs: number
  /** Chunks claimed this tick (multi-chunk drain). */
  chunksClaimed: number
  /** Post-crawl time spent in checks (postCrawlMs minus checkpoint writes). */
  postCrawlChecksMs?: number
  /** Everything outside check work: totalMs − (fetch + detectors + post-crawl checks + upsert + resolve). */
  overheadMs?: number
  /** Wall ms per named step (reads, writes, loads). */
  steps?: Record<string, number>
  /** Batch writes overlapped with URL work (not counted in overheadMs). */
  bgSteps?: Record<string, number>
  /** Total wall ms for the tick. */
  totalMs: number
}

export type TickResult = {
  runId: string
  status: string
  processedThisTick: number
  remainingQueued: number
  isPartial: boolean
  coverageNotes: CoverageNote[]
  done: boolean
  /** Per-phase timings for ops diagnosis (logged + returned). */
  timings?: TickPhaseTimings
  /** True when this tick advanced nothing (no chaining; backoff applies). */
  noProgress?: boolean
  /** Ticks this run has had so far (chain cap). */
  tickCount?: number
}

/**
 * Topic 3's persistent-5xx window needs a real prior observation, not just
 * the current run's own re-fetch pair (which is only ever seconds apart).
 * Looks up the single most recent OTHER run in this same scope and returns
 * its 5xx-status URLs, keyed by finalUrl — best-effort: no prior run, or a
 * lookup failure, just means persistent-5xx can't fire yet for this run
 * (same as before this existed), not a crawl failure.
 */
export async function buildPriorFiveXXByUrl(
  store: FindingsStore,
  run: { id: string; siteId: string | null; detectOrigin: string | null; userId: string },
): Promise<Map<string, PriorFiveXXObservation>> {
  const byUrl = new Map<string, PriorFiveXXObservation>()
  try {
    const priorRuns = run.siteId
      ? await store.listRunsForSite(run.siteId)
      : run.detectOrigin
        ? await store.listRunsForDetectOrigin(run.userId, run.detectOrigin)
        : []
    const priorRun = priorRuns.find((r) => r.id !== run.id)
    if (!priorRun) return byUrl

    const jobs = await store.listJobSummariesForRun(priorRun.id)
    for (const job of jobs) {
      if (job.httpStatus == null || job.httpStatus < 500 || job.httpStatus >= 600) continue
      if (!job.processedAt) continue
      const key = job.finalUrl ?? job.url
      const observedAtMs = Date.parse(job.processedAt)
      if (Number.isNaN(observedAtMs)) continue
      const existing = byUrl.get(key)
      if (!existing || observedAtMs > existing.observedAtMs) {
        byUrl.set(key, { status: job.httpStatus, observedAtMs })
      }
    }
  } catch (err) {
    console.warn('[orchestrator] buildPriorFiveXXByUrl failed (non-fatal):', err)
  }
  return byUrl
}

/**
 * Create a run and return. Its first tick finds the pages (`pendingDiscovery`),
 * so the caller makes no request to the site.
 */
export async function enqueueCrawlRun(input: {
  siteId: string | null
  userId: string
  origin: string
  detectOnly?: boolean
  store?: FindingsStore
  pending: PendingDiscovery
  trigger?: 'manual' | 'scheduled'
}): Promise<{ runId: string }> {
  const run = await (input.store ?? getFindingsStore()).createRun({
    siteId: input.detectOnly ? null : input.siteId,
    userId: input.userId,
    origin: input.origin.replace(/\/$/, ''),
    detectOnly: input.detectOnly === true,
    trigger: input.trigger,
    pendingDiscovery: input.pending,
  })
  return { runId: run.id }
}

export async function startCrawlRun(
  input: StartCrawlInput,
): Promise<{ runId: string; urlsDiscovered: number; urlsFound: number }> {
  const store = input.store ?? getFindingsStore()
  const run = await store.createRun({
    siteId: input.detectOnly ? null : input.siteId,
    userId: input.userId,
    origin: input.origin.replace(/\/$/, ''),
    detectOnly: input.detectOnly === true,
    trigger: input.trigger === 'scheduled' ? 'scheduled' : 'manual',
  })
  const found = await discoverRunUrls(store, run, input)
  return { runId: run.id, ...found }
}

/** Find the site's pages and queue them. A refused crawl is closed with its reason and throws. */
async function discoverRunUrls(
  store: FindingsStore,
  run: CrawlRunRecord,
  input: Pick<StartCrawlInput, 'maxUrls' | 'planPageLimit' | 'storageCheck'>,
): Promise<{ urlsDiscovered: number; urlsFound: number }> {
  const discovered = await discoverSameHostUrls(run.origin)
  let urls = discovered.urls
  const foundTotal = discovered.foundTotal
  const notes: CoverageNote[] = []

  for (const detail of discovered.notes) {
    if (/capped at/i.test(detail)) {
      notes.push({ code: 'discovery_cap', detail })
    } else if (/fetch failed|fallback/i.test(detail)) {
      notes.push({ code: 'fetch_failure', detail })
    } else {
      notes.push({ code: 'discovery_cap', detail })
    }
  }

  let urlCap: number | null = null
  let capped = discovered.capped

  if (input.maxUrls != null && urls.length > input.maxUrls) {
    urls = urls.slice(0, input.maxUrls)
    capped = true
    urlCap = input.maxUrls
    if (input.planPageLimit?.planLabel) {
      notes.push({
        code: 'plan_page_limit',
        detail: `${input.maxUrls} of ${foundTotal} pages crawled — ${input.planPageLimit.planLabel} plan limit`,
      })
    } else {
      notes.push({
        code: 'discovery_cap',
        detail: `enqueue capped at maxUrls=${input.maxUrls}: found ${foundTotal} same-host URLs, enqueued ${urls.length}, ${foundTotal - urls.length} not crawled`,
      })
    }
  } else if (input.maxUrls != null) {
    // Plan limit recorded even when the site is smaller than the cap —
    // urlCap documents the entitlement applied for this run.
    urlCap = input.maxUrls
    if (discovered.capped) {
      // Safety discovery cap still applied underneath the plan limit.
      urlCap = Math.min(input.maxUrls, CRAWL_MAX_DISCOVERED)
    }
  } else if (discovered.capped) {
    urlCap = CRAWL_MAX_DISCOVERED
  }

  if (discovered.skippedOffHost > 0) {
    notes.push({
      code: 'off_host',
      detail: `Skipped ${discovered.skippedOffHost} off-host sitemap loc(s)`,
    })
  }
  if (discovered.skippedRobots > 0) {
    notes.push({
      code: 'discovery_cap',
      detail: `Skipped ${discovered.skippedRobots} URL(s) disallowed by robots.txt for SEORANKO crawler`,
    })
  }

  notes.push({
    code: 'link_graph_expand',
    detail: `Seed discovery: robots Sitemap locs=${discovered.seeds.fromRobotsSitemaps}, sitemap fallback=${discovered.seeds.fromSitemapFallback}, homepage=${discovered.seeds.fromHomepage}; link-graph expansion during ticks`,
  })

  if (input.storageCheck) {
    try {
      await input.storageCheck(urls.length)
    } catch (err) {
      // Refused before storing a page: close the empty run with the reason.
      await store.updateRun(run.id, {
        status: 'failed',
        progressPhase: 'failed',
        finishedAt: new Date().toISOString(),
        errorDetail: err instanceof Error ? err.message : String(err),
        partialReason: err instanceof Error ? err.message : String(err),
        isPartial: true,
      })
      throw err
    }
  }
  const enqueued = await store.enqueueUrlsReturningNew(run.id, urls)
  // Only while the run is still open: it can be cancelled while we look.
  await store.updateActiveRun(run.id, {
    pendingDiscovery: null,
    progressPhase: 'crawling',
    urlsQueued: enqueued,
    lastProgressAt: new Date().toISOString(),
    urlsFound: foundTotal,
    urlsDiscovered: urls.length,
    urlsSkippedOffHost: discovered.skippedOffHost,
    urlCap,
    discoverySeeds: discovered.seeds,
    coverageNotes: dedupeNotes(notes),
    // Cap means frontier not exhausted → never complete.
    isPartial: capped,
  })

  // Keep robots rules for this run in-process for tick politeness.
  rememberRobotsRules(run.id, discovered.robotsRules)
  applyRobotsCrawlDelay(run.origin, discovered.robotsRules)

  return { urlsDiscovered: urls.length, urlsFound: foundTotal }
}

const robotsByRun = new Map<string, RobotsRules>()

function rememberRobotsRules(runId: string, rules: RobotsRules) {
  robotsByRun.set(runId, rules)
}

/** Honour the site's robots.txt Crawl-delay when stricter than the default. */
function applyRobotsCrawlDelay(origin: string, rules: RobotsRules) {
  const s = rules.crawlDelaySeconds
  setHostCrawlDelay(origin, s != null && s > 0 ? Math.round(s * 1000) : null)
}

async function robotsForRun(runId: string, origin: string): Promise<RobotsRules> {
  const cached = robotsByRun.get(runId)
  if (cached) {
    applyRobotsCrawlDelay(origin, cached)
    return cached
  }
  const robotsUrl = `${origin.replace(/\/$/, '')}/robots.txt`
  if (!isSafePublicUrl(robotsUrl)) return { disallows: [], allows: [] }
  const res = await safeCrawlFetch(robotsUrl)
  const rules = res.ok
    ? parseRobotsForCrawler(res.text)
    : { disallows: [], allows: [] }
  robotsByRun.set(runId, rules)
  applyRobotsCrawlDelay(origin, rules)
  return rules
}

/**
 * Mark queued/running runs whose ticks stopped as `failed`.
 * Call on tick, list, and start so abandoned runs cannot sit at running forever
 * waiting for a client that will never return.
 */
export async function failAbandonedCrawlRuns(
  store: FindingsStore,
  runs: Awaited<ReturnType<FindingsStore['listRunsForSite']>>,
  nowMs: number = Date.now(),
): Promise<number> {
  let n = 0
  for (const run of runs) {
    if (run.status !== 'running' && run.status !== 'queued') continue
    const updated = Date.parse(run.updatedAt)
    if (!Number.isFinite(updated)) continue
    if (nowMs - updated < CRAWL_ABANDONED_MS) continue
    await store.requeueOrphanedRunningJobs(run.id)
    await store.updateRun(run.id, {
      status: 'failed',
      progressPhase: 'failed',
      finishedAt: new Date(nowMs).toISOString(),
      errorDetail: `Abandoned — no tick for ${Math.round(CRAWL_ABANDONED_MS / 60000)}+ minutes`,
      partialReason: 'abandoned: ticks stopped reaching the run',
      isPartial: true,
    })
    n++
  }
  return n
}

/** Thrown inside a tick when the run was finished/stopped by someone else. */
class RunNoLongerActiveError extends Error {
  constructor(runId: string) {
    super(`run ${runId} is no longer queued/running`)
  }
}

export async function processCrawlTick(
  runId: string,
  opts?: {
    store?: FindingsStore
    /** URL jobs claimed per batch (default CRAWL_TICK_BATCH_SIZE). */
    chunkSize?: number
    /** Soft budget (ms): stop claiming URL work after this (default CRAWL_TICK_TIME_BUDGET_MS). */
    deadlineMs?: number
    /** Test seam: override "now" for abandon timeout. */
    nowMs?: number
    /** Test seam: override per-step hard timeout (fetch/render/detectors). */
    stepTimeoutMs?: number
    /** Test seam: pages fetched concurrently (default CRAWL_FETCH_CONCURRENCY). */
    concurrency?: number
    /** Test seam: storage check of a run that still has to find its pages. */
    storageCheck?: (pages: number) => Promise<unknown>
    /** Test seam: per-batch detector budget (default CRAWL_DETECTOR_BATCH_BUDGET_MS). */
    detectorBudgetMs?: number
  },
): Promise<TickResult> {
  const store = opts?.store ?? getFindingsStore()
  const batchSize = Math.max(1, opts?.chunkSize ?? CRAWL_TICK_BATCH_SIZE)
  const concurrency = Math.max(1, opts?.concurrency ?? CRAWL_FETCH_CONCURRENCY)
  const detectorBudgetMs = opts?.detectorBudgetMs ?? CRAWL_DETECTOR_BATCH_BUDGET_MS
  const stepTimeoutMs = opts?.stepTimeoutMs ?? CRAWL_STEP_TIMEOUT_MS
  const tickStartedAt = Date.now()
  /** Per-step wall time, logged with every tick (24 Dec: 17–47 s unexplained). */
  const steps: Record<string, number> = {}
  const timed = async <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
    const t = Date.now()
    try {
      return await fn()
    } finally {
      steps[name] = (steps[name] ?? 0) + (Date.now() - t)
    }
  }
  // Batch writes (emits, crawled marks, progress) run on one ordered chain
  // while the next batch fetches: they overlap URL work instead of adding to
  // the tick (28 Dec, London: 3–4 s a crawl tick spent waiting on them).
  // Logged under bgSteps; only time spent waiting for the chain counts as
  // overhead (batch.writeWait).
  const bgSteps: Record<string, number> = {}
  const bgTimed = async <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
    const t = Date.now()
    try {
      return await fn()
    } finally {
      bgSteps[name] = (bgSteps[name] ?? 0) + (Date.now() - t)
    }
  }
  let writeChain: Promise<void> = Promise.resolve()
  /** Set when a queued write finds the run cancelled / finished elsewhere. */
  let writeStop: RunNoLongerActiveError | null = null
  const enqueueWrite = (fn: () => Promise<void>) => {
    writeChain = writeChain.then(fn)
  }
  const softBudgetMs = opts?.deadlineMs ?? CRAWL_TICK_TIME_BUDGET_MS
  /** Stop starting new URL work after this. */
  const deadline = tickStartedAt + softBudgetMs
  /** Never run work (renders, detectors, post-crawl) past this. */
  const hardDeadline =
    tickStartedAt + Math.max(softBudgetMs + 30_000, Math.min(CRAWL_TICK_HARD_DEADLINE_MS, softBudgetMs + 60_000))
  const nowMs = opts?.nowMs ?? Date.now()

  const initial = await timed('getRun', () => store.getRun(runId))
  if (!initial) throw new Error(`run not found: ${runId}`)
  let run: CrawlRunRecord = initial

  if (
    run.status === 'complete' ||
    run.status === 'failed' ||
    run.status === 'partial' ||
    run.status === 'cancelled'
  ) {
    const counts = await store.countJobsByStatus(runId)
    return {
      runId,
      status: run.status,
      processedThisTick: 0,
      remainingQueued: counts.queued,
      isPartial: run.isPartial || run.status === 'partial',
      coverageNotes: run.coverageNotes,
      done: true,
    }
  }

  // Abandoned: ticks stopped reaching this run.
  const updatedMs = Date.parse(run.updatedAt)
  if (
    Number.isFinite(updatedMs) &&
    nowMs - updatedMs >= CRAWL_ABANDONED_MS
  ) {
    await store.requeueOrphanedRunningJobs(runId)
    run = await store.updateRun(runId, {
      status: 'failed',
      progressPhase: 'failed',
      finishedAt: new Date(nowMs).toISOString(),
      errorDetail: `Abandoned — no tick for ${Math.round(CRAWL_ABANDONED_MS / 60000)}+ minutes`,
      partialReason: 'abandoned: ticks stopped reaching the run',
      isPartial: true,
    })
    return {
      runId,
      status: 'failed',
      processedThisTick: 0,
      remainingQueued: 0,
      isPartial: true,
      coverageNotes: run.coverageNotes,
      done: true,
    }
  }

  // Reclaim jobs left `running` by a previous killed/crashed tick — otherwise
  // done never becomes true and finished_at stays null. Safe because the
  // tick lease guarantees no other tick is working on this run.
  await timed('requeueOrphans', () => store.requeueOrphanedRunningJobs(runId))

  // Pessimistic: count this tick as no-progress up front. A tick killed by
  // the 300 s function limit never reaches its final write (run 0f13283c,
  // topic_21), so the count must already be on the row; the final write sets
  // the real value.
  let priorNoProgress = run.noProgressTicks ?? 0
  const started = await timed('startRun', () => store.updateActiveRun(runId, {
    noProgressTicks: priorNoProgress + 1,
    status: 'running',
    startedAt: run.startedAt ?? new Date().toISOString(),
    progressPhase: run.postCrawlPhase != null ? 'post_crawl' : run.pendingDiscovery ? 'discovering' : 'crawling',
    tickCount: (run.tickCount ?? 0) + 1,
  }))
  if (!started) {
    console.info('[crawl-tick] run no longer active — not ticking', { runId })
    const counts = await store.countJobsByStatus(runId)
    const now = await store.getRun(runId)
    return {
      runId,
      status: now?.status ?? 'failed',
      processedThisTick: 0,
      remainingQueued: counts.queued,
      isPartial: true,
      coverageNotes: now?.coverageNotes ?? [],
      done: true,
    }
  }
  run = started
  // A post-crawl phase whose last CRAWL_MAX_NO_PROGRESS_TICKS ticks made no
  // progress (or were killed) is skipped before it runs again.
  if (
    priorNoProgress >= CRAWL_MAX_NO_PROGRESS_TICKS &&
    run.postCrawlPhase != null &&
    run.postCrawlPhase !== 'done' &&
    run.postCrawlPhase !== 'rollup' &&
    run.postCrawlPhase !== 'resolve_sources'
  ) {
    const stuck = run.postCrawlPhase
    const errors = [
      ...(run.postCrawlErrors ?? []),
      {
        phase: stuck,
        reason: `no result after ${priorNoProgress} ticks (a tick was stopped at the time limit or failed)`,
        at: new Date().toISOString(),
      },
    ]
    const skipped = await timed('breaker.skipAtStart', () =>
      store.updateActiveRun(runId, {
        postCrawlPhase: nextPostCrawlPhase(stuck),
        postCrawlCursor: null,
        postCrawlErrors: errors,
        postCrawlPhaseMs: 0,
        // The next phase starts with a clean count (this tick, pessimistically).
        noProgressTicks: 1,
      }),
    )
    console.error('[crawl-breaker] post-crawl phase failed — skipped', {
      runId,
      phase: stuck,
      next: nextPostCrawlPhase(stuck),
      trigger: 'killed_or_stalled_ticks',
      noProgressTicks: priorNoProgress,
    })
    priorNoProgress = 0
    if (skipped) run = skipped
  }
  // No-progress breaker: what this tick must move (URL queue, post-crawl
  // phase or cursor). Compared at the end of the tick.
  const progressBefore = {
    terminal: run.urlsCrawled + run.urlsFailed + run.urlsClientOnly,
    discovered: run.urlsDiscovered,
    phase: run.postCrawlPhase,
    cursor: JSON.stringify(run.postCrawlCursor ?? null),
    phaseMs: run.postCrawlPhaseMs ?? 0,
  }
  if (run.pendingDiscovery) {
    const { maxUrls, planLabel } = run.pendingDiscovery
    try {
      await timed('discover', () =>
        discoverRunUrls(store, run, {
          maxUrls,
          planPageLimit: { planLabel },
          storageCheck: opts?.storageCheck ?? ((pages) => assertCrawlFitsStorage(pages)),
        }),
      )
    } catch (err) {
      // A refused crawl is already closed with its reason. Anything else is
      // tried again next tick, until the heartbeat's 15-minute watchdog.
      const now = await store.getRun(runId)
      if (now?.status !== 'failed') throw err
      console.error('[crawl-tick] crawl refused before any page was stored', { runId, siteId: run.siteId, err })
      Sentry.captureException(err, { fingerprint: ['scheduled-crawl-start-failed'], extra: { runId, siteId: run.siteId } })
      return {
        runId,
        status: 'failed',
        processedThisTick: 0,
        remainingQueued: 0,
        isPartial: true,
        coverageNotes: now.coverageNotes,
        done: true,
      }
    }
    run = (await timed('discover.getRun', () => store.getRun(runId))) ?? run
  }
  let postCrawlBlockMs = 0
  let postCrawlChecksMs = 0
  let digestsN = 0
  let digestBytesN = 0
  let storedHtmlBytesN = 0

  let urlFetchMs = 0
  let detectorsMs = 0
  let postCrawlMs = 0
  let upsertMs = 0
  let resolveSourcesMs = 0
  let chunksClaimed = 0
  let processedThisTick = 0
  let progressMade = false

  const crawled: CrawledPage[] = []
  const notes: CoverageNote[] = [...run.coverageNotes]
  let pagesRenderedN = run.pagesRendered
  let pagesRenderFailedN = run.pagesRenderFailed
  let totalRenderTimeMsN = run.totalRenderTimeMs ?? 0
  let pagesSanitisedN = run.pagesSanitised ?? 0
  let rendersThisTick = 0
  let urlsDiscovered = run.urlsDiscovered
  let urlsFound = run.urlsFound
  let linkGraphAdded = run.discoverySeeds?.fromLinkGraph ?? 0
  let renderBudgetExhausted = false
  let invariantViolation: string | null = run.invariantViolation ?? null
  const seedsBase = run.discoverySeeds ?? {
    fromRobotsSitemaps: 0,
    fromSitemapFallback: 0,
    fromHomepage: 0,
    fromLinkGraph: 0,
  }

  const robotsRules = await timed('robots', () => robotsForRun(runId, run.origin))
  let priorFiveXXByUrl: Map<string, PriorFiveXXObservation> | null = null

  /**
   * Persist progress from DB truth (exact head counts), the current phase and
   * last_progress_at. Called after every batch, so a killed tick loses at
   * most one batch and the Audit page / watchdog always see fresh numbers.
   */
  const flushProgress = async (phase: CrawlProgressPhase) => {
    const counts = await store.countJobsByStatus(runId)
    const totalJobs =
      counts.queued + counts.running + counts.crawled + counts.failed + counts.client_only + counts.skipped
    urlsDiscovered = Math.max(urlsDiscovered, totalJobs)
    urlsFound = Math.max(urlsFound, urlsDiscovered)
    const inv = checkProgressInvariant({
      crawled: counts.crawled,
      failed: counts.failed,
      clientOnly: counts.client_only,
      discovered: urlsDiscovered,
    })
    if (inv) {
      invariantViolation = inv
      console.error('[crawl-invariant] crawled + failed > discovered', { runId, detail: inv })
    }
    const detectorFailed = await store.countDetectorFailed(runId)
    const flushed = await store.updateActiveRun(runId, {
      status: 'running',
      progressPhase: phase,
      urlsDetectorFailed: detectorFailed,
      urlsCrawled: counts.crawled,
      urlsFailed: counts.failed,
      urlsClientOnly: counts.client_only,
      urlsQueued: counts.queued + counts.running,
      pagesRendered: pagesRenderedN,
      pagesRenderFailed: pagesRenderFailedN,
      totalRenderTimeMs: totalRenderTimeMsN,
      pagesSanitised: pagesSanitisedN,
      urlsDiscovered,
      urlsFound,
      chunkSize: batchSize,
      discoverySeeds: { ...seedsBase, fromLinkGraph: linkGraphAdded },
      coverageNotes: dedupeNotes(notes),
      invariantViolation,
      lastProgressAt: new Date().toISOString(),
    })
    if (!flushed) throw new RunNoLongerActiveError(runId)
    run = flushed
    progressMade = true
    return counts
  }

  /** One URL: fetch (+ render when the shell needs it), store, expand links. */
  const processJob = async (job: CrawlUrlJob): Promise<CrawledPage | null> => {
    if (Date.now() > deadline) {
      await store.updateUrlJob(job.id, { status: 'queued' })
      notes.push({
        code: 'time_limit',
        detail: 'Tick time budget reached — URL re-queued for the next tick',
        url: job.url,
      })
      return null
    }
    processedThisTick++
    const recordFailure = async (
      patch: Partial<CrawlUrlJob>,
      note: CoverageNote,
      page: CrawledPage | null,
      fetchDurationMs: number,
    ) => {
      await store.updateUrlJob(job.id, { status: 'failed', ...patch })
      notes.push(note)
      if (page) await persistUrlObservation(store, run, job.url, page, fetchDurationMs)
    }

    try {
      const remaining = hardDeadline - Date.now()
      const allowRender =
        !renderBudgetExhausted &&
        rendersThisTick < CRAWL_RENDER_MAX_PER_TICK &&
        remaining > CRAWL_RENDER_WORST_CASE_MS
      const fetchStarted = Date.now()
      // The fetch clock starts when the host's politeness slot is held: a
      // robots Crawl-delay queue is not a slow page (fixture run 2be177e8
      // failed about.html and /blog/ with step_timeout while only waiting).
      const page = await withStepTimeoutFromStart('fetch', stepTimeoutMs, (start) =>
        crawlOneUrl(job.url, {
          robotsRules,
          skipRender: !allowRender,
          slotDeadlineAt: hardDeadline - stepTimeoutMs,
          onSlotAcquired: start,
        }),
        // Latest slot turn + full request budget = the tick's hard deadline.
        Math.max(stepTimeoutMs, hardDeadline - Date.now()),
      )
      const fetchDurationMs = Date.now() - fetchStarted
      urlFetchMs += fetchDurationMs

      // Render needed but this tick's render budget is spent → re-queue
      // (never judged on the shell, never counted as render_failed).
      if (page.renderEvidence?.renderNeeded && page.renderEvidence.renderError === 'skip_render') {
        renderBudgetExhausted = true
        processedThisTick--
        await store.updateUrlJob(job.id, {
          status: 'queued',
          html: null,
          renderMode: null,
          rawHtmlHash: null,
          renderedHtmlHash: null,
          errorDetail: null,
        })
        notes.push({
          code: 'render_deferred',
          detail: `Render deferred — tick render budget reached (${rendersThisTick} rendered this tick); URL re-queued`,
          url: job.url,
        })
        return null
      }

      if (page.errorDetail === 'robots_disallow' || page.errorDetail === 'blocked_unsafe_url') {
        await recordFailure(
          {
            httpStatus: page.status,
            finalUrl: page.finalUrl,
            streamComplete: false,
            errorDetail: page.errorDetail,
          },
          {
            code: page.errorDetail === 'robots_disallow' ? 'discovery_cap' : 'fetch_failure',
            detail:
              page.errorDetail === 'robots_disallow'
                ? 'Skipped — Disallow in robots.txt for SEORANKO crawler'
                : 'Skipped — URL refused by isSafePublicUrl',
            url: job.url,
          },
          page,
          fetchDurationMs,
        )
        return null
      }
      if (page.crawlerCausedBackoff) {
        await recordFailure(
          {
            httpStatus: page.status,
            finalUrl: page.finalUrl,
            streamComplete: page.streamComplete,
            crawlerCausedBackoff: true,
            errorDetail: page.errorDetail,
          },
          {
            code: 'crawler_backoff',
            detail:
              'SEORANKO crawl triggered 429/5xx — backed off; not raised as a site finding (topic 3 guard 5)',
            url: job.url,
          },
          page,
          fetchDurationMs,
        )
        return null
      }
      if (!page.streamComplete || page.errorDetail === 'stream_incomplete') {
        await recordFailure(
          {
            httpStatus: page.status,
            finalUrl: page.finalUrl,
            streamComplete: false,
            errorDetail: 'stream_incomplete',
          },
          {
            code: 'stream_incomplete',
            detail: 'Response stream incomplete — detectors refused (topic 67)',
            url: job.url,
          },
          page,
          fetchDurationMs,
        )
        return null
      }

      // Body storage: strip what Postgres cannot store, keep the original hash.
      const bodyForStore = sanitisePgText(
        page.clientOnly ? page.html || page.rawHtml || '' : page.html ?? '',
      )
      const rawSanitised = sanitisePgText(page.rawHtml || '')
      const sanitised = bodyForStore.sanitised || rawSanitised.sanitised
      if (sanitised) pagesSanitisedN++
      const rawBodySha256 =
        page.evidence?.attempts?.[page.evidence.attempts.length - 1]?.kind === 'http'
          ? ((page.evidence.attempts[page.evidence.attempts.length - 1] as { bodySha256?: string })
              .bodySha256 ?? null)
          : null
      const verdictSource = page.renderMode === 'rendered' ? 'rendered' : 'raw'
      const storeFields: Partial<CrawlUrlJob> = {
        httpStatus: page.status,
        finalUrl: page.finalUrl,
        streamComplete: true,
        rawHtmlHash: page.rawHtmlHash,
        renderedHtmlHash: page.renderedHtmlHash,
        renderMode: page.renderMode,
        rawBodySha256: rawBodySha256 ?? (page.rawHtml ? sha256OfOriginal(page.rawHtml) : null),
        bodySanitised: sanitised,
        bodySanitisedChars: bodyForStore.removedChars + rawSanitised.removedChars,
        verdictSource,
        xRobotsTag: page.headers?.get('x-robots-tag') ?? null,
      }
      // Detectors judge the sanitised text too, so stored evidence matches.
      if (sanitised) {
        page.html = bodyForStore.text
        page.rawHtml = rawSanitised.text
      }
      // What is stored is compacted (CSS/SVG contents dropped); detectors
      // above keep the full in-memory page.
      const storedHtml = compactStoredHtml(bodyForStore.text)
      // The site-wide checks read this instead of the HTML.
      const digest = buildPageDigest(storedHtml)
      storeFields.digest = digest
      storeFields.pageSummary = summarisePage({
        url: page.finalUrl,
        rawHtml: page.rawHtml || page.html,
        renderedHtml: page.renderMode === 'rendered' ? page.html : null,
        xRobotsTag: page.headers?.get('x-robots-tag') ?? null,
      })
      digestBytesN += Buffer.byteLength(JSON.stringify(digest))
      storedHtmlBytesN += Buffer.byteLength(storedHtml)
      digestsN++

      /** Store the job; a storage error is recorded as a failure, never dropped. */
      const storeTerminal = async (patch: Partial<CrawlUrlJob>): Promise<boolean> => {
        try {
          await store.updateUrlJob(job.id, patch)
          return true
        } catch (err) {
          const reason = `storage_failed: ${err instanceof Error ? err.message : String(err)}`
          await store.updateUrlJob(job.id, {
            status: 'failed',
            httpStatus: page.status,
            finalUrl: page.finalUrl,
            html: null,
            errorDetail: reason,
          })
          notes.push({ code: 'fetch_failure', detail: reason, url: job.url })
          return false
        }
      }

      if (page.clientOnly) {
        const ok = await storeTerminal({
          ...storeFields,
          status: 'client_only',
          clientOnly: true,
          html: storedHtml,
          errorDetail: page.errorDetail,
        })
        if (!ok) return null
        notes.push({
          code: 'client_only',
          detail:
            'Served HTML looks client_only and render did not produce a DOM — content detectors skipped',
          url: job.url,
        })
        await persistUrlObservation(store, run, job.url, page, fetchDurationMs)
        return null
      }

      if (page.status == null || page.status >= 400) {
        await recordFailure(
          {
            httpStatus: page.status,
            finalUrl: page.finalUrl,
            streamComplete: page.streamComplete,
            errorDetail: page.errorDetail ?? `http_${page.status}`,
          },
          { code: 'fetch_failure', detail: page.errorDetail ?? `HTTP ${page.status}`, url: job.url },
          page,
          fetchDurationMs,
        )
        return null
      }

      const renderFailedReason =
        page.renderMode === 'render_failed' && page.renderEvidence?.renderNeeded
          ? `render_failed:${page.renderEvidence.renderError || 'unknown'}`
          : null
      // Stays `running` (claimed) until this batch's detectors finish: a page
      // is `crawled` only with verdicts, else `failed` with detector_failed.
      const ok = await storeTerminal({
        ...storeFields,
        status: 'running',
        clientOnly: false,
        html: storedHtml,
        // render_failed is recorded with its reason; content detectors skip it.
        errorDetail: renderFailedReason,
      })
      if (!ok) return null

      if (page.renderMode === 'rendered') {
        pagesRenderedN++
        rendersThisTick++
        totalRenderTimeMsN += page.renderEvidence?.renderTookMs ?? 0
        notes.push({
          code: 'rendered',
          detail: `Headless render succeeded for ${page.finalUrl} in ${page.renderEvidence?.renderTookMs ?? 0}ms (reasons: ${(page.renderEvidence?.renderNeededReasons || []).join(',') || 'n/a'})`,
          url: page.finalUrl,
        })
      } else if (renderFailedReason) {
        pagesRenderFailedN++
        rendersThisTick++
        totalRenderTimeMsN += page.renderEvidence?.renderTookMs ?? 0
        notes.push({
          code: 'render_failed',
          detail: `render_needed but headless render failed (${page.renderEvidence?.renderError || 'unknown'}) — raw-HTML transport checks still ran; content-dependent checks produced no verdicts`,
          url: page.finalUrl,
        })
      }
      await persistUrlObservation(store, run, job.url, page, fetchDurationMs)

      // Link-graph frontier expansion (same-host crawlable <a href> only).
      const links = extractSameHostLinks(page.html, page.finalUrl, run.origin).filter(
        (u) => isSafePublicUrl(u) && !isDisallowedByRobots(u, robotsRules),
      )
      if (links.length > 0) {
        const cap = run.urlCap ?? CRAWL_MAX_DISCOVERED
        const room = Math.max(0, cap - urlsDiscovered)
        const toAdd = links.slice(0, room)
        if (links.length > room) {
          notes.push({
            code: 'discovery_cap',
            detail: `Link expansion stopped at the ${cap}-URL cap — more same-host links exist`,
          })
        }
        if (toAdd.length > 0) {
          const added = await store.enqueueUrlsReturningNew(runId, toAdd)
          if (added > 0) {
            urlsDiscovered += added
            urlsFound = Math.max(urlsFound, urlsDiscovered)
            linkGraphAdded += added
            notes.push({
              code: 'link_graph_expand',
              detail: `Enqueued ${added} same-host URL(s) from crawlable links on ${page.finalUrl}`,
              url: page.finalUrl,
            })
          }
        }
      }
      return page
    } catch (err) {
      if (isHostSlotDeadlineError(err)) {
        // Its politeness turn falls after this tick: back on the queue, not
        // failed, and not an attempt.
        processedThisTick--
        await store.updateUrlJob(job.id, {
          status: 'queued',
          html: null,
          errorDetail: null,
          attemptCount: Math.max(0, (job.attemptCount ?? 1) - 1),
        })
        return null
      }
      const detail = isStepTimeoutError(err)
        ? err.message
        : err instanceof Error
          ? err.message
          : String(err)
      if (isStepTimeoutError(err) && (job.attemptCount ?? 1) < CRAWL_MAX_JOB_ATTEMPTS) {
        // A slow request gets one more try before the page counts as failed.
        processedThisTick--
        await store.updateUrlJob(job.id, { status: 'queued', html: null, errorDetail: null })
        notes.push({ code: 'render_deferred', detail: `Fetch timed out — retrying (${detail})`, url: job.url })
        return null
      }
      await store.updateUrlJob(job.id, { status: 'failed', html: null, errorDetail: detail })
      notes.push({ code: 'fetch_failure', detail, url: job.url })
      await store.appendUrlObservation({
        runId,
        siteId: run.siteId,
        detectOrigin: run.detectOrigin,
        userId: run.userId,
        url: job.url,
        finalUrl: null,
        httpStatus: null,
        redirectHops: [],
        retryAfter: null,
        durationMs: null,
      })
      return null
    }
  }

  /**
   * Per-page detectors for one batch, inside CRAWL_DETECTOR_BATCH_BUDGET_MS.
   * Success → emits persisted, jobs flipped running → crawled. Overrun or
   * error → in-flight probes aborted, every page of the batch recorded
   * `failed` with `detector_failed: <reason>` (counted as failed, never as
   * checked clean, never re-queued). Returns detector ms per page.
   */
  const detectBatch = async (
    pages: CrawledPage[],
    jobIdByUrl: Map<string, string>,
    jobsById: Map<string, CrawlUrlJob>,
  ): Promise<number | null> => {
    if (pages.length === 0) return null
    const ids = pages.map((p) => jobIdByUrl.get(p.requestedUrl)).filter((x): x is string => !!x)
    const controller = new AbortController()
    const budget = Math.max(
      Math.min(5_000, detectorBudgetMs),
      Math.min(detectorBudgetMs, hardDeadline - Date.now() - 15_000),
    )
    const stats: DetectorStats = new Map()
    const detectorsStarted = Date.now()
    const timer = setTimeout(() => controller.abort(), budget)
    try {
      priorFiveXXByUrl ??= await buildPriorFiveXXByUrl(store, run)
      // Grace after abort: aborted probes return at once, so detectors finish
      // their in-memory work; the hard cap only guards a hung detector.
      const emits = await withStepTimeout('detectors', budget + Math.min(10_000, budget), () =>
        runDetectorsOnPages(run.origin, pages, priorFiveXXByUrl ?? undefined, {
          stats,
          signal: controller.signal,
          robotsRules,
        }),
      )
      if (controller.signal.aborted) {
        throw new Error(`detector budget ${budget}ms spent before all probes finished`)
      }
      const host = (() => {
        try {
          return new URL(run.origin).hostname
        } catch {
          return 'localhost'
        }
      })()
      const mismatchEmits = pages.flatMap((p) => {
        if (!p.renderEvidence || p.renderMode !== 'rendered') return []
        const m = buildRawRenderMismatch({ pageUrl: p.finalUrl, evidence: p.renderEvidence, originHost: host })
        if (!m) return []
        return [
          {
            topicId: '67',
            kind: 'crawl/raw-render-mismatch',
            // Kept as evidence; topic 75 is what the owner sees.
            bucket: 'internal' as const,
            verdict: m.verdict,
            severity: 'informational',
            pageUrl: p.finalUrl,
            declarationSite: p.finalUrl,
            detail: m.detail,
            autoFixable: false,
            proposedDiff: null,
            evidenceValues: m.evidence,
          },
        ]
      })
      // An empty-looking page that did render is judged by topic 75, on both versions.
      const rendered = new Set(pages.flatMap((p) => (p.renderMode === 'rendered' ? [p.finalUrl, p.requestedUrl] : [])))
      const kept = emits.map((e) =>
        e.topicId === '32' && e.pageUrl && rendered.has(e.pageUrl) ? { ...e, bucket: 'internal' as const } : e,
      )
      const batchEmits = compactInternalEmits([...kept, ...mismatchEmits])
      const batchJobs = [...jobsById.values()]
      // Order kept: emits, then render evidence, then crawled marks — a page
      // is "crawled" only once its emits are stored (a killed tick re-queues
      // it). A storage error records the pages as failed, as before.
      enqueueWrite(async () => {
        try {
          await bgTimed('batch.appendEmits', () => store.appendRunEmits(runId, batchEmits))
          try {
            const { persistPageRenderEvidenceBatch } = await import('@/lib/crawl-render/persist-evidence')
            await persistPageRenderEvidenceBatch({ runId, userId: run.userId, pages, jobs: batchJobs })
          } catch {
            /* memory store / missing table */
          }
          await bgTimed('batch.markCrawled', () => store.markJobsCrawled(ids))
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err)
          console.warn('[orchestrator] storing a batch failed — pages recorded failed', { runId, detail })
          for (const id of ids) {
            await store.updateUrlJob(id, {
              status: 'failed',
              errorDetail: `detector_failed: storage: ${detail}`.slice(0, 500),
            })
          }
          for (const p of pages) {
            notes.push({ code: 'detector_failed', detail: `Not fully checked: results could not be stored (${detail})`, url: p.finalUrl })
          }
        }
      })
      const ms = Date.now() - detectorsStarted
      detectorsMs += ms
      console.info('[detector-stats]', {
        runId,
        pages: pages.length,
        ms,
        budget,
        table: detectorStatsTable(stats),
      })
      return ms / pages.length
    } catch (err) {
      controller.abort()
      const detail = isStepTimeoutError(err)
        ? err.message
        : err instanceof Error
          ? err.message
          : String(err)
      const ms = Date.now() - detectorsStarted
      detectorsMs += ms
      console.warn('[orchestrator] per-page detectors failed — pages recorded detector_failed', {
        runId,
        detail,
        pages: pages.length,
        table: detectorStatsTable(stats),
      })
      for (const id of ids) {
        await store.updateUrlJob(id, {
          status: 'failed',
          errorDetail: `detector_failed: ${detail}`.slice(0, 500),
        })
      }
      // Not a fetch failure: the page was fetched, its checks did not finish.
      const timedOut = /budget|step_timeout|timed out/i.test(detail)
      for (const p of pages) {
        notes.push({
          code: 'detector_failed',
          detail: timedOut
            ? 'Not fully checked: checks timed out'
            : `Not fully checked: checks failed (${detail})`,
          url: p.finalUrl,
        })
      }
      return ms / pages.length
    } finally {
      clearTimeout(timer)
    }
  }

  try {
    // Batches of URL work until the time budget is spent. Within a batch,
    // CRAWL_FETCH_CONCURRENCY fetches run at once; the per-host politeness
    // slot (rate-limit.ts) still spaces every request start.
    // Batch size adapts so this batch's detectors fit the detector budget:
    // start small, then size from the measured detector ms per page.
    let nextBatch = Math.min(CRAWL_TICK_FIRST_BATCH_SIZE, batchSize)
    // Room for a batch's fetches and its detector budget before the ceiling
    // (proportional for short test budgets).
    const minRoomMs = Math.min(
      detectorBudgetMs + 30_000,
      (hardDeadline - tickStartedAt) / 2,
    )
    let claimCameBackEmpty = false
    while (
      Date.now() < deadline &&
      !renderBudgetExhausted &&
      hardDeadline - Date.now() > minRoomMs
    ) {
      // Writes now trail the next batch, so cancellation is read here, not
      // from the progress write: a cancelled run never claims another chunk.
      if (writeStop) throw writeStop
      if (chunksClaimed > 0) {
        const live = await timed('batch.statusCheck', () => store.getRun(runId))
        if (live && live.status !== 'running' && live.status !== 'queued') {
          throw new RunNoLongerActiveError(runId)
        }
      }
      const jobs = await timed('batch.claim', () => store.claimUrlChunk(runId, nextBatch))
      if (jobs.length === 0) {
        claimCameBackEmpty = true
        break
      }
      chunksClaimed++
      const jobsById = new Map(jobs.map((j) => [j.id, j]))
      const jobIdByUrl = new Map(jobs.map((j) => [j.url, j.id]))
      const pages = await mapWithConcurrency(jobs, concurrency, processJob)
      const batchPages = pages.filter((p): p is CrawledPage => p != null)
      crawled.push(...batchPages)
      const msPerPage = await detectBatch(batchPages, jobIdByUrl, jobsById)
      enqueueWrite(async () => {
        try {
          await bgTimed('batch.flushProgress', () => flushProgress('crawling'))
        } catch (err) {
          if (err instanceof RunNoLongerActiveError) {
            writeStop = err
            return
          }
          // Progress counters are re-written at the end of the tick.
          console.warn('[orchestrator] progress flush failed', {
            runId,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      })
      if (msPerPage != null && msPerPage > 0) {
        nextBatch = Math.max(
          1,
          Math.min(batchSize, Math.floor((detectorBudgetMs * 0.6) / msPerPage)),
        )
      } else {
        nextBatch = batchSize
      }
    }
    if (chunksClaimed === 0 && Date.now() >= deadline) {
      notes.push({ code: 'time_limit', detail: 'Tick time budget reached before claiming URL work' })
    }

    // Every batch write lands before anything reads job state.
    await timed('batch.writeWait', () => writeChain)
    if (writeStop) throw writeStop
    let counts = await timed('counts', () => store.countJobsByStatus(runId))
    if (chunksClaimed === 0 && claimCameBackEmpty && counts.queued > 0) {
      // Queued rows that cannot be claimed — fail loudly instead of stalling.
      run = await store.updateRun(runId, {
        status: 'failed',
        progressPhase: 'failed',
        finishedAt: new Date().toISOString(),
        errorDetail: `Crawl stuck: ${counts.queued} URL(s) queued but tick claimed 0 — failing instead of stalling`,
        partialReason: 'error: queued URLs could not be claimed',
        isPartial: true,
      })
      return {
        runId,
        status: 'failed',
        processedThisTick: 0,
        remainingQueued: counts.queued,
        isPartial: true,
        coverageNotes: run.coverageNotes,
        done: true,
      }
    }
    const frontierDrained = counts.queued === 0 && counts.running === 0
    const urlWorkThisTick = processedThisTick > 0 || crawled.length > 0

    // Every page checked → publish its findings now, before any site-wide
    // check: a failing post-crawl check can never hide them.
    if (frontierDrained && !run.pageFindingsPublishedAt) {
      const publishStarted = Date.now()
      try {
        await publishPageFindings(store, run)
        run = (await timed('publish.getRun', () => store.getRun(runId))) ?? run
        progressMade = true
      } catch (err) {
        console.error('[crawl-publish] page findings publish failed — retried next tick', {
          runId,
          error: err instanceof Error ? err.message : String(err),
        })
      }
      upsertMs += Date.now() - publishStarted
    }

    // Resumable post-crawl after frontier drain. Never mark complete while
    // phases remain — rollup/upsert then resolve_sources are the last phases.
    let postCrawlComplete = isPostCrawlComplete(run.postCrawlPhase)
    let postCrawlFailed = false
    let didRollup = false
    let needsSourceResolve = run.postCrawlPhase === 'resolve_sources'
    if (frontierDrained && !postCrawlComplete && Date.now() < hardDeadline - 10_000) {
      const blockStarted = Date.now()
      try {
        const fresh = await timed('pc.markPhase', () => store.updateRun(runId, { progressPhase: 'post_crawl' }))
        // Load only what the current phase needs (24 Dec: every tick read all
        // 54 MB of page HTML in 100-row statements and hit the 8 s timeout
        // before any check ran).
        const currentPhase = fresh.postCrawlPhase ?? 'persist_inspection'
        // Page HTML is loaded at most once per tick, only when the loop
        // reaches a phase that reads it (and cached for the rest of the tick).
        const jobIdByPage = new Map<string, string>()
        const loadBodies = async (urls: string[]) => {
          const ids = urls.map((u) => jobIdByPage.get(u)).filter((x): x is string => !!x)
          const bodies = await timed('pc.sampleBodies', () => store.listJobBodies(runId, ids))
          return new Map(urls.flatMap((u) => {
            const html = bodies.get(jobIdByPage.get(u) ?? '')
            return html ? [[u, html] as const] : []
          }))
        }
        const loadPages = async () => {
          const summaries = await timed('pc.jobSummaries', () => store.listJobSummariesForRun(runId))
          const usable = summaries.filter((j) => j.status === 'crawled' || j.status === 'client_only')
          const ids = usable.filter((j) => !j.clientOnly).map((j) => j.id)
          const digests = await timed('pc.pageDigests', () => store.listJobDigests(runId, ids))
          // Pages crawled before digests existed (a crawl running during the release).
          const without = ids.filter((id) => !digests.has(id))
          const bodies = without.length
            ? await timed('pc.pageBodies', () => store.listJobBodies(runId, without))
            : new Map<string, string | null>()
          for (const j of usable) jobIdByPage.set(j.finalUrl || j.url, j.id)
          const byUrl = new Map(usable.map((j) => [j.finalUrl || j.url, j]))
          const pages = wholeSitePagesFromJobs(
            usable.map((j) => ({ ...j, html: bodies.get(j.id) ?? null, digest: digests.get(j.id) ?? null }) as CrawlUrlJob),
          ).map((p) => {
            const j = byUrl.get(p.url)
            const headers = new Headers({ 'content-type': 'text/html; charset=utf-8' })
            if (j?.xRobotsTag) headers.set('x-robots-tag', j.xRobotsTag)
            return { ...p, headers }
          })
          return { pages, jobs: summaries }
        }
        const largeJson = postCrawlPhaseNeedsLargeJson(currentPhase)
          ? await timed('pc.largeJson', () => store.getRunLargeJson(runId))
          : { sitemapInspection: null, linkGraph: null }
        const postCrawlStarted = Date.now()
        const adv = await applyPostCrawlTick({
          store,
          run: fresh,
          pages: [],
          pagesLoaded: false,
          loadPages,
          loadBodies,
          jsContent: jsContentDeps(store, run),
          largeJson,
          jobs: [],
          robotsRules,
          sharedTickWithUrlWork: urlWorkThisTick,
          deadlineAt: Math.min(hardDeadline - 10_000, Math.max(deadline, Date.now() + 5_000)),
        })
        postCrawlMs += Date.now() - postCrawlStarted
        postCrawlChecksMs += Math.max(0, Date.now() - postCrawlStarted - adv.persistMs)
        steps['pc.checkpointWrites'] = (steps['pc.checkpointWrites'] ?? 0) + adv.persistMs
        notes.push(...adv.notes)
        didRollup = adv.didRollup || adv.phase === 'rollup'
        needsSourceResolve = adv.phase === 'resolve_sources' || needsSourceResolve
        postCrawlComplete = adv.complete
        if (adv.notes.some((n) => n.code === 'fetch_failure')) {
          postCrawlFailed = true
        }
        run = (await timed('pc.getRun', () => store.getRun(runId))) ?? fresh
        progressMade = true
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        notes.push({ code: 'fetch_failure', detail: `post-crawl failed: ${detail}` })
        postCrawlFailed = true
        // Leave phase as-is so the next tick can retry; do not terminalise.
        postCrawlComplete = false
      }
      postCrawlBlockMs += Date.now() - blockStarted
    }

    // Progressive upsert while URLs are still draining. Final rollup after
    // detectors finish (before resolve_sources).
    const atRollup = didRollup || run.postCrawlPhase === 'rollup'
    const rollupHasTime = hardDeadline - Date.now() >= CRAWL_ROLLUP_RESERVE_MS
    if (atRollup && !rollupHasTime) {
      notes.push({
        code: 'time_limit',
        detail: 'Final rollup deferred to the next tick (needs a full time budget)',
      })
      progressMade = true
    }
    const shouldUpsert =
      (!frontierDrained && urlWorkThisTick && urlsDiscovered <= CRAWL_PROGRESSIVE_UPSERT_MAX_URLS) ||
      (atRollup && rollupHasTime) ||
      (!atRollup && (postCrawlComplete || postCrawlFailed) && urlsDiscovered <= CRAWL_PROGRESSIVE_UPSERT_MAX_URLS)
    if (shouldUpsert) {
      const upsertStarted = Date.now()
      const allEmits = await timed('upsert.listEmits', () => store.listRunEmits(runId))
      const { findings, internalEvidence, coverageNotes: notMeasured } = rollupAndClassify(allEmits, { runId })
      await store.clearRunEvidence(runId)
      await store.upsertFindings({
        siteId: run.siteId,
        detectOrigin: run.detectOrigin,
        userId: run.userId,
        runId,
        // The status goes into the finding itself: it must outlive the crawl's working data.
        findings: await timed('upsert.pageStatus', () => attachPageStatus(store, runId, findings)),
        internalEvidence,
      })
      await store.updateRun(runId, {
        coverageNotes: mergeToolLimitationNotes(run.coverageNotes ?? [], notMeasured),
      })
      run = (await store.getRun(runId)) ?? run
      upsertMs += Date.now() - upsertStarted
      if (atRollup) {
        await store.updateRun(runId, { postCrawlPhase: 'resolve_sources', progressPhase: 'finishing' })
        run = (await store.getRun(runId)) ?? run
        needsSourceResolve = true
      }
    }

    // GitHub-connected sites: resolveSourceFile for each finding (budgeted).
    if (frontierDrained && needsSourceResolve && !postCrawlFailed) {
      try {
        const { resolveSourcesAfterCrawl } = await import('../fix-run/resolve-sources-hook')
        const { RESOLVE_SOURCES_BUDGET_MS } = await import('../fix-run/resolve-finding-sources')
        const resolveStarted = Date.now()
        const resolveDeadline = Math.min(hardDeadline - 10_000, Date.now() + RESOLVE_SOURCES_BUDGET_MS)
        const resolveResult = await resolveSourcesAfterCrawl({
          siteId: run.siteId,
          userId: run.userId,
          runId,
          deadlineAt: resolveDeadline,
          startAfterFindingId: run.postCrawlCursor?.resolveAfterFindingId ?? null,
        })
        resolveSourcesMs += Date.now() - resolveStarted
        if (resolveResult.complete) {
          await store.updateRun(runId, { postCrawlPhase: 'done', postCrawlCursor: null })
          run = (await store.getRun(runId)) ?? run
          postCrawlComplete = true
        } else {
          await store.updateRun(runId, {
            postCrawlPhase: 'resolve_sources',
            postCrawlCursor: {
              ...(run.postCrawlCursor ?? {}),
              resolveAfterFindingId:
                resolveResult.lastProcessedFindingId ?? run.postCrawlCursor?.resolveAfterFindingId,
            },
          })
          run = (await store.getRun(runId)) ?? run
          postCrawlComplete = false
          console.info('[resolve-source] tick budget — will resume', {
            runId,
            resolveSourcesMs,
            timings: resolveResult.timings,
          })
        }
        progressMade = true
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        console.info('[resolve-source] post-crawl failed', { siteId: run.siteId, runId, detail })
        notes.push({ code: 'fetch_failure', detail: `resolve_sources failed: ${detail}` })
        // Still mark done so the crawl can terminalise; findings stay unresolved.
        await store.updateRun(runId, { postCrawlPhase: 'done' })
        run = (await store.getRun(runId)) ?? run
        postCrawlComplete = true
      }
    }

    let done = frontierDrained && postCrawlComplete

    // Phase 4 complete vs partial: complete = every discovered URL was
    // attempted (some may have failed — they are listed with reasons).
    // partial = the crawl stopped before attempting everything (cap, time,
    // error); the reason is recorded.
    counts = await store.countJobsByStatus(runId)
    const totalJobs =
      counts.queued + counts.running + counts.crawled + counts.failed + counts.client_only + counts.skipped
    urlsDiscovered = Math.max(urlsDiscovered, totalJobs)
    urlsFound = Math.max(urlsFound, urlsDiscovered)
    // Pages whose detectors did not finish are failed, not "checked clean";
    // the verdict says how many.
    const detectorFailedPages = done
      ? (await store.listJobSummariesForRun(runId)).filter(
          (j) => j.status === 'failed' && (j.errorDetail ?? '').startsWith('detector_failed'),
        ).length
      : 0
    const linkTargetsNotChecked = run.postCrawlCursor?.linkTargetsNotChecked ?? 0
    if (done && linkTargetsNotChecked > 0) {
      notes.push({
        code: 'discovery_cap',
        detail: `${linkTargetsNotChecked} internal link target(s) not checked (robots.txt disallows them or the per-crawl probe cap was reached)`,
      })
    }
    // ── No-progress breaker + phase budget ────────────────────────────────
    const latest = (await timed('breaker.getRun', () => store.getRun(runId))) ?? run
    const progressedNow =
      done ||
      counts.crawled + counts.failed + counts.client_only !== progressBefore.terminal ||
      totalJobs !== progressBefore.discovered ||
      urlWorkThisTick ||
      latest.postCrawlPhase !== progressBefore.phase ||
      JSON.stringify(latest.postCrawlCursor ?? null) !== progressBefore.cursor
    let noProgressTicks = progressedNow ? 0 : priorNoProgress + 1
    // Tick time on the current phase, summed across ticks (persisted), reset
    // when the phase changes.
    let postCrawlPhaseMs =
      latest.postCrawlPhase === progressBefore.phase ? progressBefore.phaseMs + postCrawlBlockMs : 0
    const budgetPhase = latest.postCrawlPhase
    const overBudget =
      frontierDrained &&
      budgetPhase != null &&
      budgetPhase !== 'done' &&
      budgetPhase !== 'rollup' &&
      budgetPhase !== 'resolve_sources' &&
      postCrawlPhaseMs > postCrawlPhaseBudgetMs(budgetPhase)
    const postCrawlErrors = [...(latest.postCrawlErrors ?? [])]
    let breakerStop: string | null = null
    if (noProgressTicks >= CRAWL_MAX_NO_PROGRESS_TICKS || overBudget) {
      // Null after every page was checked = the first site-wide phase.
      const stuck = latest.postCrawlPhase ?? (frontierDrained ? 'persist_inspection' : null)
      const lastFailure = [...notes]
        .reverse()
        .find((n) => /post-crawl failed|resolve_sources failed/.test(n.detail))?.detail
      const lastErr = overBudget
        ? `over its ${Math.round(postCrawlPhaseBudgetMs(stuck!) / 1000)} s budget (${Math.round(postCrawlPhaseMs / 1000)} s across ticks)${lastFailure ? `; last error: ${lastFailure}` : ''}`
        : (lastFailure ?? `no progress for ${noProgressTicks} ticks`)
      const at = new Date().toISOString()
      if (frontierDrained && stuck && stuck !== 'done' && stuck !== 'rollup' && stuck !== 'resolve_sources') {
        // Mark that check failed and move on — never loop on it.
        postCrawlErrors.push({ phase: stuck, reason: lastErr, at })
        await timed('breaker.skip', () =>
          store.updateActiveRun(runId, {
            postCrawlPhase: nextPostCrawlPhase(stuck),
            postCrawlCursor: null,
            postCrawlErrors,
            postCrawlPhaseMs: 0,
          }),
        )
        console.error('[crawl-breaker] post-crawl phase failed — skipped', {
          runId,
          phase: stuck,
          next: nextPostCrawlPhase(stuck),
          trigger: overBudget ? 'phase_budget' : 'no_progress_ticks',
          noProgressTicks,
          phaseMs: postCrawlPhaseMs,
          reason: lastErr,
        })
        noProgressTicks = 0
        postCrawlPhaseMs = 0
      } else {
        breakerStop = frontierDrained
          ? `${stuck ?? 'post-crawl'} did not finish: ${lastErr}`
          : `no progress for ${noProgressTicks} ticks with URLs left`
        postCrawlErrors.push({ phase: stuck ?? 'crawl', reason: lastErr, at })
        console.error('[crawl-breaker] run stopped after no-progress ticks', { runId, reason: breakerStop })
        done = true
      }
    }
    const nextTickNotBefore =
      noProgressTicks > 0
        ? new Date(
            Date.now() +
              Math.min(
                CRAWL_NO_PROGRESS_BACKOFF_BASE_MS * 2 ** (noProgressTicks - 1),
                CRAWL_NO_PROGRESS_BACKOFF_MAX_MS,
              ),
          ).toISOString()
        : null

    let partialReason = partialReasonFor({
      run,
      notes,
      urlsFound,
      urlsDiscovered,
      postCrawlFailed,
      detectorFailedPages,
    })
    if (done && postCrawlErrors.length > 0) {
      // "Complete with errors": every page checked (findings published), these
      // site-wide checks did not finish — named in plain words. Partial
      // status, so site-level findings are not resolved from checks that
      // never ran. "Stopped" only when pages were not all reached.
      const other = partialReason && !partialReason.startsWith('error:') ? partialReason : null
      partialReason =
        breakerStop && !frontierDrained
          ? `Stopped: ${breakerStop}`
          : completeWithErrorsReason(postCrawlErrors, other)
    }
    let status: CrawlRunRecordStatus = 'running'
    if (done) status = partialReason ? 'partial' : 'complete'
    const inv = checkProgressInvariant({
      crawled: counts.crawled,
      failed: counts.failed,
      clientOnly: counts.client_only,
      discovered: urlsDiscovered,
    })
    if (inv) {
      invariantViolation = inv
      console.error('[crawl-invariant] crawled + failed > discovered', { runId, detail: inv })
    }

    const phase: CrawlProgressPhase = done
      ? status === 'complete'
        ? 'complete'
        : 'partial'
      : frontierDrained
        ? run.postCrawlPhase === 'resolve_sources'
          ? 'finishing'
          : 'post_crawl'
        : 'crawling'
    const advanced = urlWorkThisTick || done || progressMade

    const detectorFailedCount = await timed('countDetectorFailed', () => store.countDetectorFailed(runId))
    const finalRun = await timed('finalWrite', () => store.updateActiveRun(runId, {
      status,
      progressPhase: phase,
      noProgressTicks,
      postCrawlPhaseMs,
      nextTickNotBefore: done ? null : nextTickNotBefore,
      postCrawlErrors,
      urlsDetectorFailed: detectorFailedCount,
      urlsCrawled: counts.crawled,
      urlsFailed: counts.failed,
      urlsClientOnly: counts.client_only,
      urlsQueued: counts.queued + counts.running,
      pagesRendered: pagesRenderedN,
      pagesRenderFailed: pagesRenderFailedN,
      totalRenderTimeMs: totalRenderTimeMsN,
      pagesSanitised: pagesSanitisedN,
      urlsDiscovered,
      urlsFound,
      chunkSize: batchSize,
      discoverySeeds: { ...seedsBase, fromLinkGraph: linkGraphAdded },
      coverageNotes: dedupeNotes(notes),
      isPartial: done ? partialReason != null : run.isPartial,
      partialReason: done ? partialReason : (run.partialReason ?? null),
      invariantViolation,
      finishedAt: done ? new Date().toISOString() : null,
      errorDetail: null,
      ...(advanced ? { lastProgressAt: new Date().toISOString() } : {}),
    }))
    if (!finalRun) throw new RunNoLongerActiveError(runId)

    // Finished: keep the platform fingerprint, then clear page HTML (working
    // data only — Supabase free plan, 500 MB).
    if (done) {
      await timed('finish.storage', () => finishRunStorage(store, runId))
    }

    // Phase 4 resolution rule (resolution.ts): resolved only when this run
    // re-fetched the finding's evidence source; otherwise not_rechecked.
    if (status === 'complete' || status === 'partial') {
      const jobs = await store.listJobSummariesForRun(runId)
      const r = await store.resolveAbsentFindings({
        siteId: run.siteId,
        detectOrigin: run.detectOrigin,
        userId: run.userId,
        runId,
        crawlStatus: status,
        jobs,
        sitemapInspection: (await store.getRunLargeJson(runId)).sitemapInspection,
      })
      console.info('[crawl-resolve]', { runId, ...r })
    }

    const totalMs = Date.now() - tickStartedAt
    // Time outside check work = the sequential non-check steps, each timed
    // (fetch/detector times are summed across concurrent pages, so a
    // subtraction from wall time is meaningless during the crawl).
    // Finding the site's pages is crawl work, not overhead.
    const overheadMs = Object.entries(steps).reduce((a, [k, ms]) => (k === 'discover' ? a : a + ms), 0)
    const timings: TickPhaseTimings = {
      urlFetchMs,
      detectorsMs,
      postCrawlMs,
      postCrawlChecksMs,
      upsertMs,
      resolveSourcesMs,
      chunksClaimed,
      totalMs,
      overheadMs,
      steps,
      bgSteps,
    }
    console.info('[crawl-tick]', {
      runId,
      processedThisTick,
      remainingQueued: counts.queued,
      rendersThisTick,
      status,
      done,
      ...timings,
      ...(digestsN > 0 && {
        summaryBytesPerPage: Math.round(digestBytesN / digestsN),
        htmlBytesPerPage: Math.round(storedHtmlBytesN / digestsN),
      }),
    })

    return {
      runId,
      status,
      processedThisTick,
      remainingQueued: counts.queued,
      isPartial: done ? partialReason != null : run.isPartial,
      coverageNotes: dedupeNotes(notes),
      done,
      timings,
      noProgress: !progressedNow,
      tickCount: run.tickCount ?? 0,
    }
  } catch (err) {
    // Let queued batch writes land first (they never reject).
    await writeChain
    // Reclaim any claimed jobs still `running` so the next tick can progress.
    await store.requeueOrphanedRunningJobs(runId)
    if (err instanceof RunNoLongerActiveError) {
      // Finished or stopped by someone else (cancel, watchdog, abandon):
      // never write `running` back, never chain.
      const now = await store.getRun(runId)
      console.info('[crawl-tick] run no longer active — tick exits after its chunk', {
        runId,
        status: now?.status,
      })
      if (now?.status === 'cancelled') {
        // Keep what this chunk checked (no resolution for a cancelled run),
        // and refresh counters + label now that the chunk is done.
        const { keepCancelledRunResults, cancelledLabel } = await import('./cancel-crawl')
        const c = await store.countJobsByStatus(runId)
        const total = c.queued + c.running + c.crawled + c.failed + c.client_only + c.skipped
        const attempted = c.crawled + c.failed + c.client_only
        await store.updateRun(runId, {
          urlsCrawled: c.crawled,
          urlsFailed: c.failed,
          urlsClientOnly: c.client_only,
          urlsQueued: c.queued + c.running,
          urlsDiscovered: Math.max(now.urlsDiscovered, total),
          urlsDetectorFailed: await store.countDetectorFailed(runId),
          partialReason: cancelledLabel(attempted, Math.max(now.urlsDiscovered, total)),
        })
        await keepCancelledRunResults(store, runId).catch((e) =>
          console.warn('[crawl-cancel] keep results failed', { runId, error: String(e) }),
        )
      }
      return {
        runId,
        status: now?.status ?? 'failed',
        processedThisTick,
        remainingQueued: 0,
        isPartial: true,
        coverageNotes: now?.coverageNotes ?? [],
        done: true,
      }
    }
    throw err
  }
}

/**
 * Invariant: crawled + failed (+ client_only) ≤ discovered. Returns a
 * description when violated (logged and flagged on the run), else null.
 */
export function checkProgressInvariant(c: {
  crawled: number
  failed: number
  clientOnly: number
  discovered: number
}): string | null {
  const attempted = c.crawled + c.failed + c.clientOnly
  if (attempted <= c.discovered) return null
  return `crawled ${c.crawled} + failed ${c.failed} + client_only ${c.clientOnly} = ${attempted} > discovered ${c.discovered}`
}

/**
 * Why a finished crawl did not attempt every URL it found, or null when it
 * did (→ complete). Failed URLs alone never make a crawl partial.
 */
export function partialReasonFor(input: {
  run: Pick<CrawlRunRecord, 'coverageNotes' | 'urlCap' | 'isPartial' | 'partialReason'>
  notes: CoverageNote[]
  urlsFound: number
  urlsDiscovered: number
  postCrawlFailed: boolean
  /** Pages recorded detector_failed (fetched, but not fully checked). */
  detectorFailedPages?: number
}): string | null {
  const plan = input.notes.find((n) => n.code === 'plan_page_limit')
  if (plan) return `plan page limit: ${plan.detail}`
  if (input.urlsFound > input.urlsDiscovered) {
    return `cap: found ${input.urlsFound} URLs, attempted ${input.urlsDiscovered}${input.run.urlCap != null ? ` (cap ${input.run.urlCap})` : ''}`
  }
  const cap = input.notes.find(
    (n) => n.code === 'discovery_cap' && /cap/i.test(n.detail) && !/robots/i.test(n.detail),
  )
  if (cap) return `cap: ${cap.detail}`
  if ((input.detectorFailedPages ?? 0) > 0) {
    return `Not fully checked: ${input.detectorFailedPages} page(s) — checks timed out or failed`
  }
  if (input.postCrawlFailed) {
    const pc = [...input.notes].reverse().find((n) => /post-crawl|resolve_sources/i.test(n.detail))
    return `error: ${pc?.detail ?? 'a post-crawl phase failed'}`
  }
  return null
}

/** Run `fn` over `items` with at most `limit` in flight; results keep input order. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      out[i] = await fn(items[i]!)
    }
  })
  await Promise.all(workers)
  return out
}

type CrawlRunRecordStatus = 'queued' | 'running' | 'complete' | 'failed' | 'partial'

function dedupeNotes(notes: CoverageNote[]): CoverageNote[] {
  const seen = new Set<string>()
  const out: CoverageNote[] = []
  for (const n of notes) {
    const key = `${n.code}|${n.url ?? ''}|${n.detail}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(n)
  }
  return out
}

/** Change Monitoring 3.1 — one observation row per assessed URL per run. */
async function persistUrlObservation(
  store: FindingsStore,
  run: { id: string; siteId: string | null; detectOrigin: string | null; userId: string },
  requestedUrl: string,
  page: CrawledPage,
  durationMs: number,
): Promise<void> {
  const hops = Array.from(
    new Set(
      page.evidence.attempts
        .map((a) => a.url)
        .filter((u) => u && u !== requestedUrl && u !== page.finalUrl),
    ),
  )
  if (
    page.finalUrl &&
    page.finalUrl !== requestedUrl &&
    !hops.includes(page.finalUrl)
  ) {
    hops.push(page.finalUrl)
  }
  const retryAfter = page.headers.get('retry-after')
  await store.appendUrlObservation({
    runId: run.id,
    siteId: run.siteId,
    detectOrigin: run.detectOrigin,
    userId: run.userId,
    url: requestedUrl,
    finalUrl: page.finalUrl || null,
    httpStatus: page.status,
    redirectHops: hops,
    retryAfter,
    durationMs,
  })
}

/**
 * Run all ticks until complete (CLI / live verification).
 */
export async function runCrawlToCompletion(
  input: StartCrawlInput,
): Promise<{
  runId: string
  durationMs: number
  urlsFound: number
  urlsDiscovered: number
  urlsCrawled: number
  urlsClientOnly: number
  urlCap: number | null
  discoverySeeds: {
    fromRobotsSitemaps: number
    fromSitemapFallback: number
    fromHomepage: number
    fromLinkGraph: number
  } | null
  status: string
  isPartial: boolean
  coverageNotes: CoverageNote[]
  counts: { actionable: number; informational: number; internal: number }
}> {
  const store = input.store ?? getFindingsStore()
  const started = Date.now()
  const { runId, urlsDiscovered, urlsFound } = await startCrawlRun(input)

  let guard = 0
  while (guard++ < 500) {
    const tick = await processCrawlTick(runId, { store })
    if (tick.done) break
  }

  const run = await store.getRun(runId)
  if (!run) throw new Error('run vanished')
  const counts = await store.counts(
    run.detectOnly
      ? { detectOrigin: run.detectOrigin, userId: run.userId }
      : { siteId: run.siteId },
  )

  return {
    runId,
    durationMs: Date.now() - started,
    urlsFound: run.urlsFound || urlsFound,
    urlsDiscovered: run.urlsDiscovered || urlsDiscovered,
    urlsCrawled: run.urlsCrawled,
    urlsClientOnly: run.urlsClientOnly,
    urlCap: run.urlCap,
    discoverySeeds: run.discoverySeeds,
    status: run.status,
    isPartial: run.isPartial,
    coverageNotes: run.coverageNotes,
    counts,
  }
}
