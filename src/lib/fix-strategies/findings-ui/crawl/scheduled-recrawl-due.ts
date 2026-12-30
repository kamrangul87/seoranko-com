/**
 * When each site's next scheduled crawl is due, which sites to crawl now, and
 * the alert when one is due and nothing started it.
 *
 * crawl_schedule.next_crawl_at is the only source: the scheduler starts what
 * is due, the overview shows it, and the alert compares against it. pg_cron
 * calls the recrawl route every 15 minutes, every day.
 */
import * as Sentry from '@sentry/nextjs'
import { nextCheckAt } from '@/lib/monitor/schedule'
import { isPlaceholderDomain, type SiteSkipReason } from '@/lib/placeholder-sites'
import { planLimitsForUser } from '@/lib/stripe/entitlements'
import { createServiceRoleClient } from '@/lib/supabase/service-role'
import type { CrawlRunRecord } from './constants'

const HOUR_MS = 3_600_000
export const SCHEDULED_CRAWL_START_GRACE_MS = HOUR_MS
/** Two scheduled runs are enough to decide; six weeks always covers them. */
const LOOKBACK_MS = 42 * 24 * HOUR_MS

export type RecrawlSite = {
  id: string
  userId: string
  domain: string
  createdAt: string
  nextCrawlAt: string | null
  /** Null = work the date out again (new site, or the plan changed). */
  everyDays: number | null
  skipReason: SiteSkipReason | null
  /** When the schedule row was last written; null without a row. */
  updatedAt: string | null
}
export type ScheduledRunLite = Pick<CrawlRunRecord, 'id' | 'status' | 'createdAt' | 'errorDetail'> & {
  siteId: string
}

export type SchedulePatch = { nextCrawlAt: string | null; everyDays: number | null; skipReason: SiteSkipReason | null }

export type ScheduleStore = {
  save(site: Pick<RecrawlSite, 'id' | 'userId'>, patch: SchedulePatch): Promise<void>
  /** Moves the date only if it is still `from`: two calls never take the same crawl. */
  move(siteId: string, from: string, patch: SchedulePatch): Promise<boolean>
}

/** The site's own time of day, `everyDays` after `fromMs`. */
export function nextCrawlAfter(siteId: string, fromMs: number, everyDays: number): string {
  return nextCheckAt(`crawl:${siteId}`, fromMs, everyDays).toISOString()
}

const newestFirst = (site: RecrawlSite, runs: ScheduledRunLite[]) =>
  runs.filter((r) => r.siteId === site.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))

/**
 * Fills in dates that are missing or were cleared by a plan change, counted
 * from the last scheduled crawl. A date already past means due now.
 * Placeholder domains, plans without scheduled crawls and sites whose crawls
 * are switched off never get one.
 */
export async function planCrawlSchedule(
  sites: RecrawlSite[],
  runs: ScheduledRunLite[],
  nowMs: number,
  deps: { store: ScheduleStore; everyDaysFor: (userId: string) => Promise<number | null> },
): Promise<RecrawlSite[]> {
  const out: RecrawlSite[] = []
  for (const site of sites) {
    if (site.skipReason === 'switched_off') {
      out.push(site)
      continue
    }
    let patch: SchedulePatch
    if (isPlaceholderDomain(site.domain)) {
      if (site.skipReason === 'placeholder_domain') {
        out.push(site)
        continue
      }
      // Once: the stored reason keeps the next calls quiet.
      console.info('[scheduled-recrawl] placeholder domain, never crawled', { siteId: site.id })
      patch = { nextCrawlAt: null, everyDays: null, skipReason: 'placeholder_domain' }
    } else if (site.everyDays == null && site.skipReason !== 'not_in_plan') {
      let everyDays: number | null
      try {
        everyDays = await deps.everyDaysFor(site.userId)
      } catch (err) {
        // The old date, if any, still counts; the next call tries again.
        console.error('[scheduled-recrawl] plan could not be read, schedule not updated', {
          siteId: site.id,
          error: err instanceof Error ? err.message : String(err),
        })
        out.push(site)
        continue
      }
      if (everyDays == null) {
        patch = { nextCrawlAt: null, everyDays: null, skipReason: 'not_in_plan' }
      } else {
        const last = newestFirst(site, runs)[0]?.createdAt ?? site.createdAt
        const next = nextCrawlAfter(site.id, Date.parse(last), everyDays)
        patch = {
          nextCrawlAt: Date.parse(next) < nowMs ? new Date(nowMs).toISOString() : next,
          everyDays,
          skipReason: null,
        }
      }
    } else {
      out.push(site)
      continue
    }
    await deps.store.save(site, patch)
    out.push({ ...site, ...patch, updatedAt: new Date(nowMs).toISOString() })
  }
  return out
}

