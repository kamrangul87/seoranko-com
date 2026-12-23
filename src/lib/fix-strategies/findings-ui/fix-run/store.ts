/**
 * Persist fix_strategies_runs + run_items (memory for tests, Supabase for prod).
 */

import { createServiceRoleClient } from '@/lib/supabase/service-role'
import type {
  FixRun,
  FixRunItem,
  FixRunItemStatus,
  FixRunPhase,
  FixRunStatus,
  FixRunSummary,
} from './types'
import { computeSummary } from './phases'
import { assertRunTransition, FixRunCasConflictError } from './transitions'

function nowIso() {
  return new Date().toISOString()
}

function newId() {
  return crypto.randomUUID()
}

/** Higher = further along; used so stale ticks cannot regress progress. */
const ITEM_STATUS_RANK: Record<FixRunItemStatus, number> = {
  pending: 0,
  applying: 1,
  committed: 2,
  preview_verified: 3,
  production_verified: 4,
  verified_live: 5,
  noop: 6,
  failed: 6,
}

const PHASE_RANK: Record<FixRunPhase, number> = {
  create_branch: 0,
  apply_next: 1,
  ensure_pr: 2,
  wait_preview: 3,
  verify_preview_next: 4,
  await_approval: 5,
  merge: 6,
  verify_production_next: 7,
  recrawl: 8,
  done: 9,
}

export function pickForwardItemStatus(
  dbStatus: FixRunItemStatus | null | undefined,
  incoming: FixRunItemStatus,
): FixRunItemStatus {
  if (!dbStatus) return incoming
  // Allow explicit failure / noop transitions from any non-terminal verify state.
  if (incoming === 'failed' || incoming === 'noop') return incoming
  if (dbStatus === 'failed' || dbStatus === 'noop') return dbStatus
  return ITEM_STATUS_RANK[incoming] >= ITEM_STATUS_RANK[dbStatus]
    ? incoming
    : dbStatus
}

export function mergeRunForSave(
  incoming: FixRun,
  fresh: Record<string, unknown> | null,
): FixRun {
  if (!fresh) return incoming
  const dbPhase = fresh.phase as FixRunPhase | undefined
  const dbPreview = (fresh.preview_url as string | null) ?? null
  const dbStatus = fresh.status as FixRunStatus | undefined

  const recovering =
    incoming.mergedByCustomer === true ||
    (incoming.mergedAt != null && String(incoming.mergedAt).length > 0)

  let phase = incoming.phase
  if (
    dbPhase &&
    PHASE_RANK[dbPhase] > PHASE_RANK[incoming.phase] &&
    // Allow intentional terminal failure from any phase,
    // but do NOT override forward progress during explicit recovery.
    incoming.status !== 'failed' &&
    !recovering
  ) {
    phase = dbPhase
  }

  const dbCursor = Number(fresh.item_cursor ?? 0)
  const itemCursor = Math.max(incoming.itemCursor, dbCursor)

  // Keep a real preview URL if a stale wait_preview tick tries to clear it.
  const previewUrl =
    incoming.previewUrl ||
    (dbPreview && !/^https?:\/\/(preview\.)?example\.com/i.test(dbPreview)
      ? dbPreview
      : null) ||
    null

  const status =
    (incoming.status as string) === 'failed'
      ? 'failed'
      : // Allow explicit recovery from a historical terminal failure when the
        // run is being resumed (e.g. merged_by_customer) — do not pin 'failed'.
        dbStatus === 'failed' &&
          (incoming.status as string) !== 'failed' &&
          incoming.phase !== 'done' &&
          (incoming.mergedByCustomer === true ||
            (incoming.mergedAt != null && String(incoming.mergedAt).length > 0))
        ? incoming.status
        : dbStatus === 'complete' || dbStatus === 'failed'
          ? dbStatus
          : incoming.status

  return {
    ...incoming,
    phase,
    previewUrl: previewUrl ?? incoming.previewUrl,
    status,
    itemCursor,
  }
}

export type SaveRunOptions = {
  /** Call site label for run_items write logs (e.g. tick:apply_next). */
  caller?: string
}

