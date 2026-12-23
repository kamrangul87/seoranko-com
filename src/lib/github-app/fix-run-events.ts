/**
 * GitHub App webhook → fix-run advancement.
 *
 * pull_request (opened / closed / reopened / synchronize) and deployment_status
 * events are matched to an unfinished fix run by the branch name or merge SHA
 * stored on the run. A match only *triggers* a tick: the tick re-reads the PR
 * and deployment state from GitHub itself, and every phase write goes through
 * the store's transition guard + compare-and-set. The tick lease
 * (claim_run_tick, a compare-and-set in SQL) makes a duplicate delivery a no-op
 * while the first one is running.
 */

export type FixRunEvent =
  | {
      kind: 'pull_request'
      action: string
      repo: string
      branch: string
      prNumber: number | null
      merged: boolean
      mergeSha: string | null
      deliveryId: string | null
    }
  | {
      kind: 'deployment_status'
      state: string
      repo: string
      sha: string
      ref: string | null
      environment: string | null
      deploymentId: string | null
      deliveryId: string | null
    }

const PR_ACTIONS = new Set(['opened', 'closed', 'reopened', 'synchronize'])
const DEPLOY_TERMINAL_STATES = new Set(['success', 'failure', 'error'])

export function parseFixRunEvent(
  event: string,
  payload: Record<string, unknown>,
  deliveryId: string | null = null,
): FixRunEvent | null {
  const repo = String(
    (payload.repository as { full_name?: string } | undefined)?.full_name || '',
  )
  if (event === 'pull_request') {
    const action = String(payload.action || '')
    if (!PR_ACTIONS.has(action)) return null
    const pr = payload.pull_request as
      | {
          number?: number
          merged?: boolean
          merge_commit_sha?: string | null
          head?: { ref?: string }
        }
      | undefined
    const branch = String(pr?.head?.ref || '')
    if (!branch) return null
    return {
      kind: 'pull_request',
      action,
      repo,
      branch,
      prNumber: typeof pr?.number === 'number' ? pr.number : null,
      merged: pr?.merged === true,
      mergeSha: pr?.merged ? (pr.merge_commit_sha ?? null) : null,
      deliveryId,
    }
  }
  if (event === 'deployment_status') {
    const status = payload.deployment_status as { state?: string } | undefined
    const dep = payload.deployment as
      | { id?: number; sha?: string; ref?: string; environment?: string }
      | undefined
    const state = String(status?.state || '')
    if (!DEPLOY_TERMINAL_STATES.has(state)) return null
    const sha = String(dep?.sha || '')
    if (!sha) return null
    return {
      kind: 'deployment_status',
      state,
      repo,
      sha,
      ref: dep?.ref ? String(dep.ref) : null,
      environment: dep?.environment ? String(dep.environment) : null,
      deploymentId: dep?.id != null ? String(dep.id) : null,
      deliveryId,
    }
  }
  return null
}

export type MatchedRun = { id: string; userId: string; phase: string }

export type FixRunEventDeps = {
  /** Unfinished runs (incl. awaiting_approval) whose branch / merge SHA match. */
  findRuns(match: {
    branches: string[]
    mergeShas: string[]
    prNumber: number | null
  }): Promise<MatchedRun[]>
  claim(runId: string): Promise<boolean>
  /**
   * Store a successful Production deployment for the run's merge SHA in its
   * own columns, before the lease check: a tick already holding the lease
   * must not make us drop the deployment id (that dropped event is why 20 and
   * 22 Dec outcomes had no deployment_id). Optional for older tests.
   */
  recordProductionDeployment?(input: {
    runId: string
    sha: string
    deploymentId: string
  }): Promise<boolean>
  release(runId: string): Promise<void>
  tick(runId: string, userId: string): Promise<{ advanced: boolean; detail?: string }>
}

export type FixRunEventResult = {
  matched: string[]
  ticked: Array<{ runId: string; advanced: boolean; detail?: string }>
  leaseBusy: string[]
  errors: Array<{ runId: string; error: string }>
}

