/**
 * fix_outcomes ledger (append-only, one row per run item terminal state).
 *
 * Replaces the repo-file ledger (FIX_VERIFY_OUTCOME_RECORD.md), which a
 * read-only serverless bundle could never persist to.
 *
 * Evidence is live and deterministic: "before" is the production URL fetched
 * just before the fix was committed, "after" is the production URL fetched
 * after the merge deployed. Both run the same registry postcondition
 * (verifyRegisteredTransform) and store request URL, HTTP status, body
 * SHA-256, the assertion result and the fetch time. A 200 from GitHub or
 * Vercel is never recorded as verification.
 */

import { createHash } from 'node:crypto'
import type { PersistedFindingRow } from '../crawl/constants'
import { dossierSlugForTopic } from '../topic-registry'
import type { FixRun, FixRunItem } from './types'
import type { RecrawlSourceCheck } from './recrawl'

/** Keys in run.prevContents (persisted in summary._prevContents). */
export const OUTCOME_KEYS = {
  before: (itemId: string) => `__before:${itemId}`,
  after: (itemId: string) => `__after:${itemId}`,
  productionDeploymentId: '__productionDeploymentId',
  recrawlRunId: '__recrawlRunId',
  recrawlStartedAt: '__recrawlStartedAt',
  recrawlResult: '__recrawlResult',
} as const

export type LiveEvidence = {
  url: string
  status: number | null
  bodySha256: string | null
  /** Postcondition assertion on this response. */
  postconditionMet: boolean
  detail: string
  fetchedAt: string
}

export function buildLiveEvidence(input: {
  url: string
  status: number | null | undefined
  body: string | null | undefined
  postconditionMet: boolean
  detail: string
  fetchedAt: string
}): LiveEvidence {
  return {
    url: input.url,
    status: input.status ?? null,
    bodySha256:
      typeof input.body === 'string'
        ? createHash('sha256').update(input.body).digest('hex')
        : null,
    postconditionMet: input.postconditionMet,
    detail: input.detail.slice(0, 2000),
    fetchedAt: input.fetchedAt,
  }
}

export function readEvidence(
  run: FixRun,
  key: string,
): LiveEvidence | null {
  const raw = run.prevContents?.[key]
  if (!raw) return null
  try {
    return JSON.parse(raw) as LiveEvidence
  } catch {
    return null
  }
}

export function writeEvidence(run: FixRun, key: string, ev: LiveEvidence) {
  run.prevContents = { ...run.prevContents, [key]: JSON.stringify(ev) }
}

export type RecrawlResult = {
  crawlRunId: string | null
  crawlStatus: string
  /** Per finding: was it observed again by the recrawl? */
  findingObserved: Record<string, boolean>
  /**
   * Per finding: did the recrawl re-read the finding's evidence source (its
   * page, robots.txt or the sitemap)? Absent on results recorded before the
   * per-finding rule; those fall back to requiring a `complete` crawl.
   */
  sourceCheck?: Record<string, RecrawlSourceCheck>
  finishedAt: string | null
  detail: string
}

/** Crawl statuses whose per-page results can confirm a fix. */
const CONFIRMABLE_CRAWL_STATUSES = new Set(['complete', 'partial'])

export const OUTCOME_TERMINAL_STEPS = [
  'recrawl_confirmed',
  'recrawl_not_confirmed',
  'apply_failed',
  'noop',
  'preview_verify_failed',
  'production_verify_failed',
  'merge_blocked',
  'abandoned',
  // Would have been recrawl_confirmed, but the proof is incomplete (no live
  // after-evidence, no deployment ID or no recrawl result). Never "verified".
  'evidence_incomplete',
] as const
export type OutcomeTerminalStep = (typeof OUTCOME_TERMINAL_STEPS)[number]

/** The only terminal step that counts as "verified". */
export const VERIFIED_TERMINAL_STEP: OutcomeTerminalStep = 'recrawl_confirmed'

/**
 * Terminal step + machine-readable reason for one item of a finished run.
 * Pure — the unit tests pin every branch.
 */
