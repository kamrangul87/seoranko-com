/**
 * Minute heartbeat: advance unfinished crawl / fix / e2e runs without relying
 * on browser tabs or in-process waitUntil timers.
 */

export const HEARTBEAT_STALE_MS = 60_000
export const WATCHDOG_NO_PROGRESS_MS = 15 * 60_000
/** A fix run still non-terminal after this long is flagged needs_human_attention. */
export const FIX_RUN_ATTENTION_MS = 24 * 60 * 60_000
/** Default lease for fix ticks (short mechanical steps). */
export const TICK_LEASE_MS = 55_000
/**
 * Crawl ticks (SPA headless render + post-crawl) use a ~240s soft budget under
 * Hobby maxDuration=300. Lease must be <300s so a SIGKILL'd invocation cannot
 * block the next claim beyond the platform kill. Always clear the lease in
 * finally (release_run_tick) after a normal return.
 * Chosen 2026-10-19: 260_000 (was 280_000).
 */
export const CRAWL_TICK_LEASE_MS = 260_000
/**
 * E2e ticks use a ~240s soft budget. Lease under Hobby maxDuration; release in finally.
 */
export const E2E_TICK_LEASE_MS = 260_000

export type RunKind = 'crawl' | 'fix' | 'e2e'

export function tickLeaseMsForKind(kind: RunKind): number {
  if (kind === 'crawl') return CRAWL_TICK_LEASE_MS
  if (kind === 'e2e') return E2E_TICK_LEASE_MS
  return TICK_LEASE_MS
}

export type ScheduledRun = {
  kind: RunKind
  id: string
  userId?: string | null
  siteId?: string | null
  /** Fix-run phase; used to skip human-wait watchdog. */
  phase?: string | null
  /** Fix runs: creation time, for the 24 h needs_human_attention rule. */
  createdAt?: string | null
  /** Fix runs: already flagged needs_human_attention. */
  needsHumanAttention?: boolean
  lastProgressAt: string
  leaseUntil: string | null
  /** Crawl backoff after a no-progress tick: do not tick before this. */
  notBefore?: string | null
}

export type HeartbeatDeps = {
  nowMs: () => number
  listUnfinished: () => Promise<ScheduledRun[]>
  /** CAS lease — false if another worker already holds the tick. */
  claimRun: (kind: RunKind, id: string, leaseUntilIso: string) => Promise<boolean>
  tickCrawl: (id: string) => Promise<{ advanced: boolean }>
  tickFix: (id: string, userId: string) => Promise<{ advanced: boolean }>
  tickE2e: (id: string) => Promise<{ advanced: boolean }>
  markProgress: (kind: RunKind, id: string, atIso: string) => Promise<void>
  failStalled: (run: ScheduledRun, reason: string) => Promise<void>
  /** Flag a fix run older than 24 h (non-terminal) for a human. Optional for older tests. */
  flagNeedsHumanAttention?: (run: ScheduledRun, reason: string) => Promise<void>
  /** Clear tick_lease_until after the tick (finally). Optional for older tests. */
  releaseRun?: (kind: RunKind, id: string) => Promise<void>
  /**
   * Phase 4: hand a crawl run to /api/internal/crawl-tick so each run gets
   * its own 300 s function (that route claims the lease). `accepted` or
   * `lease_held` = handled; `failed` = fall back to the inline tick below.
   */
  kickCrawl?: (
    id: string,
  ) => Promise<'accepted' | 'lease_held' | 'busy' | 'loop_detected' | 'failed'>
}

export type HeartbeatResult = {
  ticked: { kind: RunKind; id: string }[]
  failed: { kind: RunKind; id: string; reason: string }[]
  flagged: { kind: RunKind; id: string; reason: string }[]
  skipped: number
  errors: { kind: RunKind; id: string; error: string }[]
}

function isLeaseActive(run: ScheduledRun, nowMs: number): boolean {
  if (!run.leaseUntil) return false
  const until = Date.parse(run.leaseUntil)
  return Number.isFinite(until) && until > nowMs
}

/**
 * Fix phases that wait on something outside the run and are bounded elsewhere:
 * await_approval (owner merge; 24 h attention rule) and recrawl (the crawl run
 * has its own watchdog; the tick ends the wait after RECRAWL_TIMEOUT_MS).
 */
const FIX_EXTERNAL_WAIT_PHASES = new Set(['await_approval', 'recrawl'])

function isWatchdogCandidate(run: ScheduledRun, nowMs: number): boolean {
  if (run.kind === 'fix' && FIX_EXTERNAL_WAIT_PHASES.has(String(run.phase))) {
    return false
  }
  const progressMs = Date.parse(run.lastProgressAt)
  if (!Number.isFinite(progressMs)) return true
  return nowMs - progressMs >= WATCHDOG_NO_PROGRESS_MS
}

const STALL_REASON = 'No progress for 15 minutes — failed by heartbeat watchdog'

