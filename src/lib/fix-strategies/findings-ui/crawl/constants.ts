/**
 * Live crawl → detectors → persist for Findings UI.
 *
 * Chunk size rationale (see CRAWL_URL_CHUNK_SIZE): each URL needs a
 * stream-complete fetch + topic-68 confirming re-fetch, then many detectors
 * (including image header probes). Five URLs ≈ safe under the soft tick
 * deadline with backoff headroom; the run resumes via /tick until the queue
 * empties. Function maxDuration is 300s (Hobby Fluid ceiling). After the
 * frontier drains, post-crawl phases resume across ticks (never a single-shot
 * whole-site pass that can exceed the invocation budget).
 */

import type { PageSummary } from '@/lib/crawl-render/page-facts'
import type { PageDigest } from './page-digest'

export const CRAWL_URL_CHUNK_SIZE = 5

/**
 * Soft wall-clock budget for one crawl tick (ms) — URL claiming/processing
 * and post-crawl phases. Stop early, flush progress, release the lease, then
 * resume on the next tick. Must sit under Hobby maxDuration=300s.
 * Chosen 2026-10-19: 240_000 (was 45s URL / 240s post-crawl split).
 */
export const CRAWL_TICK_DEADLINE_MS = 240_000

/**
 * Soft wall-clock budget for one post-crawl tick (ms).
 * Same as CRAWL_TICK_DEADLINE_MS — kept as an alias for call sites.
 */
export const CRAWL_POST_CRAWL_DEADLINE_MS = CRAWL_TICK_DEADLINE_MS

/**
 * Topic 26 loc chunk soft floor — process at least this many locs per
 * post-crawl tick when time remains (politeness gap still applies).
 */
export const CRAWL_TOPIC26_LOC_CHUNK = 40

/**
 * A run still queued/running whose `updatedAt` is older than this is treated as
 * abandoned (ticks stopped reaching it) and marked `failed`.
 * Why 30m: well above a healthy multi-tick crawl for small sites; short enough
 * that a tab-close / function-kill cannot leave status=running forever.
 */
export const CRAWL_ABANDONED_MS = 30 * 60 * 1000

/**
 * @deprecated Stall UI is now tied to the 15m heartbeat watchdog fail
 * (see crawl-progress-ui.ts). Kept for any leftover imports.
 */
export const CRAWL_STALL_UI_MS = 15 * 60 * 1000

/**
 * Hard per-step budget (ms) for fetch / render / image probe / detector
 * batches. Must cover first render (5s) + one retry (15s) + HTTP fetch
 * headroom, and sit inside CRAWL_TICK_DEADLINE_MS.
 * Chosen 2026-10-19: 30_000 (was 15_000 — shorter than render retry).
 */
export const CRAWL_STEP_TIMEOUT_MS = 30_000

/** Peer-probe / image-header fetch AbortSignal budget (ms). */
export const CRAWL_PROBE_FETCH_TIMEOUT_MS = 8_000

/** Min delay between SEORANKO requests to a customer origin (ms). */
export const CRAWL_INTER_REQUEST_GAP_MS = 250

// ── Phase 4 speed + politeness (2026-12-23) ─────────────────────────────

/**
 * Default per-host politeness: at most this many requests per second to one
 * customer host, across page fetches AND detector probes. A stricter
 * robots.txt Crawl-delay is honoured for page fetches (rate-limit.ts).
 */
export const CRAWL_HOST_MAX_REQUESTS_PER_SECOND = 2

/** Minimum gap between two requests to one host (ms), from the rate above. */
export const CRAWL_HOST_MIN_GAP_MS = Math.ceil(1000 / CRAWL_HOST_MAX_REQUESTS_PER_SECOND)

/**
 * Pages fetched concurrently inside one tick. Starts are still spaced by the
 * host gap; concurrency only overlaps slow responses so the gap, not latency,
 * is the bottleneck.
 */
export const CRAWL_FETCH_CONCURRENCY = 4

/** Max in-flight requests to one host (page fetches + probes). */
export const CRAWL_HOST_MAX_IN_FLIGHT = CRAWL_FETCH_CONCURRENCY

/** URL jobs claimed per batch inside a tick; detectors + emits persist per batch. */
export const CRAWL_TICK_BATCH_SIZE = 20

/**
 * Tick time budget (ms): stop claiming new URL work after this much wall
 * time. Must leave room under the route's maxDuration (300 s) for the last
 * batch's detectors, the rollup and the lease release.
 */
export const CRAWL_TICK_TIME_BUDGET_MS = 200_000