export function classifyItemOutcome(
  run: FixRun,
  item: FixRunItem,
  recrawl: RecrawlResult | null,
): { step: OutcomeTerminalStep; reason: string } {
  if (item.status === 'verified_live' || item.status === 'production_verified') {
    if (!recrawl) {
      return { step: 'recrawl_not_confirmed', reason: 'recrawl_not_run' }
    }
    const sc = recrawl.sourceCheck?.[item.findingId]
    // Legacy results (no per-finding source check): crawl must be complete.
    const statusOk = sc
      ? CONFIRMABLE_CRAWL_STATUSES.has(recrawl.crawlStatus)
      : recrawl.crawlStatus === 'complete'
    if (!statusOk) {
      return {
        step: 'recrawl_not_confirmed',
        reason: `recrawl_${recrawl.crawlStatus}`,
      }
    }
    const observed = recrawl.findingObserved[item.findingId]
    if (observed === true) {
      return { step: 'recrawl_not_confirmed', reason: 'finding_still_detected' }
    }
    if (observed !== false) {
      return { step: 'recrawl_not_confirmed', reason: 'finding_not_checked' }
    }
    // Not re-observed only counts if the recrawl actually re-read the
    // finding's evidence source (a page it never fetched proves nothing).
    if (sc && !sc.refetched) {
      return { step: 'recrawl_not_confirmed', reason: `${sc.source}_not_refetched` }
    }
    return { step: 'recrawl_confirmed', reason: 'finding_absent_after_recrawl' }
  }
  if (item.status === 'noop') {
    return { step: 'noop', reason: item.failureReason || 'transform_made_no_change' }
  }
  if (item.status === 'failed') {
    const why = item.failureReason || 'unknown_failure'
    if (item.previewVerifiedAt && (run.mergeSha || run.mergedAt)) {
      return { step: 'production_verify_failed', reason: why }
    }
    if (item.commitSha) {
      return { step: 'preview_verify_failed', reason: why }
    }
    return { step: 'apply_failed', reason: why }
  }
  // Item never reached a terminal item state but the run ended.
  if (run.closedByCustomer) {
    return { step: 'abandoned', reason: 'pr_closed_by_owner' }
  }
  if (item.status === 'preview_verified' && run.autoMergeBlockedReason) {
    return {
      step: 'merge_blocked',
      reason: `awaiting_owner_merge: ${run.autoMergeBlockedReason}`,
    }
  }
  return {
    step: 'abandoned',
    reason: run.errorDetail || `run_ended_at_item_status_${item.status}`,
  }
}

export type FixOutcomeRow = {
  run_id: string
  run_item_id: string
  finding_id: string | null
  site_id: string
  user_id: string
  finding_code: string
  dossier_version: string | null
  terminal_step: OutcomeTerminalStep
  reason: string
  pr_url: string | null
  pr_number: number | null
  merge_sha: string | null
  deployment_id: string | null
  production_verified_at: string | null
  before_evidence: Record<string, unknown> | null
  after_evidence: Record<string, unknown> | null
  recrawl_result: Record<string, unknown> | null
}

export function findingCode(f: PersistedFindingRow | undefined): string {
  if (!f) return 'unknown'
  return `${f.topicId}/${f.kind}`
}

/** Dossier slug pinned to the deployed commit (the dossier text in git). */
export function dossierVersion(
  f: PersistedFindingRow | undefined,
  commitSha = process.env.VERCEL_GIT_COMMIT_SHA,
): string | null {
  if (!f) return null
  const slug = dossierSlugForTopic(f.topicId)
  if (!slug) return null
  return commitSha ? `${slug}@${commitSha.slice(0, 12)}` : slug
}

/**
 * What a verified outcome is missing, as stable field names. Empty = complete.
 *
 * A verified outcome must carry:
 * - after_evidence from the live production fetch: URL, HTTP 2xx status, the
 *   asserted value (postconditionMet === true with its detail), body SHA-256
 *   and fetch time;
 * - deployment_id of the production deployment that served it;
 * - recrawl_result from a finished recrawl (complete or partial) that re-read
 *   the finding's evidence source and did not re-observe the finding (legacy
 *   results without the per-finding source check need a complete crawl).
 */
export function missingVerifiedEvidence(
  row: Pick<FixOutcomeRow, 'after_evidence' | 'deployment_id' | 'recrawl_result'>,
): string[] {
  const missing: string[] = []
  const a = row.after_evidence as Partial<LiveEvidence> | null
  if (!a) {
    missing.push('after_evidence')
  } else {
    if (typeof a.url !== 'string' || !a.url.trim()) missing.push('after_evidence.url')
    if (typeof a.status !== 'number' || a.status < 200 || a.status > 299) {
      missing.push('after_evidence.status')
    }
    if (a.postconditionMet !== true || typeof a.detail !== 'string' || !a.detail.trim()) {
      missing.push('after_evidence.value')
    }
    if (typeof a.bodySha256 !== 'string' || !/^[0-9a-f]{64}$/.test(a.bodySha256)) {
      missing.push('after_evidence.bodySha256')
    }
    if (typeof a.fetchedAt !== 'string' || !Number.isFinite(Date.parse(a.fetchedAt))) {
      missing.push('after_evidence.fetchedAt')
    }
  }
  if (typeof row.deployment_id !== 'string' || !row.deployment_id.trim()) {
    missing.push('deployment_id')
  }
  const r = row.recrawl_result as Record<string, unknown> | null
  if (!r) {
    missing.push('recrawl_result')
  } else {
    const perFinding = r.sourceRefetched !== undefined && r.sourceRefetched !== null
    const confirmed =
      Boolean(r.crawlRunId) &&
      r.findingObserved === false &&
      (perFinding
        ? r.sourceRefetched === true &&
          CONFIRMABLE_CRAWL_STATUSES.has(String(r.crawlStatus))
        : r.crawlStatus === 'complete')
    if (!confirmed) missing.push('recrawl_result.confirmed')
  }
  return missing
}