export async function handleFixRunEvent(
  ev: FixRunEvent,
  deps: FixRunEventDeps,
): Promise<FixRunEventResult> {
  const match =
    ev.kind === 'pull_request'
      ? {
          branches: [ev.branch],
          mergeShas: ev.mergeSha ? [ev.mergeSha] : [],
          prNumber: ev.prNumber,
        }
      : {
          branches: ev.ref ? [ev.ref] : [],
          mergeShas: [ev.sha],
          prNumber: null,
        }
  const runs = await deps.findRuns(match)
  const result: FixRunEventResult = {
    matched: runs.map((r) => r.id),
    ticked: [],
    leaseBusy: [],
    errors: [],
  }
  if (runs.length === 0) {
    console.info('[github-webhook] event matched no fix run', {
      kind: ev.kind,
      repo: ev.repo,
      deliveryId: ev.deliveryId,
      ...(ev.kind === 'pull_request'
        ? { action: ev.action, branch: ev.branch, prNumber: ev.prNumber }
        : { state: ev.state, sha: ev.sha, ref: ev.ref, environment: ev.environment }),
    })
    return result
  }
  for (const run of runs) {
    if (
      ev.kind === 'deployment_status' &&
      ev.state === 'success' &&
      ev.deploymentId &&
      /^production$/i.test(ev.environment || '') &&
      deps.recordProductionDeployment
    ) {
      try {
        const recorded = await deps.recordProductionDeployment({
          runId: run.id,
          sha: ev.sha,
          deploymentId: ev.deploymentId,
        })
        console.info('[github-webhook] production deployment recorded', {
          runId: run.id,
          sha: ev.sha,
          deploymentId: ev.deploymentId,
          recorded,
        })
      } catch (err) {
        console.error('[github-webhook] record production deployment failed', {
          runId: run.id,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    const claimed = await deps.claim(run.id)
    if (!claimed) {
      console.info('[github-webhook] fix run tick already in progress — event skipped', {
        runId: run.id,
        kind: ev.kind,
        deliveryId: ev.deliveryId,
      })
      result.leaseBusy.push(run.id)
      continue
    }
    try {
      const t = await deps.tick(run.id, run.userId)
      console.info('[github-webhook] fix run ticked', {
        runId: run.id,
        kind: ev.kind,
        deliveryId: ev.deliveryId,
        fromPhase: run.phase,
        advanced: t.advanced,
        detail: t.detail,
      })
      result.ticked.push({ runId: run.id, advanced: t.advanced, detail: t.detail })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[github-webhook] fix run tick failed', {
        runId: run.id,
        kind: ev.kind,
        deliveryId: ev.deliveryId,
        error: msg,
      })
      result.errors.push({ runId: run.id, error: msg })
    } finally {
      await deps.release(run.id).catch(() => undefined)
    }
  }
  return result
}

/** Production deps: service-role queries, SQL lease, the heartbeat's tick. */
export function createSupabaseFixRunEventDeps(): FixRunEventDeps {
  return {
    async findRuns({ branches, mergeShas, prNumber }) {
      const { createServiceRoleClient } = await import('@/lib/supabase/service-role')
      const sb = createServiceRoleClient()
      const out = new Map<string, MatchedRun>()
      const add = (rows: Array<Record<string, unknown>> | null) => {
        for (const r of rows || []) {
          out.set(String(r.id), {
            id: String(r.id),
            userId: String(r.user_id),
            phase: String(r.phase),
          })
        }
      }
      const unfinished = ['queued', 'running', 'merging', 'awaiting_approval']
      if (branches.length) {
        let q = sb
          .from('fix_strategies_runs')
          .select('id, user_id, phase')
          .in('branch_name', branches)
          .in('status', unfinished)
        if (prNumber != null) q = q.eq('pr_number', prNumber)
        const { data } = await q.limit(20)
        add(data as Array<Record<string, unknown>> | null)
      }
      if (mergeShas.length) {
        const { data } = await sb
          .from('fix_strategies_runs')
          .select('id, user_id, phase')
          .in('merge_sha', mergeShas)
          .in('status', unfinished)
          .limit(20)
        add(data as Array<Record<string, unknown>> | null)
      }
      return [...out.values()]
    },
    async recordProductionDeployment({ runId, sha, deploymentId }) {
      const { createServiceRoleClient } = await import('@/lib/supabase/service-role')
      const sb = createServiceRoleClient()
      // Only for this exact merge SHA.
      const { data, error } = await sb
        .from('fix_strategies_runs')
        .update({
          production_deployment_id: deploymentId,
          production_deployment_sha: sha,
          production_deployment_ready_at: new Date().toISOString(),
        })
        .eq('id', runId)
        .eq('merge_sha', sha)
        .select('id')
      if (error) throw new Error(error.message)
      return (data ?? []).length > 0
    },
    async claim(runId) {
      const { claimTickLease } = await import('@/lib/run-heartbeat/claim-tick-lease')
      return claimTickLease('fix', runId)
    },
    async release(runId) {
      const { releaseTickLease } = await import('@/lib/run-heartbeat/release-tick-lease')
      await releaseTickLease('fix', runId)
    },
    async tick(runId, userId) {
      const { createSupabaseHeartbeatDeps } = await import('@/lib/run-heartbeat/supabase-deps')
      const hb = createSupabaseHeartbeatDeps()
      const r = await hb.tickFix(runId, userId)
      if (r.advanced) {
        await hb.markProgress('fix', runId, new Date().toISOString())
      }
      return r
    },
  }
}