/** Hard ceiling for any one tick's work, safely under maxDuration=300 s. */
export const CRAWL_TICK_HARD_DEADLINE_MS = 260_000

/** Function maxDuration of the crawl tick routes (s). */
export const CRAWL_TICK_MAX_DURATION_S = 300

/**
 * Worst-case wall time of one headless render: first attempt + one retry
 * (product-decisions crawlRenderTimeoutMs + crawlRenderRetryTimeoutMs) plus
 * page open/close. A render starts only when this much budget remains.
 */
export const CRAWL_RENDER_WORST_CASE_MS = 22_000

/**
 * Max headless renders per tick. Measured cost in production (Vercel, iad1):
 * fixture 1,158 ms/render over 497 renders; autodun.com 2,292 ms over 5.
 * 30 × ~2.3 s ≈ 70 s, well inside CRAWL_TICK_TIME_BUDGET_MS; each render is
 * also gated on CRAWL_RENDER_WORST_CASE_MS remaining.
 */
export const CRAWL_RENDER_MAX_PER_TICK = 30

/** Headless renders running at once (one Chromium per function instance). */
export const CRAWL_RENDER_CONCURRENCY = 1

/**
 * Re-roll and upsert findings after every tick only while the run is small;
 * bigger runs roll up once, in the rollup phase (each re-roll reads every
 * staged emit — ~130 per page measured on autodun.com).
 */
export const CRAWL_PROGRESSIVE_UPSERT_MAX_URLS = 100

/**
 * Wall time kept free for the final rollup + upsert. When less remains after
 * post-crawl reaches the rollup phase, the upsert runs at the start of the
 * next tick (phase stays `rollup`) instead of racing maxDuration.
 */
export const CRAWL_ROLLUP_RESERVE_MS = 150_000

/** Findings upserted in parallel (each is a few small round trips). */
export const CRAWL_UPSERT_CONCURRENCY = 8

/**
 * A URL job is fetched at most this many times. A job claimed by a tick that
 * died before its detectors finished is re-queued once; after that it is
 * recorded `failed` with `detector_failed: …` instead of looping.
 */
export const CRAWL_MAX_JOB_ATTEMPTS = 2

// ── Phase 4b detector budget (2026-12-23) ───────────────────────────────
// Measured on three stored minsofurniture.co.uk product pages before this
// change: 125.7 s and 303 outbound requests for 3 pages (topic 42: 112 req /
// 63 s, topic 1: 78 / 42 s, topic 49: 95 / 11 s) — ~100 requests per page,
// serialised by the 2 req/s politeness limit, so a 20-page batch needed
// ~1,000 s and every batch hit step_timeout:detectors.

/**
 * Wall-time budget for one batch's per-page detectors (ms). Batch size adapts
 * so the measured detector time per page fits it; on overrun, in-flight
 * probes are aborted and the batch's pages are recorded detector_failed.
 */
export const CRAWL_DETECTOR_BATCH_BUDGET_MS = 60_000

/** First batch of a tick, before detector time per page is measured. */
export const CRAWL_TICK_FIRST_BATCH_SIZE = 5

/**
 * Topic 49: image header fetches per page (srcset candidates included).
 * Images missing a declared width/height go first; the rest are counted as
 * not measured, never reported as findings.
 */
export const CRAWL_IMAGE_PROBES_PER_PAGE = 3

/**
 * Topics 9/10 probe the http:// and www. variant of a page. Redirect config
 * is host-wide, so a sample of pages per batch answers it.
 */
export const CRAWL_URL_VARIANT_PROBE_PAGES_PER_BATCH = 2

/**
 * Post-crawl link_status pass (topics 1 + 42): network probes per crawl for
 * internal link targets the crawl itself did not fetch (deduplicated; robots-
 * disallowed targets are never probed). Beyond it, targets are recorded as
 * not checked. 150 × 0.5 s ≈ 75 s at the default politeness.
 */
export const CRAWL_LINK_STATUS_MAX_PROBES_PER_RUN = 150

/**
 * No-progress breaker: a tick that advances neither the URL queue nor the
 * post-crawl phase/cursor is a no-progress tick. After this many in a row
 * the stuck post-crawl phase is recorded failed (post_crawl_errors) and
 * skipped; the run ends "Complete with errors" listing it. Never loop.
 */
export const CRAWL_MAX_NO_PROGRESS_TICKS = 3

/**
 * Tick time a post-crawl phase may use, summed across ticks. Over it the
 * phase is recorded in post_crawl_errors and skipped (the run ends
 * "Complete with errors"). Probing phases get more: link_status is capped at
 * 150 probes at 2 req/s (~75 s); topic_26 checks sitemap URLs.
 */