/**
 * Completeness rule: a row may only be written as verified (recrawl_confirmed)
 * when missingVerifiedEvidence is empty. Otherwise it becomes the non-verified
 * terminal step `evidence_incomplete` with the missing fields as the reason.
 * Pure; the DB has a matching CHECK constraint as a backstop.
 */
export function enforceOutcomeCompleteness(row: FixOutcomeRow): FixOutcomeRow {
  if (row.terminal_step !== VERIFIED_TERMINAL_STEP) return row
  const missing = missingVerifiedEvidence(row)
  if (missing.length === 0) return row
  console.warn('[fix-run] verified outcome downgraded — evidence incomplete', {
    runId: row.run_id,
    flowId: row.run_item_id,
    missing,
  })
  return {
    ...row,
    terminal_step: 'evidence_incomplete',
    reason: `missing_evidence:${missing.join(',')}`,
  }
}

export function buildOutcomeRows(
  run: FixRun,
  findings: Map<string, PersistedFindingRow>,
  recrawl: RecrawlResult | null,
): FixOutcomeRow[] {
  const deploymentId =
    run.prevContents?.[OUTCOME_KEYS.productionDeploymentId] || null
  return run.items.map((item) => {
    const f = findings.get(item.findingId)
    const { step, reason } = classifyItemOutcome(run, item, recrawl)
    const before = readEvidence(run, OUTCOME_KEYS.before(item.id))
    const after = readEvidence(run, OUTCOME_KEYS.after(item.id))
    return enforceOutcomeCompleteness({
      run_id: run.id,
      run_item_id: item.id,
      finding_id: item.findingId,
      site_id: run.siteId,
      user_id: run.userId,
      finding_code: findingCode(f),
      dossier_version: dossierVersion(f),
      terminal_step: step,
      reason,
      pr_url: run.prUrl,
      pr_number: run.prNumber,
      merge_sha: run.mergeSha,
      deployment_id: deploymentId,
      production_verified_at: item.productionVerifiedAt,
      before_evidence: before
        ? {
            ...before,
            detectedAt: f?.firstSeenAt ?? null,
            detectorVerdict: f?.verdict ?? null,
            detectorDetail: f?.detail ?? null,
          }
        : f
          ? {
              url: f.pageUrl,
              detectedAt: f.firstSeenAt ?? null,
              detectorVerdict: f.verdict,
              detectorDetail: f.detail ?? null,
              note: 'no pre-fix live fetch recorded for this item',
            }
          : null,
      after_evidence: after ? { ...after } : null,
      recrawl_result: recrawl
        ? {
            crawlRunId: recrawl.crawlRunId,
            crawlStatus: recrawl.crawlStatus,
            findingObserved: recrawl.findingObserved[item.findingId] ?? null,
            ...(recrawl.sourceCheck?.[item.findingId]
              ? {
                  evidenceSource: recrawl.sourceCheck[item.findingId].source,
                  sourceUrl: recrawl.sourceCheck[item.findingId].sourceUrl,
                  sourceRefetched: recrawl.sourceCheck[item.findingId].refetched,
                  sourceHttpStatus: recrawl.sourceCheck[item.findingId].httpStatus,
                  sourceDetail: recrawl.sourceCheck[item.findingId].detail,
                }
              : {}),
            finishedAt: recrawl.finishedAt,
            detail: recrawl.detail,
          }
        : null,
    })
  })
}

export type OutcomeSink = (rows: FixOutcomeRow[]) => Promise<{
  inserted: number
  skipped: number
}>

/**
 * Service-role insert. ON CONFLICT (run_item_id) DO NOTHING — compare-and-set,
 * so a duplicate terminal event never writes a second row.
 */
export const supabaseOutcomeSink: OutcomeSink = async (rows) => {
  if (rows.length === 0) return { inserted: 0, skipped: 0 }
  const { createServiceRoleClient } = await import('@/lib/supabase/service-role')
  const sb = createServiceRoleClient()
  const { data, error } = await sb
    .from('fix_outcomes')
    .upsert(rows, { onConflict: 'run_item_id', ignoreDuplicates: true })
    .select('run_item_id')
  if (error) throw new Error(`fix_outcomes insert failed: ${error.message}`)
  const inserted = data?.length ?? 0
  return { inserted, skipped: rows.length - inserted }
}

