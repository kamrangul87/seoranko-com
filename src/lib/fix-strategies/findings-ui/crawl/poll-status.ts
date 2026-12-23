/**
 * Audit page polling: READ ONLY. Returns the run's status and never runs or
 * triggers a tick. Ticks come only from /api/internal/crawl-tick (chained)
 * and the minute heartbeat. Before this, every open Audit tab ran ticks from
 * its own region (bom1), doubling the load on the database.
 */

import type { FindingsStore } from './store'

const TERMINAL = new Set(['complete', 'partial', 'failed', 'cancelled'])

export type CrawlPollStatus = {
  runId: string
  status: string
  done: boolean
  processedThisTick: 0
  remainingQueued: number
  readOnly: true
  progressPhase: string | null
  postCrawlPhase: string | null
}

export async function crawlPollStatus(
  store: FindingsStore,
  runId: string,
): Promise<CrawlPollStatus | null> {
  const run = await store.getRun(runId)
  if (!run) return null
  return {
    runId,
    status: run.status,
    done: TERMINAL.has(run.status),
    processedThisTick: 0,
    remainingQueued: run.urlsQueued ?? 0,
    readOnly: true,
    progressPhase: run.progressPhase ?? null,
    postCrawlPhase: run.postCrawlPhase ?? null,
  }
}
