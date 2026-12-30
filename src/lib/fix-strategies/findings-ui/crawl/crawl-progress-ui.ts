/**
 * Pure helpers for Findings crawl progress UI (stall banner + status poll).
 * Kept free of React so unit tests can cover without a client bundle.
 */

import { WATCHDOG_NO_PROGRESS_MS } from '@/lib/run-heartbeat/heartbeat'

/** Poll crawl counters from GET while a run is in flight. */
export const CRAWL_STATUS_POLL_MS = 5_000

const WATCHDOG_FAIL_RE = /no progress for 15 minutes/i

export type CrawlProgressKind = 'stalled' | 'still_working' | 'normal'

export type CrawlProgressInput = {
  status: string | null | undefined
  errorDetail?: string | null
  partialReason?: string | null
}

/** Prefix of a run whose pages were all checked but some site-wide checks didn't finish. */
export const COMPLETE_WITH_ERRORS = 'Complete with errors'

/** Site-wide (post-crawl) checks in plain words. */
export const POST_CRAWL_CHECK_LABELS: Readonly<Record<string, string>> = {
  persist_inspection: 'Sitemap and robots.txt read',
  persist_graph: 'Internal link map',
  link_status: 'Internal link check',
  topic_22: 'robots.txt check',
  topic_24: 'Sitemap reachable check',
  topic_25: 'Sitemap XML check',
  topic_28: 'Sitemap listed in robots.txt check',
  topic_26: 'Sitemap URL check',
  topic_15: 'Canonical target check',
  topic_19: 'Noindex page check',
  topic_21: 'Blocked CSS/JS check',
  topic_55_59: 'Search Console checks',
  topic_71: 'Pagination check',
  topic_72: 'Privacy and consent check',
  js_content: 'Pages before and after JavaScript',
  full_snapshot: 'Whole-site checks',
  rollup: 'Grouping findings',
  resolve_sources: 'Linking findings to source files',
  crawl: 'Page crawl',
}

export function postCrawlCheckLabel(phase: string): string {
  return POST_CRAWL_CHECK_LABELS[phase] ?? 'A site-wide check'
}

/** "Sitemap URL check didn't finish: results for it aren't included". */
export function skippedCheckLine(phase: string): string {
  return `${postCrawlCheckLabel(phase)} didn't finish: results for it aren't included`
}

export function isCompleteWithErrors(crawl: CrawlProgressInput): boolean {
  return crawl.status === 'partial' && String(crawl.partialReason ?? '').startsWith(COMPLETE_WITH_ERRORS)
}

/** Every discovered page was attempted (checked, failed with a reason, or client-only). */
export function allPagesReached(c: {
  urlsFound?: number
  urlsDiscovered?: number
  urlsCrawled?: number
  urlsFailed?: number
  urlsClientOnly?: number
}): boolean {
  const total = Math.max(c.urlsFound ?? 0, c.urlsDiscovered ?? 0)
  const reached = (c.urlsCrawled ?? 0) + (c.urlsFailed ?? 0) + (c.urlsClientOnly ?? 0)
  return total > 0 && reached >= total
}

/**
 * "All 167 pages checked · 1 site-wide check didn't finish" — only when every
 * page was reached. "Partial coverage" is reserved for pages not reached.
 */
export function crawlCoverageLine(c: {
  urlsFound?: number
  urlsDiscovered?: number
  urlsCrawled?: number
  urlsFailed?: number
  urlsClientOnly?: number
  postCrawlErrors?: Array<{ phase: string }>
}): string | null {
  if (!allPagesReached(c)) return null
  const total = Math.max(c.urlsFound ?? 0, c.urlsDiscovered ?? 0)
  const skipped = new Set((c.postCrawlErrors ?? []).map((e) => e.phase)).size
  const pages = `All ${total} page${total === 1 ? '' : 's'} checked`
  return skipped > 0
    ? `${pages} · ${skipped} site-wide check${skipped === 1 ? '' : 's'} didn't finish`
    : pages
}

/**
 * "Crawl stalled" only after the 15m heartbeat watchdog fails the run.
 * While queued/running (even if a tick is slow), show Still working….
 */
export function crawlProgressKind(crawl: CrawlProgressInput): CrawlProgressKind {
  if (
    crawl.status === 'failed' &&
    WATCHDOG_FAIL_RE.test(String(crawl.errorDetail || ''))
  ) {
    return 'stalled'
  }
  if (crawl.status === 'running' || crawl.status === 'queued') {
    return 'still_working'
  }
  return 'normal'
}

export function crawlProgressLabel(crawl: CrawlProgressInput): string {
  const kind = crawlProgressKind(crawl)
  if (kind === 'stalled') return 'Crawl stalled'
  if (kind === 'still_working') return 'Still working…'
  if (!crawl.status) return 'No crawl yet'
  if (isCompleteWithErrors(crawl)) return COMPLETE_WITH_ERRORS
  if (crawl.status === 'partial') return 'Partial coverage'
  if (crawl.status === 'complete') return 'Complete'
  if (crawl.status === 'failed') return 'Failed'
  if (crawl.status === 'cancelled') return 'Cancelled'
  return crawl.status
}