export const CRAWL_POST_CRAWL_PHASE_BUDGET_MS = 60_000
export const CRAWL_POST_CRAWL_PHASE_BUDGET_OVERRIDES_MS: Readonly<Record<string, number>> = {
  link_status: 120_000,
  topic_26: 120_000,
}
export function postCrawlPhaseBudgetMs(phase: string): number {
  return CRAWL_POST_CRAWL_PHASE_BUDGET_OVERRIDES_MS[phase] ?? CRAWL_POST_CRAWL_PHASE_BUDGET_MS
}

/** Backoff after the n-th no-progress tick: base × 2^(n-1), capped. */
export const CRAWL_NO_PROGRESS_BACKOFF_BASE_MS = 15_000
export const CRAWL_NO_PROGRESS_BACKOFF_MAX_MS = 5 * 60_000

/** Chained self-calls per run; beyond it only the minute heartbeat ticks. */
export const CRAWL_MAX_CHAINED_TICKS_PER_RUN = 150

/** Crawl ticks running at once across ALL runs (database protection). */
export const CRAWL_MAX_CONCURRENT_TICKS = 2

/** The heartbeat's watchdog must see progress at least this often (ms). */
export const CRAWL_PROGRESS_WRITE_MAX_GAP_MS = 60_000

/**
 * Max same-host sitemap locs enqueued for one run (product safety cap).
 * Must be ≥ the highest plan entitlement (Agency 2000, see
 * src/lib/stripe/plan-limits.ts). Hitting this cap → status partial
 * (frontier not exhausted).
 */
export const CRAWL_MAX_DISCOVERED = 2000

/**
 * Resumable post-crawl phase ids (ordered).
 * Cursor-chunkable: 22, 24, 25, 28, 26 (by loc), 15, 19, 21, 55–59, 71, 72.
 * Full post-drain snapshot (own tick after graph persisted): 43, 45, 8, 33, 27, 46–48.
 * Rollup/upsert is the last phase — never mark complete with phases outstanding.
 */
export const POST_CRAWL_PHASE_IDS = [
  'persist_inspection',
  'persist_graph',
  /** Topics 1 + 42 — link-target status, once per URL per crawl (cursor: pageIndex). */
  'link_status',
  'topic_22',
  'topic_24',
  'topic_25',
  'topic_28',
  'topic_26',
  'topic_15',
  'topic_19',
  'topic_21',
  'topic_55_59',
  'topic_71',
  'topic_72',
  /** Topic 75: raw HTML vs rendered page. Renders a few pages. */
  'js_content',
  'full_snapshot',
  'rollup',
  /** After upsert: resolveSourceFile for GitHub-connected sites. */
  'resolve_sources',
] as const

export type PostCrawlPhaseId = (typeof POST_CRAWL_PHASE_IDS)[number]

/** Terminal post-crawl marker stored on the run when every phase finished. */
export type PostCrawlPhase = PostCrawlPhaseId | 'done'

export type PostCrawlCursor = {
  /** Topic 26 — next loc index into the flattened urlset loc list. */
  locIndex?: number
  /** Topic 15 — next usableHtml page index. */
  pageIndex?: number
  /** resolve_sources — last finding id processed (resume after budget). */
  resolveAfterFindingId?: string
  /** link_status — network probes used so far this crawl. */
  linkProbesUsed?: number
  /** link_status — link targets not checked (probe cap / robots). */
  linkTargetsNotChecked?: number
  /** js_content: ticks that ended with too little time left for a render. */
  renderYields?: number
}

export type CrawlRunStatus =
  | 'queued'
  | 'running'
  | 'complete'
  | 'failed'
  | 'partial'
  /** Owner pressed "Cancel crawl" — terminal; never a complete check. */
  | 'cancelled'

/** What the run is doing right now (shown on the Audit page). */
export type CrawlProgressPhase =
  | 'discovering'
  | 'crawling'
  | 'post_crawl'
  | 'finishing'
  | 'complete'
  | 'partial'
  | 'failed'
  | 'cancelled'

export type CrawlUrlJobStatus =
  | 'queued'
  | 'running'
  | 'crawled'
  | 'failed'
  | 'client_only'
  | 'skipped'

export type CoverageNote = {
  code:
    | 'time_limit'
    | 'client_only'
    | 'fetch_failure'
    | 'crawler_backoff'
    | 'off_host'
    | 'stream_incomplete'
    | 'discovery_cap'
    | 'plan_page_limit'
    | 'link_graph_expand'
    | 'render_needed'
    | 'render_failed'
    | 'rendered'
    | 'render_deferred'
    /** Fetched, but the page's checks did not finish (shown as "Not fully checked"). */
    | 'detector_failed'
    /** A check SEORANKO couldn't measure (TOOL_LIMITATION) — never a site finding. */
    | 'not_measured'
  detail: string
  url?: string
}

