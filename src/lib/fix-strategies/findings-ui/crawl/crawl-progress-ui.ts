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

/** Owner-facing label for the run's current phase. */
export function crawlPhaseLabel(phase: string | null | undefined, status?: string | null): string {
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
      return 'Partial'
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
