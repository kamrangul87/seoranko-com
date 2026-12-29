/**
 * Change Monitoring 3.3 — scheduled recrawl.
 *
 * Called by pg_cron (seoranko-scheduled-recrawl) every 15 minutes, every day.
 * Each call takes the sites whose next_crawl_at has passed, a few at a time.
 *
 * Auth: Authorization: Bearer $CRON_SECRET
 * Optional: ?domain=autodun.com to limit to one host (acceptance / ops).
 */

import { NextRequest, NextResponse } from 'next/server'
import { runAsBackgroundDbWork } from '@/lib/supabase/db-egress-background'
import { requireCronSecret } from '@/lib/cron-auth'
import {
  runScheduledRecrawlForSite,
  runScheduledRecrawlPass,
} from '@/lib/fix-strategies/findings-ui/crawl/scheduled-recrawl'
import {
  crawlEveryDaysFor,
  dueRecrawlSites,
  loadRecrawlState,
  planCrawlSchedule,
  supabaseScheduleStore,
  type RecrawlSite,
} from '@/lib/fix-strategies/findings-ui/crawl/scheduled-recrawl-due'
import { getFindingsStore } from '@/lib/fix-strategies/findings-ui/crawl'
import { summarizePartialCoverage } from '@/lib/fix-strategies/findings-ui/crawl/partial-coverage'

export const dynamic = 'force-dynamic'
/** Hobby Fluid Compute ceiling is 300s — drain ticks + whole-site finalize. */
export const maxDuration = 300


export async function GET(req: NextRequest) {
  return runAsBackgroundDbWork('cron', () => handle(req))
}

async function handle(req: NextRequest) {
  const denied = requireCronSecret(req)
  if (denied) return denied

  const domainFilter = req.nextUrl.searchParams.get('domain')
  const continueRunId = req.nextUrl.searchParams.get('continue')
  const store = getFindingsStore()

  // Continue draining a single in-flight scheduled run (chained from a prior tick).
  if (continueRunId) {
    const run = await store.getRun(continueRunId)
    if (!run || run.trigger !== 'scheduled') {
      return NextResponse.json(
        { ok: false, error: 'Scheduled run not found' },
        { status: 404 },
      )
    }
    const result = await runScheduledRecrawlForSite(
      {
        siteId: run.siteId,
        userId: run.userId,
        origin: run.origin,
        detectOnly: run.detectOnly,
      },
      { store, resumeInProgress: true },
    )
    return NextResponse.json({ ok: true, continue: true, result })
  }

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
  try {
    const state = await loadRecrawlState(nowMs)
    const sites = await planCrawlSchedule(state.sites, state.runs, nowMs, {
      store: schedule,
      everyDaysFor: crawlEveryDaysFor,
    })
    // A named domain is an explicit ops request; its own rules still apply below.
    candidates = domainFilter ? sites : dueRecrawlSites(sites, state.runs, nowMs)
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
    maxNewStarts: 2,
    resumeInProgress: true,
    schedule,
  })

  // Optional continue chain (optimisation). Unfinished crawls are also advanced
  // by POST /api/internal/heartbeat via Supabase pg_cron every minute.
  const stillOpen = pass.processed.filter(
    (p) =>
      p.runId &&
      (p.status === 'queued' || p.status === 'running' || !p.finishedAt),
  )
  const continueUrls: string[] = []
  for (const p of stillOpen) {
    const host =
      process.env.VERCEL_URL != null
        ? `https://${process.env.VERCEL_URL}`
        : process.env.NEXT_PUBLIC_SITE_URL || null
    if (!host || !p.runId || !process.env.CRON_SECRET) continue
    const cont = `${host}/api/cron/scheduled-recrawl?continue=${p.runId}`
    continueUrls.push(cont)
    // Fire-and-forget; drainCrawlRunToTerminal already tries hard in-process.
    void fetch(cont, {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    }).catch(() => undefined)
  }

  return NextResponse.json({
    ok: true,
    domainFilter: domainFilter || null,
    started: pass.started,
    skipped: pass.skipped,
    failed: pass.failed,
    continueUrls,
    results: pass.processed.map((p) => {
      const partialCoverage =
        p.isPartial && p.coverageNotes
          ? summarizePartialCoverage(p.coverageNotes, {
              urlsFound: p.urlsFound,
              urlsCrawled: p.urlsCrawled,
            })
          : null
      return {
        siteId: p.siteId,
        origin: p.origin,
        decision: p.decision,
        resumed: p.resumed ?? false,
        runId: p.runId ?? null,
        status: p.status ?? null,
        finishedAt: p.finishedAt ?? null,
        urlsFound: p.urlsFound ?? null,
        urlsDiscovered: p.urlsDiscovered ?? null,
        urlsCrawled: p.urlsCrawled ?? null,
        pagesRendered: p.pagesRendered ?? null,
        pagesRenderFailed: p.pagesRenderFailed ?? null,
        urlCap: p.urlCap ?? null,
        isPartial: p.isPartial ?? null,
        planPageLimitNote:
          p.coverageNotes?.find((n) => n.code === 'plan_page_limit')?.detail ??
          null,
        partialCoverage,
        resolvedCount: p.resolvedCount ?? 0,
        regressedCount: p.regressedCount ?? 0,
        whatChanged: p.whatChanged
          ? {
              summaryLine: p.whatChanged.summaryLine,
              previousRunId: p.whatChanged.previousRunId,
              newCount: p.whatChanged.newFindings.length,
              resolvedCount: p.whatChanged.resolvedFindings.length,
              regressedCount: p.whatChanged.regressedFindings.length,
              stillOpenCount: p.whatChanged.stillOpenCount,
            }
          : null,
        error: p.error ?? null,
      }
    }),
  })
}
