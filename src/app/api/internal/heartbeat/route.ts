/**
 * POST /api/internal/heartbeat
 * Auth: Authorization: Bearer $CRON_SECRET
 *
 * Called every minute by Supabase pg_cron → pg_net. Advances unfinished
 * crawl / fix / e2e runs and fails frozen ones (15m no progress).
 */

import { NextRequest, NextResponse } from 'next/server'
import { runAsBackgroundDbWork } from '@/lib/supabase/db-egress-background'
import { requireCronSecret } from '@/lib/cron-auth'
import {
  createSupabaseHeartbeatDeps,
  runHeartbeat,
} from '@/lib/run-heartbeat'
import { recoverStaleFixReceipts } from '@/lib/fix-strategies/findings-ui/fix-run/recover-stale-prs'
import { reconcileMissingOutcomes } from '@/lib/fix-strategies/findings-ui/fix-run/outcomes'
import { getFindingsStore } from '@/lib/fix-strategies/findings-ui/crawl'
import { recoverFailedRunsWithCheckedPages } from '@/lib/fix-strategies/findings-ui/crawl/page-findings'
import { alertOverdueScheduledCrawls } from '@/lib/fix-strategies/findings-ui/crawl/scheduled-recrawl-due'
import { alertOverdueMonitor } from '@/lib/monitor/run'
import { checkStorageGuard } from '@/lib/fix-strategies/findings-ui/crawl/storage-budget'

export const dynamic = 'force-dynamic'
/**
 * Run next to the database (Supabase eu-west-2, London). From bom1 / iad1
 * every round trip cost ~250 ms (24 Dec: Audit GET 1.0–1.6 s with 0 findings).
 */
export const preferredRegion = 'lhr1'
export const maxDuration = 300


export async function POST(req: NextRequest) {
  const denied = requireCronSecret(req)
  if (denied) return denied
  return runAsBackgroundDbWork('heartbeat', () => heartbeat())
}

async function heartbeat() {
  try {
    const result = await runHeartbeat(createSupabaseHeartbeatDeps())
    let receipts: Awaited<ReturnType<typeof recoverStaleFixReceipts>> | null =
      null
    try {
      receipts = await recoverStaleFixReceipts({ limit: 2 })
    } catch (err) {
      console.error('[internal/heartbeat] recover stale PRs', err)
    }
    let outcomes: Awaited<ReturnType<typeof reconcileMissingOutcomes>> | null = null
    try {
      outcomes = await reconcileMissingOutcomes({ limit: 5 })
    } catch (err) {
      console.error('[internal/heartbeat] reconcile outcomes', err)
    }
    // Runs marked failed although every page was checked → publish their
    // page findings and relabel "Complete with errors" (one per minute).
    let recoveredRuns: string[] = []
    try {
      recoveredRuns = await recoverFailedRunsWithCheckedPages(getFindingsStore(), { limit: 1 })
    } catch (err) {
      console.error('[internal/heartbeat] recover failed runs', err)
    }
    try {
      await alertOverdueScheduledCrawls()
    } catch (err) {
      console.error('[internal/heartbeat] overdue scheduled crawls', err)
    }
    try {
      await alertOverdueMonitor()
    } catch (err) {
      console.error('[internal/heartbeat] overdue site checks', err)
    }
    // Supabase free plan: error + Sentry above 70 % of 500 MB.
    const storage = await checkStorageGuard()
    return NextResponse.json({
      ok: true,
      ...result,
      receiptRecovery: receipts,
      outcomeReconcile: outcomes,
      recoveredRuns,
      storagePct: storage?.pct ?? null,
    })
  } catch (err) {
    console.error('[internal/heartbeat]', err)
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'heartbeat failed',
      },
      { status: 500 },
    )
  }
}

/** Allow GET with the same auth for manual curl checks. */
export async function GET(req: NextRequest) {
  return POST(req)
}
