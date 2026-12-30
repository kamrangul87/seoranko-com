/**
 * Change Monitoring 3.3 — scheduled recrawl.
 *
 * Called by pg_cron (seoranko-scheduled-recrawl) every 15 minutes, every day.
 * Each call creates the crawls whose next_crawl_at has passed and returns; the
 * minute heartbeat (/api/internal/heartbeat) finds the pages and does the work.
 *
 * Auth: Authorization: Bearer $CRON_SECRET
 * Optional: ?domain=autodun.com to limit to one host (acceptance / ops).
 */

import { NextRequest, NextResponse } from 'next/server'
import { runAsBackgroundDbWork } from '@/lib/supabase/db-egress-background'
import { requireCronSecret } from '@/lib/cron-auth'
import {
  MAX_OPEN_SCHEDULED_RUNS,
  runScheduledRecrawlPass,
} from '@/lib/fix-strategies/findings-ui/crawl/scheduled-recrawl'
import {
  crawlEveryDaysFor,
  dueRecrawlSites,
  loadRecrawlState,
  openScheduledRuns,
  planCrawlSchedule,
  supabaseScheduleStore,
  type RecrawlSite,
} from '@/lib/fix-strategies/findings-ui/crawl/scheduled-recrawl-due'
import { getFindingsStore } from '@/lib/fix-strategies/findings-ui/crawl'

export const dynamic = 'force-dynamic'
/** The call only writes rows; its own budget is SCHEDULER_BUDGET_MS. */
export const maxDuration = 60

export async function GET(req: NextRequest) {
  return runAsBackgroundDbWork('cron', () => handle(req))
}

async function handle(req: NextRequest) {
  const denied = requireCronSecret(req)
  if (denied) return denied

  const domainFilter = req.nextUrl.searchParams.get('domain')
  const store = getFindingsStore()

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    return NextResponse.json(
      { ok: false, error: 'Supabase service role not configured' },
      { status: 500 },
    )
  }

  const nowMs = Date.now()
  const schedule = supabaseScheduleStore()
  let candidates: RecrawlSite[]
  let open: number
  try {
    const state = await loadRecrawlState(nowMs)
    const sites = await planCrawlSchedule(state.sites, state.runs, nowMs, {
      store: schedule,
      everyDaysFor: crawlEveryDaysFor,
    })
    // A named domain is an explicit ops request; its own rules still apply below.
    candidates = domainFilter ? sites : dueRecrawlSites(sites, nowMs)
    open = openScheduledRuns(state.runs)
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    console.error('[scheduled-recrawl]', { error })
    return NextResponse.json({ ok: false, error }, { status: 500 })
  }

  const inputs = candidates.map((s) => {
    const domain = s.domain.replace(/^www\./, '')
    return {
      siteId: s.id,
      userId: s.userId,
      origin: `https://${domain}`,
      detectOnly: false as const,
      nextCrawlAt: s.nextCrawlAt,
      skipReason: s.skipReason,
    }
  })

  const pass = await runScheduledRecrawlPass(inputs, {
    store,
    domainFilter,
    maxNewStarts: Math.max(0, MAX_OPEN_SCHEDULED_RUNS - open),
    schedule,
  })

  return NextResponse.json({
    ok: true,
    domainFilter: domainFilter || null,
    started: pass.started,
    skipped: pass.skipped,
    failed: pass.failed,
    left: pass.left,
    results: pass.processed.map((p) => ({
      siteId: p.siteId,
      origin: p.origin,
      decision: p.decision,
      runId: p.runId ?? null,
      error: p.error ?? null,
    })),
  })
}