/** Unfinished runs first, then the sites that have been due the longest. */
export function dueRecrawlSites(sites: RecrawlSite[], runs: ScheduledRunLite[], nowMs: number): RecrawlSite[] {
  return sites
    .map((site) => {
      const last = newestFirst(site, runs)[0]
      return { site, resume: last?.status === 'queued' || last?.status === 'running', due: site.nextCrawlAt ? Date.parse(site.nextCrawlAt) : Infinity }
    })
    .filter((c) => c.site.skipReason !== 'placeholder_domain' && (c.resume || c.due <= nowMs))
    .sort((a, b) => Number(b.resume) - Number(a.resume) || a.due - b.due)
    .map((c) => c.site)
}

/** Sites whose crawl was due over an hour ago and that nothing has picked up. */
export function overdueScheduledCrawls(sites: RecrawlSite[], nowMs: number): RecrawlSite[] {
  return sites.filter((s) => {
    if (isPlaceholderDomain(s.domain) || s.skipReason === 'not_in_plan' || s.skipReason === 'switched_off') return false
    // Without a date, the site has been waiting for one since its row was written.
    const since = Date.parse(s.nextCrawlAt ?? s.updatedAt ?? s.createdAt)
    return nowMs - since > SCHEDULED_CRAWL_START_GRACE_MS
  })
}

/** Days between scheduled crawls, or null when the plan has none. Throws when the plan can't be read. */
export async function crawlEveryDaysFor(userId: string): Promise<number | null> {
  return (await planLimitsForUser({ userId, strict: true })).crawlEveryDays
}

export function supabaseScheduleStore(): ScheduleStore {
  const db = createServiceRoleClient()
  const row = (p: SchedulePatch) => ({
    next_crawl_at: p.nextCrawlAt,
    every_days: p.everyDays,
    skip_reason: p.skipReason,
    updated_at: new Date().toISOString(),
  })
  return {
    async save(site, patch) {
      const { error } = await db
        .from('crawl_schedule')
        .upsert({ site_id: site.id, user_id: site.userId, ...row(patch) }, { onConflict: 'site_id' })
      if (error) throw new Error(`crawl schedule not saved: ${error.message}`)
    },
    async move(siteId, from, patch) {
      const { data, error } = await db
        .from('crawl_schedule')
        .update(row(patch))
        .eq('site_id', siteId)
        .eq('next_crawl_at', from)
        .select('site_id')
      if (error) throw new Error(`crawl schedule not moved: ${error.message}`)
      return (data ?? []).length > 0
    },
  }
}

export async function loadRecrawlState(
  nowMs: number,
): Promise<{ sites: RecrawlSite[]; runs: ScheduledRunLite[] }> {
  const db = createServiceRoleClient()
  const [sites, schedule, runs] = await Promise.all([
    db.from('connected_sites').select('id, user_id, domain, created_at').not('user_id', 'is', null).order('created_at').limit(1000),
    db.from('crawl_schedule').select('site_id, next_crawl_at, every_days, skip_reason, updated_at').limit(1000),
    db
      .from('fix_strategies_crawl_runs')
      .select('id, site_id, status, created_at, error_detail')
      .eq('trigger', 'scheduled')
      .gte('created_at', new Date(nowMs - LOOKBACK_MS).toISOString())
      .order('created_at', { ascending: false })
      .limit(1000),
  ])
  const failed = sites.error ?? schedule.error ?? runs.error
  if (failed) throw new Error(`scheduled crawl state unreadable: ${failed.message}`)
  const rows = new Map((schedule.data ?? []).map((r) => [String(r.site_id), r]))
  return {
    sites: (sites.data ?? []).map((s) => {
      const r = rows.get(String(s.id))
      return {
        id: String(s.id),
        userId: String(s.user_id),
        domain: String(s.domain),
        createdAt: String(s.created_at),
        nextCrawlAt: (r?.next_crawl_at as string | null | undefined) ?? null,
        everyDays: (r?.every_days as number | null | undefined) ?? null,
        skipReason: (r?.skip_reason as SiteSkipReason | null | undefined) ?? null,
        updatedAt: (r?.updated_at as string | null | undefined) ?? null,
      }
    }),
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
  load: (nowMs: number) => Promise<{ sites: RecrawlSite[] }> = loadRecrawlState,
  capture: (msg: string, extra: Record<string, unknown>) => void = (msg, extra) =>
    Sentry.captureMessage(msg, { level: 'error', fingerprint: ['scheduled-crawl-overdue'], extra }),
): Promise<number> {
  if (new Date(nowMs).getUTCMinutes() !== 5) return 0
  const overdue = overdueScheduledCrawls((await load(nowMs)).sites, nowMs)
  if (overdue.length > 0) {
    const extra = {
      sites: overdue.slice(0, 50).map((s) => ({ siteId: s.id, dueAt: s.nextCrawlAt })),
      count: overdue.length,
    }
    console.error('[scheduled-recrawl] due but not started within 1 hour', extra)
    capture(`${overdue.length} scheduled crawl(s) due but not started within 1 hour`, extra)
  }
  return overdue.length
}