/** Watchdog window used by heartbeat — exported for UI copy/tests. */
export const CRAWL_WATCHDOG_MS = WATCHDOG_NO_PROGRESS_MS

/**
 * Engineering crawl chips (Cap / Chunk / rendered / internal count) are
 * master-only. Customers see Status, Duration, pages crawled, actionable,
 * and informational only.
 */
export function shouldShowEngineeringCrawlChips(
  canRunFixAgent: boolean | undefined | null,
): boolean {
  return canRunFixAgent === true
}

/**
 * Owner-facing label for the run's current phase. Pass the run as `crawl`:
 * a finished run then shows the same single label as the header
 * (crawlProgressLabel), never "Partial" next to "Complete with errors".
 */
export function crawlPhaseLabel(
  phase: string | null | undefined,
  status?: string | null,
  crawl?: CrawlProgressInput,
): string {
  if (crawl && ['complete', 'partial', 'failed', 'cancelled'].includes(String(crawl.status))) {
    return crawlProgressLabel(crawl)
  }
  switch (phase) {
    case 'discovering':
      return 'Finding pages'
    case 'crawling':
      return 'Crawling pages'
    case 'post_crawl':
      return 'Checking the whole site'
    case 'finishing':
      return 'Finishing up'
    case 'complete':
      return 'Complete'
    case 'partial':
      return 'Partial coverage'
    case 'failed':
      return 'Failed'
    case 'cancelled':
      return 'Cancelled'
    default:
      if (status === 'queued') return 'Starting'
      if (status === 'running') return 'Crawling pages'
      return status ? crawlProgressLabel({ status }) : 'No crawl yet'
  }
}

export type CrawlProgressView = {
  /** URLs attempted (crawled + failed + client_only). */
  attempted: number
  discovered: number
  /** 0–100, clamped. */
  percent: number
  /** Measured rate from this run (pages / minute), null until measurable. */
  pagesPerMinute: number | null
  /** Remaining minutes at the measured rate, null when unknown. */
  etaMinutes: number | null
}

/** Do not show an ETA from fewer attempted pages than this (rate too noisy). */
export const CRAWL_ETA_MIN_SAMPLE_PAGES = 5

/**
 * Progress bar + ETA from the run's own measured rate: attempted pages over
 * time since the crawl started. No ETA until the sample is meaningful.
 */
export function crawlProgressView(input: {
  urlsCrawled: number
  urlsFailed?: number
  urlsClientOnly?: number
  urlsDiscovered: number
  startedAt?: string | null
  nowMs?: number
}): CrawlProgressView {
  const attempted =
    Math.max(0, input.urlsCrawled) +
    Math.max(0, input.urlsFailed ?? 0) +
    Math.max(0, input.urlsClientOnly ?? 0)
  const discovered = Math.max(attempted, Math.max(0, input.urlsDiscovered))
  const percent = discovered > 0 ? Math.min(100, Math.round((attempted / discovered) * 100)) : 0
  const started = input.startedAt ? Date.parse(input.startedAt) : NaN
  const now = input.nowMs ?? Date.now()
  const elapsedMin = Number.isFinite(started) ? (now - started) / 60_000 : NaN
  let pagesPerMinute: number | null = null
  let etaMinutes: number | null = null
  if (attempted >= CRAWL_ETA_MIN_SAMPLE_PAGES && Number.isFinite(elapsedMin) && elapsedMin > 0) {
    pagesPerMinute = attempted / elapsedMin
    const remaining = discovered - attempted
    etaMinutes = remaining <= 0 ? 0 : remaining / pagesPerMinute
  }
  return { attempted, discovered, percent, pagesPerMinute, etaMinutes }
}

/** "about 12 min" / "under a minute" — rounded, never false precision. */
export function formatEta(minutes: number | null): string | null {
  if (minutes == null || !Number.isFinite(minutes)) return null
  if (minutes < 1) return 'under a minute'
  if (minutes < 90) return `about ${Math.round(minutes)} min`
  return `about ${Math.round(minutes / 6) / 10} h`
}

/**
 * The ONE set of crawl counters every element of the Audit page renders
 * (progress bar, status chip, labels). Derived only from the run row, which
 * the tick writes from exact job-row counts after every chunk.
 * Invariant: crawled + failed + client_only ≤ discovered (discovered is
 * raised to attempted if a stale row ever disagrees, never the other way).
 */
export type CrawlCounters = {
  /** Same-host URLs this crawl will check (job rows). */
  discovered: number
  /** URLs found before any cap (≥ discovered). */
  found: number
  /** Fetched and fully checked. */
  checked: number
  /** Fetched, but checks timed out / failed (detector_failed). */
  notFullyChecked: number
  /** HTTP / network failures only. */
  fetchFailed: number
  clientOnly: number
  /** checked + notFullyChecked + fetchFailed + clientOnly. */
  attempted: number
  remaining: number
}

