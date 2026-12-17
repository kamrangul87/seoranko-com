/**
 * Latest fix-run item for one finding (owner-scoped). Replaces the retired
 * per-finding fix flow (fix_strategies_fix_flows) on the finding detail page.
 */
import { createServiceRoleClient } from '@/lib/supabase/service-role'

export type LatestFixRunItem = {
  itemId: string
  runId: string
  status: string
  runStatus: string
  runPhase: string
  prUrl: string | null
  prNumber: number | null
  updatedAt: string
}

export async function latestFixRunItemForFinding(input: {
  findingId: string
  userId: string
}): Promise<LatestFixRunItem | null> {
  const sb = createServiceRoleClient()
  const { data, error } = await sb
    .from('fix_strategies_run_items')
    .select(
      'id, run_id, status, updated_at, fix_strategies_runs!inner(user_id, status, phase, pr_url, pr_number)',
    )
    .eq('finding_id', input.findingId)
    .eq('fix_strategies_runs.user_id', input.userId)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) {
    console.error('[fix-run] latestFixRunItemForFinding', {
      findingId: input.findingId,
      error: error.message,
    })
    return null
  }
  if (!data) return null
  const run = (data as Record<string, unknown>).fix_strategies_runs as Record<
    string,
    unknown
  >
  return {
    itemId: String(data.id),
    runId: String(data.run_id),
    status: String(data.status),
    runStatus: String(run?.status ?? ''),
    runPhase: String(run?.phase ?? ''),
    prUrl: (run?.pr_url as string | null) ?? null,
    prNumber: run?.pr_number == null ? null : Number(run.pr_number),
    updatedAt: String(data.updated_at),
  }
}