/** In-memory ledger used under vitest (same ON CONFLICT DO NOTHING rule). */
export const memoryOutcomeRows: FixOutcomeRow[] = []
export const memoryOutcomeSink: OutcomeSink = async (rows) => {
  let inserted = 0
  for (const r of rows) {
    if (memoryOutcomeRows.some((x) => x.run_item_id === r.run_item_id)) continue
    memoryOutcomeRows.push(r)
    inserted += 1
  }
  return { inserted, skipped: rows.length - inserted }
}

let sinkOverride: OutcomeSink | null = null
/** Tests: capture rows instead of writing to Supabase. */
export function setOutcomeSinkForTests(sink: OutcomeSink | null) {
  sinkOverride = sink
}

function activeSink(): OutcomeSink {
  if (sinkOverride) return sinkOverride
  if (process.env.VITEST) return memoryOutcomeSink
  return supabaseOutcomeSink
}

export async function recordRunOutcomes(
  run: FixRun,
  findings: Map<string, PersistedFindingRow>,
  recrawl: RecrawlResult | null,
): Promise<{ inserted: number; skipped: number }> {
  const rows = buildOutcomeRows(run, findings, recrawl)
  const res = await activeSink()(rows)
  for (const r of rows) {
    console.info('[fix-run] outcome', {
      runId: r.run_id,
      flowId: r.run_item_id,
      findingId: r.finding_id,
      terminalStep: r.terminal_step,
      reason: r.reason,
    })
  }
  if (res.skipped > 0) {
    console.info('[fix-run] outcome already recorded (duplicate terminal event)', {
      runId: run.id,
      skipped: res.skipped,
    })
  }
  return res
}

export function recrawlResultFromRun(run: FixRun): RecrawlResult | null {
  const raw = run.prevContents?.[OUTCOME_KEYS.recrawlResult]
  if (!raw) return null
  try {
    return JSON.parse(raw) as RecrawlResult
  } catch {
    return null
  }
}

/**
 * Called by the store on every save that moves a run into `done` (tick,
 * watchdog, recovery, closed PR). Never throws: a failed write is logged and
 * re-attempted by the heartbeat reconciler (reconcileMissingOutcomes).
 */
export async function recordOutcomesForFinishedRun(run: FixRun): Promise<void> {
  try {
    const { getFindingsStore } = await import('../crawl/store')
    const store = getFindingsStore()
    const findings = new Map<string, PersistedFindingRow>()
    for (const item of run.items) {
      const f = await store.getFinding(item.findingId)
      if (f) findings.set(item.findingId, f)
    }
    await recordRunOutcomes(run, findings, recrawlResultFromRun(run))
  } catch (err) {
    console.error('[fix-run] outcome write failed — reconciler will retry', {
      runId: run.id,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/** Runs finished before the ledger existed are not backfilled. */
export const OUTCOMES_LEDGER_START = '2026-12-16T00:00:00Z'

/**
 * Heartbeat reconciler: any finished run (since the ledger started) with
 * fewer fix_outcomes rows than items gets its outcomes written again.
 * Idempotent: inserts are ON CONFLICT (run_item_id) DO NOTHING.
 */
export async function reconcileMissingOutcomes(
  opts: { limit?: number } = {},
): Promise<{ checked: number; repaired: string[] }> {
  const limit = opts.limit ?? 5
  const { createServiceRoleClient } = await import('@/lib/supabase/service-role')
  const { getFixRunStore } = await import('./store')
  const sb = createServiceRoleClient()
  const { data: runs, error } = await sb
    .from('fix_strategies_runs')
    .select('id, user_id')
    .eq('phase', 'done')
    .gte('updated_at', OUTCOMES_LEDGER_START)
    .order('updated_at', { ascending: false })
    .limit(50)
  if (error) throw new Error(error.message)
  const repaired: string[] = []
  let checked = 0
  for (const r of runs || []) {
    if (repaired.length >= limit) break
    checked += 1
    const runId = String(r.id)
    const [{ count: itemCount }, { count: outcomeCount }] = await Promise.all([
      sb.from('fix_strategies_run_items').select('id', { count: 'exact', head: true }).eq('run_id', runId),
      sb.from('fix_outcomes').select('id', { count: 'exact', head: true }).eq('run_id', runId),
    ])
    if ((outcomeCount ?? 0) >= (itemCount ?? 0)) continue
    const run = await getFixRunStore().getRun(runId, String(r.user_id))
    if (!run) continue
    console.warn('[fix-run] reconciling missing outcomes', {
      runId,
      items: itemCount,
      outcomes: outcomeCount,
    })
    await recordOutcomesForFinishedRun(run)
    repaired.push(runId)
  }
  return { checked, repaired }
}
