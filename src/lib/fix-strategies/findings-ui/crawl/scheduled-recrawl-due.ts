/**
 * Which sites still need this week's scheduled crawl, and the alert when one
 * is due and nothing started it.
 *
 * The weekly slot opens Monday 07:00 UTC. pg_cron calls the recrawl route every
 * 15 minutes that day; each call starts a few sites that haven't run yet, so
 * a long list drains instead of the same oldest sites taking every slot.
 */
import * as Sentry from '@sentry/nextjs'
import { createServiceRoleClient } from '@/lib/supabase/service-role'
import type { CrawlRunRecord } from './constants'
import { decideScheduledRecrawl, utcWeekStartMs } from './scheduled-recrawl'

const HOUR_MS = 3_600_000
/** Monday 07:00 UTC. Keep in step with the pg_cron job seoranko-scheduled-recrawl. */
export const WEEKLY_CRAWL_HOUR_UTC = 7
export const SCHEDULED_CRAWL_START_GRACE_MS = HOUR_MS
/** Two scheduled runs are enough to decide; six weeks always covers them. */
const LOOKBACK_MS = 42 * 24 * HOUR_MS

export type RecrawlSite = { id: string; userId: string; domain: string; createdAt: string }
export type ScheduledRunLite = Pick<CrawlRunRecord, 'id' | 'status' | 'createdAt' | 'errorDetail'> & {
  siteId: string
}

export function weeklyCrawlDueMs(nowMs: number): number {
  return utcWeekStartMs(nowMs) + WEEKLY_CRAWL_HOUR_UTC * HOUR_MS
}

function runsFor(site: RecrawlSite, runs: ScheduledRunLite[]): ScheduledRunLite[] {
  return runs
    .filter((r) => r.siteId === site.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Unfinished runs first, then sites waiting longest since their last scheduled crawl. */
export function orderRecrawlCandidates(
  sites: RecrawlSite[],
  runs: ScheduledRunLite[],
  nowMs: number,
): RecrawlSite[] {
  return sites
    .map((site) => {
      const own = runsFor(site, runs)
      const d = decideScheduledRecrawl(own, nowMs)
      const resume = d.action === 'skip' && d.reason === 'in_progress_this_week'
      return { site, resume, wanted: d.action === 'run' || resume, last: own[0]?.createdAt ?? '' }
    })
    .filter((c) => c.wanted)
    .sort((a, b) => Number(b.resume) - Number(a.resume) || a.last.localeCompare(b.last))
    .map((c) => c.site)
}

/** Sites whose weekly crawl was due over an hour ago with no run started. */
export function overdueScheduledCrawls(
  sites: RecrawlSite[],
  runs: ScheduledRunLite[],
  nowMs: number,
): RecrawlSite[] {
  const due = weeklyCrawlDueMs(nowMs)
  if (nowMs < due + SCHEDULED_CRAWL_START_GRACE_MS) return []
  return sites.filter(
    (s) => Date.parse(s.createdAt) <= due && decideScheduledRecrawl(runsFor(s, runs), nowMs).action === 'run',
  )
}

export async function loadRecrawlState(
  nowMs: number,
): Promise<{ sites: RecrawlSite[]; runs: ScheduledRunLite[] }> {
  const db = createServiceRoleClient()
  const [sites, runs] = await Promise.all([
    db.from('connected_sites').select('id, user_id, domain, created_at').order('created_at').limit(1000),
    db
      .from('fix_strategies_crawl_runs')
      .select('id, site_id, status, created_at, error_detail')
      .eq('trigger', 'scheduled')
      .gte('created_at', new Date(nowMs - LOOKBACK_MS).toISOString())
      .order('created_at', { ascending: false })
      .limit(1000),
  ])
  const failed = sites.error ?? runs.error
  if (failed) throw new Error(`scheduled crawl state unreadable: ${failed.message}`)
  return {
    sites: (sites.data ?? []).map((s) => ({
      id: String(s.id),
      userId: String(s.user_id),
      domain: String(s.domain),
      createdAt: String(s.created_at),
    })),
    runs: (runs.data ?? []).map((r) => ({
      id: String(r.id),
      siteId: String(r.site_id),
      status: r.status as ScheduledRunLite['status'],
      createdAt: String(r.created_at),
      errorDetail: (r.error_detail as string | null) ?? null,
    })),
  }
}

/** Heartbeat hook. Runs on the hour's fifth minute, so one overdue crawl is one event an hour. */
export async function alertOverdueScheduledCrawls(
  nowMs: number = Date.now(),
  load: typeof loadRecrawlState = loadRecrawlState,
  capture: (msg: string, extra: Record<string, unknown>) => void = (msg, extra) =>
    Sentry.captureMessage(msg, { level: 'error', fingerprint: ['scheduled-crawl-overdue'], extra }),
): Promise<number> {
  if (new Date(nowMs).getUTCMinutes() !== 5) return 0
  if (nowMs < weeklyCrawlDueMs(nowMs) + SCHEDULED_CRAWL_START_GRACE_MS) return 0
  const { sites, runs } = await load(nowMs)
  const overdue = overdueScheduledCrawls(sites, runs, nowMs)
  if (overdue.length > 0) {
    const extra = {
      dueAt: new Date(weeklyCrawlDueMs(nowMs)).toISOString(),
      siteIds: overdue.map((s) => s.id).slice(0, 50),
      count: overdue.length,
    }
    console.error('[scheduled-recrawl] due but not started within 1 hour', extra)
    capture(`${overdue.length} scheduled crawl(s) due but not started within 1 hour`, extra)
  }
  return overdue.length
}
