/**
 * Fix-run state machine: the single list of legal phase transitions.
 *
 * Every phase write goes through the store's saveRun, which calls
 * assertRunTransition(dbPhase → newPhase) and writes with a compare-and-set
 * on the phase it read (see store.ts). An illegal transition throws and logs;
 * a lost compare-and-set throws FixRunCasConflictError and writes nothing.
 *
 * Happy path:
 *   create_branch → apply_next → ensure_pr → wait_preview → verify_preview_next
 *   → await_approval → merge → verify_production_next → recrawl → done
 * Any phase may end at `done` (terminal failure / abandon). Production verify
 * may only be entered with evidence of a merge (merge SHA or merged-at); with
 * that evidence it may be entered from any earlier phase (owner merged on
 * GitHub while the run was still waiting).
 */

import type { FixRunPhase } from './types'

export const ALLOWED_RUN_TRANSITIONS: Readonly<
  Record<FixRunPhase, readonly FixRunPhase[]>
> = {
  create_branch: ['apply_next', 'ensure_pr', 'done'],
  apply_next: ['ensure_pr', 'done'],
  ensure_pr: ['wait_preview', 'done'],
  wait_preview: ['verify_preview_next', 'done'],
  verify_preview_next: ['wait_preview', 'await_approval', 'done'],
  // verify_production_next from await_approval: the owner merged on GitHub.
  await_approval: ['merge', 'verify_production_next', 'done'],
  merge: ['await_approval', 'verify_production_next', 'done'],
  verify_production_next: ['recrawl', 'done'],
  recrawl: ['done'],
  // Recovery only: a run that ended before production verify, whose PR the
  // owner later merged, resumes production verification.
  done: ['verify_production_next'],
}

/** Phases that require evidence the PR is merged before they are entered. */
const REQUIRES_MERGE_EVIDENCE: ReadonlySet<FixRunPhase> = new Set([
  'verify_production_next',
  'recrawl',
])

export type TransitionContext = {
  mergeSha?: string | null
  mergedAt?: string | null
}

export class IllegalRunTransitionError extends Error {
  readonly code = 'illegal_run_transition'
  constructor(
    readonly runId: string,
    readonly from: FixRunPhase,
    readonly to: FixRunPhase,
    readonly reason: string,
  ) {
    super(`Illegal fix-run transition ${from} → ${to} (${reason})`)
    this.name = 'IllegalRunTransitionError'
  }
}

export class FixRunCasConflictError extends Error {
  readonly code = 'fix_run_cas_conflict'
  constructor(
    readonly runId: string,
    readonly expectedPhase: FixRunPhase,
    readonly actualPhase: FixRunPhase | null,
  ) {
    super(
      `Fix run ${runId} changed underneath this write (expected phase ${expectedPhase}, found ${actualPhase ?? 'missing'})`,
    )
    this.name = 'FixRunCasConflictError'
  }
}

export function checkRunTransition(
  from: FixRunPhase,
  to: FixRunPhase,
  ctx: TransitionContext = {},
): { ok: true } | { ok: false; reason: string } {
  if (from === to) return { ok: true }
  const allowed = ALLOWED_RUN_TRANSITIONS[from]
  if (!allowed) return { ok: false, reason: `unknown phase ${from}` }
  // Owner merged the PR on GitHub before the run got there (recovery path):
  // production verify may be entered from any phase before it, with a merge.
  const ownerMergeRecovery =
    to === 'verify_production_next' && from !== 'recrawl'
  if (!allowed.includes(to) && !ownerMergeRecovery) {
    return { ok: false, reason: `${to} is not reachable from ${from}` }
  }
  if (REQUIRES_MERGE_EVIDENCE.has(to)) {
    const merged =
      Boolean(ctx.mergeSha && ctx.mergeSha.length > 0) ||
      Boolean(ctx.mergedAt && ctx.mergedAt.length > 0)
    if (!merged) {
      return { ok: false, reason: `${to} requires a merge SHA or merged-at` }
    }
  }
  return { ok: true }
}

export function assertRunTransition(
  runId: string,
  from: FixRunPhase,
  to: FixRunPhase,
  ctx: TransitionContext = {},
): void {
  const res = checkRunTransition(from, to, ctx)
  if (res.ok) {
    if (from !== to) {
      console.info('[fix-run] transition', { runId, from, to })
    }
    return
  }
  console.error('[fix-run] illegal transition', {
    runId,
    from,
    to,
    reason: res.reason,
  })
  throw new IllegalRunTransitionError(runId, from, to, res.reason)
}