/**
 * open = currently detected, or never resolved.
 * resolved = Phase 4 rule (same evidence rule as fix verification, #296):
 *   a later finished run fetched the finding's evidence source successfully
 *   (its page 2xx — rendered when its detector needs rendering — or
 *   robots.txt / a sitemap for those kinds; site-level needs a complete run)
 *   and the detector did not emit it. Anything else is "not re-checked"
 *   (last_recheck_state), never resolved.
 * regressed = a verified resolution (resolved_by_run_id set) followed by a
 *   re-detection on a successfully fetched page. Resolutions recorded before
 *   Phase 4 carry no evidence; re-detection returns them to open.
 */
export type FindingStatus = 'open' | 'resolved' | 'regressed' | 'superseded'

/**
 * Change Monitoring 3.2 — post-SEORANKO-fix state on the same finding row.
 * Null when the finding never had a SEORANKO fix (crawl-only resolution).
 */
export type PostFixStatus = 'verified' | 'verify_failed' | 'regressed'

export type PersistedFindingRow = {
  id: string
  siteId: string | null
  /** Set when siteId is null — detection-only public-URL scope. */
  detectOrigin: string | null
  userId: string
  topicId: string
  kind: string
  bucket: 'actionable' | 'informational' | 'internal'
  verdict: string
  severity: string | null
  rollupKey: string
  declarationSite: string | null
  affectedUrlCount: number
  pageUrl: string | null
  detail: string
  autoFixable: boolean
  reportOnly: boolean
  surfaceClass: string
  proposedDiff: Record<string, unknown> | null
  evidenceValues: Record<string, unknown> | null
  sourceRows: unknown[]
  /**
   * Repo-relative static file from resolveSourceFile.
   * Required (with sourceBlobSha) before auto-fixable / Fix Agent apply.
   */
  sourcePath: string | null
  /** Git blob SHA of sourcePath at resolution time. */
  sourceBlobSha: string | null
  /** When sourcePath + sourceBlobSha were last confirmed. */
  sourceResolvedAt: string | null
  /**
   * no-static-file | multiple-candidates | evidence-not-found | evidence-ambiguous
   */
  sourceUnresolvedReason: string | null
  firstSeenRunId: string | null
  lastSeenRunId: string | null
  firstSeenAt: string
  lastSeenAt: string
  status: FindingStatus
  /** Set when status transitions to resolved; preserved across a later regression. */
  resolvedAt: string | null
  /** SEORANKO customer-PR merge time; null when only crawl-resolved. */
  fixedAt: string | null
  /** Production (or preview) verify completion time for a SEORANKO fix. */
  verificationAt: string | null
  /** Post-fix lifecycle on the same row — not a parallel status machine. */
  postFixStatus: PostFixStatus | null
  /** Set on resolved → regressed; preserved across later re-resolve. */
  regressionObservedAt: string | null
  /** Human "Mark as OK" — present finding leaves Needs you until fingerprint drifts. */
  acceptedAt: string | null
  acceptedBy: string | null
  acceptedFingerprint: string | null
  /** Run whose successful re-fetch of the evidence source resolved it (Phase 4). */
  resolvedByRunId?: string | null
  resolutionEvidence?: Record<string, unknown> | null
  lastRecheckRunId?: string | null
  lastRecheckState?: FindingRecheckState | null
}

export type PersistedEvidenceRow = {
  id: string
  findingId: string | null
  runId: string
  topicId: string
  verdict: string
  detail: string
  pageUrl: string | null
}

/** Who/what started the crawl — scheduled = Change Monitoring weekly cron. */
export type CrawlRunTrigger = 'manual' | 'scheduled'