export type FixRunStore = {
  createRun(input: {
    userId: string
    siteId: string
    findingIds: string[]
    branchName: string
  }): Promise<FixRun>
  getRun(runId: string, userId: string): Promise<FixRun | null>
  saveRun(run: FixRun, opts?: SaveRunOptions): Promise<FixRun>
  /**
   * Claim a pending item for apply (CAS). Returns false if another tick
   * already moved it off pending — caller must not apply.
   */
  claimItemForApply(itemId: string, runId: string): Promise<boolean>
  listActiveForSite(siteId: string, userId: string): Promise<FixRun | null>
}

async function recordOutcomesOnDone(run: FixRun): Promise<void> {
  const { recordOutcomesForFinishedRun } = await import('./outcomes')
  await recordOutcomesForFinishedRun(run)
}

// ── Memory ──────────────────────────────────────────────────────────

const memoryRuns = new Map<string, FixRun>()

/** Memory twin of the webhook's production-deployment write (tests). */
export function recordMemoryProductionDeployment(input: {
  runId: string
  sha: string
  deploymentId: string
}): boolean {
  const r = memoryRuns.get(input.runId)
  if (!r || r.mergeSha !== input.sha) return false
  memoryRuns.set(input.runId, {
    ...r,
    productionDeployment: { id: input.deploymentId, sha: input.sha, readyAt: nowIso() },
  })
  return true
}

export function resetMemoryFixRunStore() {
  memoryRuns.clear()
  useMemory = true
}

let useMemory = false

export function useMemoryFixRunStore() {
  useMemory = true
}

export function createMemoryFixRunStore(): FixRunStore {
  return {
    async createRun({ userId, siteId, findingIds, branchName }) {
      const id = newId()
      const now = nowIso()
      const items: FixRunItem[] = findingIds.map((findingId, position) => ({
        id: newId(),
        runId: id,
        findingId,
        position,
        status: 'pending',
        commitSha: null,
        path: null,
        previewVerifiedAt: null,
        productionVerifiedAt: null,
        failureReason: null,
        createdAt: now,
        updatedAt: now,
      }))
      const run: FixRun = {
        id,
        userId,
        siteId,
        status: 'queued',
        phase: 'create_branch',
        branchName,
        prNumber: null,
        prUrl: null,
        previewUrl: null,
        mergeSha: null,
        approvedAt: null,
        autoMergeAttempted: false,
        autoMergeBlockedReason: null,
        itemCursor: 0,
        errorDetail: null,
        summary: computeSummary(items),
        prevContents: {},
        createdAt: now,
        updatedAt: now,
        items,
      }
      memoryRuns.set(id, run)
      return structuredClone(run)
    },

    async getRun(runId, userId) {
      const r = memoryRuns.get(runId)
      if (!r || r.userId !== userId) return null
      return structuredClone(r)
    },

    async saveRun(run, opts) {
      void opts
      const existing = memoryRuns.get(run.id)
      if (existing) {
        assertRunTransition(run.id, existing.phase, run.phase, {
          mergeSha: run.mergeSha,
          mergedAt: run.mergedAt ?? null,
        })
      }
      const safeCursor = Math.max(
        run.itemCursor,
        existing?.itemCursor ?? 0,
      )
      const next = {
        ...run,
        itemCursor: safeCursor,
        summary: computeSummary(run.items),
        prevContents: run.prevContents || {},
        // Own columns in Supabase — a tick's save never overwrites them.
        productionDeployment: existing?.productionDeployment ?? run.productionDeployment ?? null,
        updatedAt: nowIso(),
      }
      memoryRuns.set(run.id, next)
      if (next.phase === 'done' && existing?.phase !== 'done') {
        await recordOutcomesOnDone(next)
      }
      return structuredClone(next)
    },

    async claimItemForApply(itemId, runId) {
      const run = memoryRuns.get(runId)
      if (!run) return false
      const item = run.items.find((i) => i.id === itemId)
      if (!item || item.status !== 'pending') return false
      item.status = 'applying'
      item.updatedAt = nowIso()
      memoryRuns.set(runId, { ...run, updatedAt: nowIso() })
      return true
    },

    async listActiveForSite(siteId, userId) {
      for (const r of memoryRuns.values()) {
        if (
          r.siteId === siteId &&
          r.userId === userId &&
          r.status !== 'complete' &&
          r.status !== 'failed'
        ) {
          return structuredClone(r)
        }
      }
      return null
    },
  }
}

