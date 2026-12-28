'use client'

/**
 * Audit page crawl progress: bar (attempted / discovered), phase and an ETA
 * from the run's own measured rate. Shown while a crawl is queued/running;
 * the page polls the findings API every few seconds, so this re-renders with
 * fresh DB counters even when no browser tab drives the crawl.
 */

import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Disclosure } from '@/components/ui/Disclosure'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { StatusChip } from '@/components/ui/StatusChip'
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
import { gapLabel } from '@/lib/fix-strategies/findings-ui/site-view'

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

  return (
    <Card data-testid="crawl-progress">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          {running && <StatusChip status="working" label="Checking now" />}
          <p className="text-title-card font-semibold">
            {crawl.status === 'cancelled' && crawl.partialReason
              ? crawl.partialReason
              : step ?? crawlPhaseLabel(crawl.progressPhase, crawl.status, crawl)}
          </p>
        </div>
        {running && onCancel && (
          <Button
            variant="secondary"
            disabled={cancelling}
            onClick={() => {
              if (window.confirm(CANCEL_CRAWL_CONFIRM)) onCancel()
            }}
          >
            {cancelling ? 'Cancelling…' : 'Cancel crawl'}
          </Button>
        )}
      </div>
      <div className="mt-4">
        <ProgressBar percent={barPercent} label="Crawl progress" idle={!running} />
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-secondary tabular-nums text-subtle">
        <span className="font-medium text-ink">{barPercent}%</span>
        <span data-testid="crawl-counts">{crawlCountsLine(k)}</span>
        {v.pagesPerMinute != null && running && <span>{Math.round(v.pagesPerMinute)} pages a minute</span>}
        {eta && <span>{eta} left</span>}
        {running && crawl.lastProgressAt && (
          <span title={crawl.lastProgressAt}>
            Last progress {new Date(crawl.lastProgressAt).toLocaleTimeString()}
          </span>
        )}
      </div>
      {!running && crawl.status !== 'cancelled' && crawl.partialReason && (
        <p className="mt-3 text-reading text-subtle">
          {/^Complete with errors/.test(crawl.partialReason)
            ? crawl.partialReason
            : `Stopped early: ${crawl.partialReason}`}
        </p>
      )}
      {!running && <FailedPages crawl={crawl} />}
    </Card>
  )
}

export function FailedPages({ crawl }: { crawl: Crawl }) {
  const failed = crawl.coverageNotes.filter((n) => FAILURE_CODES.has(n.code) && n.url)
  if (failed.length === 0) return null
  return (
    <Disclosure
          label={`${failed.length} page${failed.length === 1 ? '' : 's'} could not be checked`}
        >
      <ul className="max-h-64 space-y-2 overflow-auto text-secondary text-subtle" tabIndex={0}>
            {failed.slice(0, 200).map((n, i) => (
          <li key={`${n.url}-${i}`}>
            <span className="block break-all font-evidence text-ink">{n.url}</span>
                {gapLabel(n.code)}. {n.detail}
          </li>
            ))}
      </ul>
    </Disclosure>
  )
}