/** Pure: reason string when a fix run must be flagged, else null. */
export function fixRunAttentionReason(
  run: ScheduledRun,
  nowMs: number,
): string | null {
  if (run.kind !== 'fix' || run.needsHumanAttention) return null
  const created = Date.parse(String(run.createdAt || ''))
  if (!Number.isFinite(created) || nowMs - created < FIX_RUN_ATTENTION_MS) return null
  if (run.phase === 'await_approval') {
    return 'awaiting_owner_merge: PR open for more than 24 h without merge'
  }
  return `non_terminal_over_24h: still in phase ${run.phase ?? 'unknown'}`
}

export async function runHeartbeat(deps: HeartbeatDeps): Promise<HeartbeatResult> {
  const nowMs = deps.nowMs()
  const nowIso = new Date(nowMs).toISOString()

  const unfinished = await deps.listUnfinished()
  const ticked: HeartbeatResult['ticked'] = []
  const failed: HeartbeatResult['failed'] = []
  const flagged: HeartbeatResult['flagged'] = []
  const errors: HeartbeatResult['errors'] = []
  let skipped = 0

  for (const run of unfinished) {
    const attention = fixRunAttentionReason(run, nowMs)
    if (attention && deps.flagNeedsHumanAttention) {
      try {
        await deps.flagNeedsHumanAttention(run, attention)
        flagged.push({ kind: run.kind, id: run.id, reason: attention })
        console.warn('[heartbeat] fix run needs human attention', {
          runId: run.id,
          phase: run.phase,
          reason: attention,
        })
      } catch (err) {
        errors.push({
          kind: run.kind,
          id: run.id,
          error: err instanceof Error ? err.message : 'flag failed',
        })
      }
    }
    // Human approval is not heartbeat-driven — leave the run alone.
    if (run.kind === 'fix' && run.phase === 'await_approval') {
      skipped += 1
      continue
    }

    if (isWatchdogCandidate(run, nowMs)) {
      const reason = STALL_REASON
      try {
        await deps.failStalled(run, reason)
        failed.push({ kind: run.kind, id: run.id, reason })
        console.warn('[heartbeat] watchdog failed stalled run', {
          kind: run.kind,
          runId: run.id,
          phase: run.phase ?? null,
          lastProgressAt: run.lastProgressAt,
        })
      } catch (err) {
        errors.push({
          kind: run.kind,
          id: run.id,
          error: err instanceof Error ? err.message : 'failStalled failed',
        })
      }
      continue
    }

    if (isLeaseActive(run, nowMs)) {
      skipped += 1
      continue
    }

    if (run.kind === 'crawl' && run.notBefore && Date.parse(run.notBefore) > nowMs) {
      // Backing off after a no-progress tick.
      skipped += 1
      continue
    }

    if (run.kind === 'crawl' && deps.kickCrawl) {
      let kicked: 'accepted' | 'lease_held' | 'busy' | 'loop_detected' | 'failed' = 'failed'
      try {
        kicked = await deps.kickCrawl(run.id)
      } catch {
        kicked = 'failed'
      }
      if (kicked === 'accepted') {
        ticked.push({ kind: run.kind, id: run.id })
        continue
      }
      if (kicked === 'lease_held' || kicked === 'busy' || kicked === 'loop_detected') {
        // busy = global concurrent-tick cap; never bypass it with an inline tick.
        skipped += 1
        continue
      }
      // failed → inline tick (safety net)
    }

    const leaseUntilIso = new Date(
      nowMs + tickLeaseMsForKind(run.kind),
    ).toISOString()

    let claimed = false
    try {
      claimed = await deps.claimRun(run.kind, run.id, leaseUntilIso)
    } catch (err) {
      errors.push({
        kind: run.kind,
        id: run.id,
        error: err instanceof Error ? err.message : 'claim failed',
      })
      continue
    }
    if (!claimed) {
      skipped += 1
      continue
    }

    try {
      let advanced = false
      if (run.kind === 'crawl') {
        advanced = (await deps.tickCrawl(run.id)).advanced
      } else if (run.kind === 'fix') {
        if (!run.userId) {
          skipped += 1
          continue
        }
        advanced = (await deps.tickFix(run.id, run.userId)).advanced
      } else {
        advanced = (await deps.tickE2e(run.id)).advanced
      }
      ticked.push({ kind: run.kind, id: run.id })
      if (advanced) {
        await deps.markProgress(run.kind, run.id, nowIso)
      }
    } catch (err) {
      errors.push({
        kind: run.kind,
        id: run.id,
        error: err instanceof Error ? err.message : 'tick failed',
      })
    } finally {
      // Always clear the lease so a hung/killed sibling cannot inherit delay.
      // HeartbeatDeps may omit releaseRun in unit tests — then no-op.
      if (deps.releaseRun) {
        try {
          await deps.releaseRun(run.kind, run.id)
        } catch {
          /* best-effort */
        }
      }
    }
  }

  return { ticked, failed, flagged, skipped, errors }
}