// ── Supabase ────────────────────────────────────────────────────────

function rowToItem(row: Record<string, unknown>): FixRunItem {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    findingId: String(row.finding_id),
    position: Number(row.position ?? 0),
    status: row.status as FixRunItemStatus,
    commitSha: (row.commit_sha as string | null) ?? null,
    path: (row.path as string | null) ?? null,
    previewVerifiedAt: (row.preview_verified_at as string | null) ?? null,
    productionVerifiedAt: (row.production_verified_at as string | null) ?? null,
    failureReason: (row.failure_reason as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

function rowToRun(
  row: Record<string, unknown>,
  items: FixRunItem[],
): FixRun {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    siteId: String(row.site_id),
    status: row.status as FixRunStatus,
    phase: row.phase as FixRunPhase,
    branchName: (row.branch_name as string | null) ?? null,
    prNumber: row.pr_number == null ? null : Number(row.pr_number),
    prUrl: (row.pr_url as string | null) ?? null,
    previewUrl: (row.preview_url as string | null) ?? null,
    mergeSha: (row.merge_sha as string | null) ?? null,
    mergedByCustomer: Boolean(
      (row as Partial<Record<'merged_by_customer', boolean>>).merged_by_customer ?? false,
    ),
    closedByCustomer: Boolean(
      (row as Partial<Record<'closed_by_customer', boolean>>).closed_by_customer ?? false,
    ),
    mergedAt: (row as Partial<Record<'merged_at', string | null>>).merged_at ?? null,
    approvedAt: (row.approved_at as string | null) ?? null,
    autoMergeAttempted: Boolean(row.auto_merge_attempted),
    autoMergeBlockedReason:
      (row.auto_merge_blocked_reason as string | null) ?? null,
    itemCursor: Number(row.item_cursor ?? 0),
    errorDetail: (row.error_detail as string | null) ?? null,
    summary: (row.summary as FixRunSummary | null) ?? computeSummary(items),
    prevContents:
      ((row.summary as { _prevContents?: Record<string, string> } | null)
        ?._prevContents as Record<string, string> | undefined) || {},
    productionDeployment:
      row.production_deployment_id && row.production_deployment_sha
        ? {
            id: String(row.production_deployment_id),
            sha: String(row.production_deployment_sha),
            readyAt: (row.production_deployment_ready_at as string | null) ?? null,
          }
        : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    items,
  }
}

export function createSupabaseFixRunStore(): FixRunStore {
  return {
    async createRun({ userId, siteId, findingIds, branchName }) {
      const supabase = createServiceRoleClient()
      const { data: runRow, error } = await supabase
        .from('fix_strategies_runs')
        .insert({
          user_id: userId,
          site_id: siteId,
          status: 'queued',
          phase: 'create_branch',
          branch_name: branchName,
        })
        .select('*')
        .single()
      if (error || !runRow) {
        throw new Error(error?.message || 'Failed to create fix run')
      }
      const itemRows = findingIds.map((findingId, position) => ({
        run_id: runRow.id,
        finding_id: findingId,
        position,
        status: 'pending',
      }))
      const { data: items, error: itemErr } = await supabase
        .from('fix_strategies_run_items')
        .insert(itemRows)
        .select('*')
      if (itemErr) {
        throw new Error(itemErr.message)
      }
      return rowToRun(
        runRow as Record<string, unknown>,
        (items || []).map((r) => rowToItem(r as Record<string, unknown>)),
      )
    },

    async getRun(runId, userId) {
      const supabase = createServiceRoleClient()
      const { data: runRow, error } = await supabase
        .from('fix_strategies_runs')
        .select('*')
        .eq('id', runId)
        .eq('user_id', userId)
        .maybeSingle()
      if (error || !runRow) return null
      const { data: items } = await supabase
        .from('fix_strategies_run_items')
        .select('*')
        .eq('run_id', runId)
        .order('position', { ascending: true })
      return rowToRun(
        runRow as Record<string, unknown>,
        (items || []).map((r) => rowToItem(r as Record<string, unknown>)),
      )
    },

    async saveRun(run, opts) {
      const supabase = createServiceRoleClient()
      const caller = opts?.caller || 'saveRun'

      // Reload DB row so a stale in-memory tick cannot regress phase/items
      // (classic race: wait_preview pending save clobbering preview_verified).
      const { data: freshRow } = await supabase
        .from('fix_strategies_runs')
        .select('phase, preview_url, status, item_cursor')
        .eq('id', run.id)
        .eq('user_id', run.userId)
        .maybeSingle()
      const merged = mergeRunForSave(run, freshRow as Record<string, unknown> | null)
      const dbPhase = (freshRow?.phase as FixRunPhase | undefined) ?? null
      // State machine guard: only legal transitions from the phase in the DB.
      if (dbPhase) {
        assertRunTransition(merged.id, dbPhase, merged.phase, {
          mergeSha: merged.mergeSha,
          mergedAt: merged.mergedAt ?? null,
        })
      }

      // Re-read cursor immediately before write — overlapping ticks must not
      // clobber a higher item_cursor with a stale in-memory 0/1.
      const { data: cursorRow } = await supabase
        .from('fix_strategies_runs')
        .select('item_cursor')
        .eq('id', run.id)
        .eq('user_id', run.userId)
        .maybeSingle()
      merged.itemCursor = Math.max(
        merged.itemCursor,
        Number(cursorRow?.item_cursor ?? 0),
      )

      const summary = {
        ...computeSummary(merged.items),
        _prevContents: merged.prevContents || {},
      }
      const runPatch = {
        status: merged.status,
        phase: merged.phase,
        branch_name: merged.branchName,
        pr_number: merged.prNumber,
        pr_url: merged.prUrl,
        preview_url: merged.previewUrl,
        merge_sha: merged.mergeSha,
        merged_by_customer: Boolean(merged.mergedByCustomer ?? false),
        closed_by_customer: Boolean(merged.closedByCustomer ?? false),
        merged_at: merged.mergedAt ?? null,
        approved_at: merged.approvedAt,
        auto_merge_attempted: merged.autoMergeAttempted,
        auto_merge_blocked_reason: merged.autoMergeBlockedReason,
        item_cursor: merged.itemCursor,
        error_detail: merged.errorDetail,
        summary,
        updated_at: nowIso(),
      }
      // Never lower item_cursor (lost-update guard for overlapping ticks).
      // Compare-and-set on the phase read above: a concurrent tick (heartbeat,
      // webhook, browser) that already moved the run makes this write a no-op.
      const attemptUpdate = async (patch: Record<string, unknown>) => {
        let q = supabase
          .from('fix_strategies_runs')
          .update(patch)
          .eq('id', merged.id)
          .eq('user_id', merged.userId)
          .lte('item_cursor', merged.itemCursor)
        if (dbPhase) q = q.eq('phase', dbPhase)
        return q.select('id')
      }

      let { data: bumped, error } = await attemptUpdate(runPatch)
      if (error) {
        const msg = String(error.message || '')
        const looksLikeMissingColumns =
          /column .* does not exist|unknown column|invalid input syntax/i.test(msg)
        if (looksLikeMissingColumns) {
          const fp: Record<string, unknown> = { ...runPatch }
          delete fp['merged_by_customer']
          delete fp['closed_by_customer']
          delete fp['merged_at']
          const retry = await attemptUpdate(fp)
          bumped = retry.data
          error = retry.error
        }
      }
      if (error) throw new Error(String(error.message))
      if (!bumped?.length) {
        const { item_cursor: _drop, ...rest } = runPatch
        void _drop
        const { data: latest } = await supabase
          .from('fix_strategies_runs')
          .select('item_cursor, phase')
          .eq('id', merged.id)
          .maybeSingle()
        const latestPhase = (latest?.phase as FixRunPhase | undefined) ?? null
        if (dbPhase && latestPhase !== dbPhase) {
          console.warn('[fix-run] compare-and-set lost — write dropped', {
            runId: merged.id,
            caller,
            expectedPhase: dbPhase,
            actualPhase: latestPhase,
            attemptedPhase: merged.phase,
          })
          throw new FixRunCasConflictError(merged.id, dbPhase, latestPhase)
        }
        // DB cursor already ahead — still persist other fields, keep DB cursor.
        merged.itemCursor = Math.max(
          merged.itemCursor,
          Number(latest?.item_cursor ?? 0),
        )
        let q2 = supabase
          .from('fix_strategies_runs')
          .update(rest)
          .eq('id', merged.id)
          .eq('user_id', merged.userId)
        if (dbPhase) q2 = q2.eq('phase', dbPhase)
        const { error: e2 } = await q2
        if (e2) throw new Error(e2.message)
      }

      const { data: dbItems } = await supabase
        .from('fix_strategies_run_items')
        .select('id, status, commit_sha, path, preview_verified_at, production_verified_at, failure_reason')
        .eq('run_id', merged.id)

      const dbById = new Map(
        (dbItems || []).map((r) => [String((r as { id: string }).id), r as Record<string, unknown>]),
      )

      for (const item of merged.items) {
        const prev = dbById.get(item.id)
        const nextStatus = pickForwardItemStatus(
          (prev?.status as FixRunItemStatus | undefined) ?? null,
          item.status,
        )
        const nextCommit =
          item.commitSha ?? (prev?.commit_sha as string | null) ?? null
        const nextPath = item.path ?? (prev?.path as string | null) ?? null
        const nextPreviewAt =
          item.previewVerifiedAt ||
          (prev?.preview_verified_at as string | null) ||
          null
        const nextProdAt =
          item.productionVerifiedAt ||
          (prev?.production_verified_at as string | null) ||
          null
        const nextFailure =
          nextStatus === 'failed'
            ? item.failureReason
            : nextStatus === (prev?.status as string)
              ? ((prev?.failure_reason as string | null) ?? item.failureReason)
              : item.failureReason

        const unchanged =
          prev &&
          nextStatus === (prev.status as string) &&
          nextCommit === ((prev.commit_sha as string | null) ?? null) &&
          nextPath === ((prev.path as string | null) ?? null) &&
          nextPreviewAt === ((prev.preview_verified_at as string | null) ?? null) &&
          nextProdAt ===
            ((prev.production_verified_at as string | null) ?? null) &&
          (nextFailure ?? null) ===
            ((prev.failure_reason as string | null) ?? null)

        if (unchanged) {
          item.status = nextStatus
          item.previewVerifiedAt = nextPreviewAt
          item.productionVerifiedAt = nextProdAt
          continue
        }

        console.info('[fix-run] run_items write', {
          caller,
          runId: merged.id,
          itemId: item.id,
          position: item.position,
          from: prev?.status ?? null,
          to: nextStatus,
        })
        const { error: ie } = await supabase
          .from('fix_strategies_run_items')
          .update({
            status: nextStatus,
            commit_sha: nextCommit,
            path: nextPath,
            preview_verified_at: nextPreviewAt,
            production_verified_at: nextProdAt,
            failure_reason: nextFailure,
            updated_at: nowIso(),
          })
          .eq('id', item.id)
        if (ie) throw new Error(ie.message)
        item.status = nextStatus
        item.previewVerifiedAt = nextPreviewAt
        item.productionVerifiedAt = nextProdAt
      }
      const saved = {
        ...merged,
        summary: computeSummary(merged.items),
        updatedAt: nowIso(),
      }
      // Terminal transition → one fix_outcomes row per item (append-only).
      if (saved.phase === 'done' && dbPhase !== 'done') {
        await recordOutcomesOnDone(saved)
      }
      return saved
    },

    async claimItemForApply(itemId, runId) {
      void runId
      const supabase = createServiceRoleClient()
      const { data, error } = await supabase
        .from('fix_strategies_run_items')
        .update({ status: 'applying', updated_at: nowIso() })
        .eq('id', itemId)
        .eq('status', 'pending')
        .select('id')
      if (error) throw new Error(error.message)
      const claimed = Boolean(data?.length)
      console.info('[fix-run] claimItemForApply', {
        itemId,
        claimed,
      })
      return claimed
    },

    async listActiveForSite(siteId, userId) {
      const supabase = createServiceRoleClient()
      const { data: runRow } = await supabase
        .from('fix_strategies_runs')
        .select('*')
        .eq('site_id', siteId)
        .eq('user_id', userId)
        .not('status', 'in', '("complete","failed")')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (!runRow) return null
      return this.getRun(String(runRow.id), userId)
    },
  }
}

export function getFixRunStore(): FixRunStore {
  if (useMemory) return createMemoryFixRunStore()
  return createSupabaseFixRunStore()
}
