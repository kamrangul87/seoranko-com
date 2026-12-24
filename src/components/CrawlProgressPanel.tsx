'use client'

/**
 * Audit page crawl progress: bar (attempted / discovered), phase and an ETA
 * from the run's own measured rate. Shown while a crawl is queued/running;
 * the page polls the findings API every few seconds, so this re-renders with
 * fresh DB counters even when no browser tab drives the crawl.
 *
 * Styling: tokens from tailwind.config.ts only (card, border, foreground,
 * muted, accent, success, warning).
 */

import type { FindingsListResponse } from '@/lib/fix-strategies/findings-ui/types'
import {
  crawlCounters,
  crawlCountsLine,
  crawlPhaseLabel,
  crawlProgressView,
  formatEta,
  postCrawlStepLabel,
} from '@/lib/fix-strategies/findings-ui/crawl/crawl-progress-ui'
import { POST_CRAWL_PHASE_IDS } from '@/lib/fix-strategies/findings-ui/crawl/constants'

/** Confirmation shown once before cancelling. */
export const CANCEL_CRAWL_CONFIRM = 'Stop this crawl? Pages already checked are kept.'

type Crawl = NonNullable<FindingsListResponse['crawl']>

const FAILURE_CODES = new Set([
  'fetch_failure',
  'detector_failed',
  'stream_incomplete',
  'crawler_backoff',
  'render_failed',
])

export function CrawlProgressPanel({
  crawl,
  onCancel,
  cancelling,
}: {
  crawl: Crawl
  /** Site owner only (the server checks ownership again). */
  onCancel?: () => void
  cancelling?: boolean
}) {
  const running = crawl.status === 'queued' || crawl.status === 'running'
  const k = crawlCounters(crawl)
  const v = crawlProgressView({
    urlsCrawled: crawl.urlsCrawled,
    urlsFailed: crawl.urlsFailed,
    urlsClientOnly: crawl.urlsClientOnly,
    urlsDiscovered: crawl.urlsDiscovered,
    startedAt: crawl.startedAt,
  })
  // After the pages: show the post-crawl step, not a stuck 100 %.
  const step =
    running && (crawl.progressPhase === 'post_crawl' || crawl.progressPhase === 'finishing')
      ? postCrawlStepLabel(crawl.postCrawlPhase, POST_CRAWL_PHASE_IDS)
      : null
  const stepIndex = step ? POST_CRAWL_PHASE_IDS.indexOf(crawl.postCrawlPhase as (typeof POST_CRAWL_PHASE_IDS)[number]) : -1
  const barPercent =
    step && stepIndex >= 0 ? Math.round((stepIndex / POST_CRAWL_PHASE_IDS.length) * 100) : v.percent
  const eta = running && !step ? formatEta(v.etaMinutes) : null
  const failed = crawl.coverageNotes.filter((n) => FAILURE_CODES.has(n.code) && n.url)

  return (
    <div
      className="mb-4 rounded-md border border-border bg-card px-4 py-3 text-sm text-foreground"
      data-testid="crawl-progress"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">
          {crawl.status === 'cancelled' && crawl.partialReason
            ? crawl.partialReason
            : step ?? crawlPhaseLabel(crawl.progressPhase, crawl.status, crawl)}
        </span>
        <span className="flex items-center gap-3 text-foreground-secondary">
          <span data-testid="crawl-counts">
            {crawlCountsLine(k)}
            {(crawl.pagesRendered ?? 0) > 0 ? ` · ${crawl.pagesRendered} rendered` : ''}
          </span>
          {running && onCancel && (
            <button
              type="button"
              disabled={cancelling}
              onClick={() => {
                if (window.confirm(CANCEL_CRAWL_CONFIRM)) onCancel()
              }}
              className="rounded-md border border-border bg-card px-2 py-0.5 text-xs text-foreground hover:bg-muted disabled:opacity-50"
            >
              {cancelling ? 'Cancelling…' : 'Cancel crawl'}
            </button>
          )}
        </span>
      </div>
      <div
        className="mt-2 h-2 w-full overflow-hidden rounded-sm bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={barPercent}
        aria-label="Crawl progress"
      >
        <div
          className={`h-full rounded-sm ${running ? 'bg-accent' : crawl.status === 'complete' ? 'bg-success' : 'bg-warning'}`}
          style={{ width: `${barPercent}%` }}
        />
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-foreground-secondary">
        <span>{barPercent}%</span>
        {v.pagesPerMinute != null && running && (
          <span>{Math.round(v.pagesPerMinute)} pages/min</span>
        )}
        {eta && <span>{eta} left</span>}
        {running && crawl.lastProgressAt && (
          <span title={crawl.lastProgressAt}>
            Last progress {new Date(crawl.lastProgressAt).toLocaleTimeString()}
          </span>
        )}
      </div>
      {!running && crawl.status !== 'cancelled' && crawl.partialReason && (
        <p className="mt-2 text-foreground-secondary">
          {/^Complete with errors/.test(crawl.partialReason)
            ? crawl.partialReason
            : `Stopped early: ${crawl.partialReason}`}
        </p>
      )}
      {!running && failed.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-foreground-secondary">
            {failed.length} URL{failed.length === 1 ? '' : 's'} could not be checked
          </summary>
          <ul className="mt-1 max-h-48 overflow-auto text-xs text-foreground-secondary">
            {failed.slice(0, 200).map((n, i) => (
              <li key={`${n.url}-${i}`} className="truncate">
                {n.url} — {n.detail}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