export function crawlCounters(c: {
  urlsDiscovered: number
  urlsFound?: number
  urlsCrawled: number
  urlsFailed?: number
  urlsClientOnly?: number
  urlsDetectorFailed?: number
}): CrawlCounters {
  const checked = Math.max(0, c.urlsCrawled)
  const failed = Math.max(0, c.urlsFailed ?? 0)
  const notFullyChecked = Math.min(failed, Math.max(0, c.urlsDetectorFailed ?? 0))
  const fetchFailed = failed - notFullyChecked
  const clientOnly = Math.max(0, c.urlsClientOnly ?? 0)
  const attempted = checked + failed + clientOnly
  const discovered = Math.max(attempted, Math.max(0, c.urlsDiscovered))
  const found = Math.max(discovered, c.urlsFound ?? 0)
  return {
    discovered,
    found,
    checked,
    notFullyChecked,
    fetchFailed,
    clientOnly,
    attempted,
    remaining: discovered - attempted,
  }
}

/** "75 of 158 pages · 20 checked · 55 not fully checked · 3 fetch failed". */
export function crawlCountsLine(k: CrawlCounters): string {
  const parts = [`${k.attempted} of ${k.discovered} pages`, `${k.checked} checked`]
  if (k.notFullyChecked > 0) parts.push(`${k.notFullyChecked} not fully checked`)
  if (k.fetchFailed > 0) parts.push(`${k.fetchFailed} fetch failed`)
  if (k.clientOnly > 0) parts.push(`${k.clientOnly} client-only`)
  if (k.found > k.discovered) parts.push(`${k.found} found`)
  return parts.join(' · ')
}

/**
 * Result of the Audit page's status read. Anything but `ok` means the crawl
 * state is UNKNOWN: never show the idle state, never enable "Run crawl".
 */
export type CrawlStatusState = 'loading' | 'ok' | 'expired' | 'unavailable'

/** HTTP status of the status request (null = network error). */
export function crawlStatusStateFor(httpStatus: number | null): CrawlStatusState {
  if (httpStatus == null) return 'unavailable'
  if (httpStatus === 401 || httpStatus === 403) return 'expired'
  if (httpStatus >= 200 && httpStatus < 300) return 'ok'
  return 'unavailable'
}

export const CRAWL_STATUS_MESSAGES = {
  expired: 'Your session expired: sign in again',
  unavailable: "Can't load crawl status",
} as const

/** "Run crawl" only after a successful status read shows no active crawl. */
export function canStartCrawl(input: {
  statusState: CrawlStatusState
  crawlStatus: string | null | undefined
  crawling: boolean
  hasTarget: boolean
}): boolean {
  if (input.statusState !== 'ok') return false
  if (input.crawlStatus === 'queued' || input.crawlStatus === 'running') return false
  return input.hasTarget && !input.crawling
}

/** Post-crawl step in plain words: "Analysing results: step 3 of 9 (robots.txt)". */
export function postCrawlStepLabel(
  phase: string | null | undefined,
  phases: readonly string[],
): string | null {
  if (!phase || phase === 'done') return null
  const visible = phases
  const i = visible.indexOf(phase)
  if (i < 0) return 'Analysing results'
  const name = POST_CRAWL_STEP_NAMES[phase]
  return `Analysing results: step ${i + 1} of ${visible.length}${name ? ` (${name})` : ''}`
}

const POST_CRAWL_STEP_NAMES: Record<string, string> = {
  persist_inspection: 'reading sitemaps',
  persist_graph: 'mapping internal links',
  link_status: 'checking link targets',
  topic_22: 'robots.txt',
  topic_24: 'sitemap reachable',
  topic_25: 'sitemap XML',
  topic_28: 'sitemap in robots.txt',
  topic_26: 'sitemap URLs',
  topic_15: 'canonical targets',
  topic_19: 'noindex pages',
  topic_21: 'blocked resources',
  topic_55_59: 'Search Console',
  topic_71: 'pagination',
  topic_72: 'privacy and consent',
  js_content: 'pages before and after JavaScript',
  full_snapshot: 'whole-site checks',
  rollup: 'grouping findings',
  resolve_sources: 'linking findings to source files',
}

export type CrawlStartError = {
  kind: 'expired' | 'active' | 'error'
  message: string
}

/**
 * What the Audit page shows when a crawl start is refused or fails. Never
 * empty: a failed start is never a silent no-op.
 */
export function crawlStartErrorFor(
  httpStatus: number | null,
  body: { error?: string | null; code?: string | null } | null,
): CrawlStartError {
  if (httpStatus === 401 || httpStatus === 403) {
    return { kind: 'expired', message: CRAWL_STATUS_MESSAGES.expired }
  }
  if (httpStatus === 409 || body?.code === 'CRAWL_ACTIVE') {
    return { kind: 'active', message: body?.error || 'A crawl is already running: cancel it to start again.' }
  }
  if (httpStatus == null) {
    return { kind: 'error', message: "The crawl could not be started: the server didn't answer. Try again." }
  }
  if (body?.code === 'STORAGE_LIMIT' && body.error) {
    return { kind: 'error', message: body.error }
  }
  const detail = body?.error?.trim()
  return {
    kind: 'error',
    message: detail
      ? `The crawl could not be started: ${detail}`
      : `The crawl could not be started (HTTP ${httpStatus}). Try again.`,
  }
}
