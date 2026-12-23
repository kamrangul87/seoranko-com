/**
 * Cancel a crawl (owner pressed "Cancel crawl").
 *
 * Sets the terminal status `cancelled` with who/when — compare-and-set on
 * queued/running, so a finished run is never relabelled — releases the tick
 * lease and logs one line. A tick already running finishes its current
 * chunk, sees the run is no longer active on its next write and exits
 * without claiming more work or chaining (orchestrator RunNoLongerActiveError).
 *
 * Results are kept: findings from pages already checked are upserted, but a
 * cancelled run is never a complete check and never resolves findings.
 */

import type { CrawlRunRecord } from './constants'
import type { FindingsStore } from './store'
import { rollupAndClassify } from './run-detectors'

export type CancelCrawlResult =
  | { ok: true; run: CrawlRunRecord; attempted: number; discovered: number }
  | { ok: false; reason: 'not_found' | 'not_owner' | 'not_active' }

/** "Cancelled after N of M pages" — N attempted, M discovered. */
export function cancelledLabel(attempted: number, discovered: number): string {
  return `Cancelled after ${attempted} of ${Math.max(attempted, discovered)} pages`
}

export async function cancelCrawlRun(input: {
  store: FindingsStore
  runId: string
  userId: string
  releaseLease?: (runId: string) => Promise<unknown>
  nowIso?: string
}): Promise<CancelCrawlResult> {
  const { store, runId, userId } = input
  const run = await store.getRun(runId)
  if (!run) return { ok: false, reason: 'not_found' }
  if (run.userId !== userId) return { ok: false, reason: 'not_owner' }
  if (run.status !== 'queued' && run.status !== 'running') {
    return { ok: false, reason: 'not_active' }
  }
  const counts = await store.countJobsByStatus(runId)
  const total =
    counts.queued + counts.running + counts.crawled + counts.failed + counts.client_only + counts.skipped
  const attempted = counts.crawled + counts.failed + counts.client_only
  const discovered = Math.max(run.urlsDiscovered, total)
  const now = input.nowIso ?? new Date().toISOString()
  const updated = await store.updateActiveRun(runId, {
    status: 'cancelled',
    progressPhase: 'cancelled',
    cancelledAt: now,
    cancelledBy: userId,
    finishedAt: now,
    isPartial: true,
    partialReason: cancelledLabel(attempted, discovered),
    urlsCrawled: counts.crawled,
    urlsFailed: counts.failed,
    urlsClientOnly: counts.client_only,
    urlsQueued: counts.queued + counts.running,
    urlsDiscovered: discovered,
    urlsDetectorFailed: await store.countDetectorFailed(runId),
  })
  if (!updated) return { ok: false, reason: 'not_active' }
  if (input.releaseLease) await input.releaseLease(runId).catch(() => undefined)
  console.info('[crawl-cancel] run cancelled', { runId, userId, attempted, discovered })
  return { ok: true, run: updated, attempted, discovered }
}

/**
 * Keep a cancelled run's results: roll up the emits staged so far and upsert
 * findings. No resolution — pages not checked are never "resolved".
 */
export async function keepCancelledRunResults(store: FindingsStore, runId: string): Promise<number> {
  const run = await store.getRun(runId)
  if (!run || run.status !== 'cancelled') return 0
  const emits = await store.listRunEmits(runId)
  if (emits.length === 0) return 0
  const { findings, internalEvidence } = rollupAndClassify(emits, { runId })
  await store.clearRunEvidence(runId)
  await store.upsertFindings({
    siteId: run.siteId,
    detectOrigin: run.detectOrigin,
    userId: run.userId,
    runId,
    findings,
    internalEvidence,
  })
  return findings.length
}