export type CrawlRunRecord = {
  id: string
  siteId: string | null
  /** True when started from a public URL with no connected site. */
  detectOnly: boolean
  detectOrigin: string | null
  userId: string
  origin: string
  /** manual (default) or scheduled weekly recrawl. */
  trigger: CrawlRunTrigger
  status: CrawlRunStatus
  chunkSize: number
  /** Same-host locs found before any product/test cap. */
  urlsFound: number
  /** Locs actually enqueued (≤ urlsFound; may be capped). */
  urlsDiscovered: number
  urlsCrawled: number
  urlsFailed: number
  urlsClientOnly: number
  urlsSkippedOffHost: number
  /** Cap applied at enqueue time (CRAWL_MAX_DISCOVERED and/or maxUrls). */
  urlCap: number | null
  pagesRendered: number
  pagesRenderFailed: number
  /** Cumulative headless render wall-clock ms for this run. */
  totalRenderTimeMs: number
  /** Seed breakdown for discovery reporting. */
  discoverySeeds: {
    fromRobotsSitemaps: number
    fromSitemapFallback: number
    fromHomepage: number
    fromLinkGraph: number
  } | null
  coverageNotes: CoverageNote[]
  isPartial: boolean
  errorDetail: string | null
  /**
   * Resumable post-crawl phase. Null while the URL frontier is draining.
   * `done` only after rollup finishes — never mark the run complete earlier.
   */
  postCrawlPhase: PostCrawlPhase | null
  /** Phase-local cursor (topic 26 locIndex, topic 15 pageIndex, …). */
  postCrawlCursor: PostCrawlCursor | null
  /** Persisted inspectSiteSitemaps (JSON). Set once; later ticks read it. */
  sitemapInspection: unknown | null
  /** Persisted buildInternalLinkGraph (JSON). Full post-drain snapshot only. */
  linkGraph: unknown | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
  updatedAt: string
  /** Phase 4 progress: URLs still queued (or claimed) when last written. */
  urlsQueued?: number
  progressPhase?: CrawlProgressPhase | null
  /** Why the crawl stopped before attempting every discovered URL. */
  partialReason?: string | null
  /** Set when crawled + failed > discovered was observed (flagged, not hidden). */
  invariantViolation?: string | null
  /** Pages whose body needed NUL / surrogate stripping before storage. */
  pagesSanitised?: number
  tickCount?: number
  lastProgressAt?: string | null
  /** Pages fetched but not fully checked (detector_failed). Subset of urlsFailed. */
  urlsDetectorFailed?: number
  cancelledAt?: string | null
  cancelledBy?: string | null
  /** Per-page findings published (before post-crawl). */
  pageFindingsPublishedAt?: string | null
  /** Platform fingerprint kept after page HTML is cleared. */
  detectedPlatform?: string | null
  /** Tick time spent on the current post-crawl phase, across ticks (phase budget). */
  postCrawlPhaseMs?: number
  /** Consecutive ticks with no progress (URL queue, post-crawl phase or cursor). */
  noProgressTicks?: number
  /** Backoff: no tick starts before this (ISO). */
  nextTickNotBefore?: string | null
  /** Set until the first tick has found the site's pages (scheduled crawls). */
  pendingDiscovery?: PendingDiscovery | null
  /** Post-crawl checks that did not run, with the reason. */
  postCrawlErrors?: PostCrawlError[]
}

/** What a run created without discovery needs for its first tick. */
export type PendingDiscovery = { maxUrls: number; planLabel: string }

export type PostCrawlError = { phase: string; reason: string; at: string }

export type CrawlUrlJob = {
  id: string
  runId: string
  url: string
  status: CrawlUrlJobStatus
  httpStatus: number | null
  finalUrl: string | null
  streamComplete: boolean | null
  clientOnly: boolean
  crawlerCausedBackoff: boolean
  errorDetail: string | null
  /** HTML snapshot for detectors (rendered when available). */
  html: string | null
  renderMode: 'http' | 'rendered' | 'render_failed' | null
  rawHtmlHash: string | null
  renderedHtmlHash: string | null
  /** Set when status transitions to crawled/failed/client_only. Topic 3's
   * persistent-5xx cross-run comparison needs this real timestamp. */
  processedAt: string | null
  /** sha256 of the original response bytes (before sanitising). */
  rawBodySha256?: string | null
  /** True when NUL / lone surrogates were stripped from the stored body. */
  bodySanitised?: boolean
  bodySanitisedChars?: number
  /** Which HTML the page's content verdicts used. */
  verdictSource?: 'raw' | 'rendered' | null
  /** X-Robots-Tag header the crawl saw (post-crawl checks reuse it). */
  xRobotsTag?: string | null
  /** Row creation time — keyset paging key. */
  createdAt?: string
  /** What the site-wide checks read of the page; cleared with the HTML. */
  digest?: PageDigest | null
  /** Raw vs rendered facts; kept after the run. */
  pageSummary?: PageSummary | null
  /** Times this job was claimed by a tick. */
  attemptCount?: number
}

/** A url job without its body — for counts, assessment and resolution. */
export type CrawlJobSummary = Omit<CrawlUrlJob, 'html' | 'digest'>

/** Outcome of the latest crawl for one finding (Phase 4 resolution rule). */
export type FindingRecheckState = 'present' | 'resolved' | 'not_rechecked'
