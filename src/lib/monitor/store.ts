import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { planLimitsForUser } from '@/lib/stripe/entitlements'
import { asPlatform, type SitePlatform } from '@/lib/site-fix-status'
import type { MonitorPlanLimits } from '@/lib/stripe/plan-limits'
import { createServiceRoleClient } from '@/lib/supabase/service-role'
import { canonicalUrlsEquivalent } from '@/lib/index-diagnosis/canonical-equivalence'
import { isPlaceholderDomain } from '@/lib/placeholder-sites'
import { REMINDER_AFTER_MS } from './constants'
import type { AlertPrefs, AlertStore, OutboxRow } from './alerts'
import type { MonitorStore } from './runner'
import { utcDay } from './schedule'
import type { Incident, MonitorSite } from './types'

type Result<T> = { data: T | null; error: { message: string; code?: string } | null }

/** Every failed query throws: the monitor never mistakes an error for "nothing". */
async function must<T>(what: string, q: PromiseLike<Result<T>>): Promise<T> {
  const { data, error } = await q
  if (error) throw new Error(`${what}: ${error.message}`)
  return data as T
}

/**
 * The site's platform: its connection first, else what the last crawls saw.
 * Only a line of advice depends on it, so a failed read never holds up an alert.
 */
export async function platformOf(db: SupabaseClient, siteId: string): Promise<SitePlatform | null> {
  const [conn, run] = await Promise.all([
    db.from('site_connections').select('cms_type').eq('site_id', siteId).eq('is_active', true).limit(1).maybeSingle(),
    db
      .from('fix_strategies_crawl_runs')
      .select('detected_platform')
      .eq('site_id', siteId)
      .not('detected_platform', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])
  for (const r of [conn, run]) if (r.error) console.error('[site-monitor] platform unreadable', { siteId, error: r.error.message })
  return asPlatform(conn.data?.cms_type as string | null) ?? asPlatform(run.data?.detected_platform as string | null)
}

export function supabaseMonitorStore(db: SupabaseClient = createServiceRoleClient()): MonitorStore {
  return {
    async claimDue(limit, leaseSeconds) {
      return must('monitor_claim_due', db.rpc('monitor_claim_due', { p_limit: limit, p_lease_seconds: leaseSeconds })) as Promise<{
        busy: boolean
        sites: MonitorSite[]
      }>
    },
    async planFor(userId): Promise<MonitorPlanLimits> {
      return (await planLimitsForUser({ userId })).monitor
    },
    async siteOrder(userId) {
      const rows = await must<Array<{ id: string; domain: string; notification_preferences: unknown }>>(
        'connected_sites',
        db
          .from('connected_sites')
          .select('id, domain, notification_preferences!inner(monitoring_enabled)')
          .eq('user_id', userId)
          .eq('notification_preferences.monitoring_enabled', true)
          .order('is_primary', { ascending: false, nullsFirst: false })
          .order('created_at', { ascending: true }),
      )
      return rows.filter((r) => !isPlaceholderDomain(r.domain)).map((r) => r.id)
    },
    async watchedPages(site, homepage, limit) {
      const read = () =>
        must<Array<{ url: string; source: string }>>(
          'monitor_watched_urls',
          db.from('monitor_watched_urls').select('url, source').eq('site_id', site.site_id).order('position').order('url'),
        )
      let rows = await read()
      const chosen = rows.some((r) => r.source === 'owner')
      if (!chosen && rows.length < limit - 1) {
        const top = await must<Array<{ url: string }>>(
          'monitor_top_linked_pages',
          db.rpc('monitor_top_linked_pages', { p_site_id: site.site_id, p_limit: limit * 2 }),
        )
        const extra = top
          .map((t) => t.url)
          .filter((u) => !canonicalUrlsEquivalent(u, homepage) && !rows.some((r) => r.url === u))
          .slice(0, limit - 1 - rows.length)
        if (extra.length) {
          await must(
            'monitor_watched_urls insert',
            db.from('monitor_watched_urls').upsert(
              extra.map((url, i) => ({ site_id: site.site_id, user_id: site.user_id, url, position: rows.length + i + 1 })),
              { onConflict: 'site_id,url', ignoreDuplicates: true },
            ),
          )
          rows = await read()
        }
      }
      return rows.map((r) => r.url).filter((u) => u !== homepage).slice(0, limit - 1)
    },
    async knownSitemaps(siteId) {
      const rows = await must<Array<{ url: string }>>('monitor_known_sitemaps', db.rpc('monitor_known_sitemaps', { p_site_id: siteId }))
      return rows.map((r) => r.url)
    },
    async openIncidents(siteId) {
      return must<Incident[]>('open incidents', db.from('monitor_incidents').select('*').eq('site_id', siteId).is('closed_at', null))
    },
    async openIncident(row) {
      const { error } = await db.from('monitor_incidents').insert(row)
      if (error?.code === '23505') return false
      if (error) throw new Error(`open incident: ${error.message}`)
      return true
    },
    async touchIncidents(ids, at) {
      await must('touch incidents', db.from('monitor_incidents').update({ last_seen_at: at }).in('id', ids))
    },
    async closeIncident(id, resolution, recovery, at) {
      await must(
        'close incident',
        db.from('monitor_incidents').update({ closed_at: at, resolution, recovery }).eq('id', id).is('closed_at', null),
      )
    },
    async saveCheck(row) {
      await must('save check', db.from('monitor_checks').insert(row))
    },
    async saveState(siteId, patch) {
      await must('save state', db.from('monitor_state').update(patch).eq('site_id', siteId))
    },
  }
}

export function supabaseAlertStore(db: SupabaseClient = createServiceRoleClient()): AlertStore {
  return {
    async queueReminders(now) {
      const open = await must<Array<{ id: string; site_id: string; user_id: string; alert_sends: Array<{ kind: string }> }>>(
        'incidents to remind about',
        db
          .from('monitor_incidents')
          .select('id, site_id, user_id, alert_sends(kind)')
          .is('closed_at', null)
          .neq('severity', 'info')
          .lt('confirmed_at', new Date(now - REMINDER_AFTER_MS).toISOString())
          .order('confirmed_at', { ascending: false })
          .limit(500),
      )
      const due = open.filter((i) => !i.alert_sends.some((a) => a.kind === 'reminder'))
      if (!due.length) return
      await must(
        'queue reminders',
        db.from('alert_sends').upsert(
          due.map((i) => ({ incident_id: i.id, site_id: i.site_id, user_id: i.user_id, kind: 'reminder' })),
          { onConflict: 'incident_id,kind', ignoreDuplicates: true },
        ),
      )
    },
    async queued() {
      return must<OutboxRow[]>(
        'alert outbox',
        db
          .from('alert_sends')
          .select('id, kind, site_id, user_id, created_at, reason, incident:monitor_incidents!inner(*)')
          .eq('status', 'queued')
          .order('created_at')
          .limit(500) as unknown as PromiseLike<Result<OutboxRow[]>>,
      )
    },
    async prefs(siteId) {
      const row = await must<(Omit<AlertPrefs, 'domain' | 'platform'> & { connected_sites: { domain: string } }) | null>(
        'notification preferences',
        db
          .from('notification_preferences')
          .select('monitoring_enabled, email_enabled, noncritical_delivery, unsubscribe_token, connected_sites!inner(domain)')
          .eq('site_id', siteId)
          .maybeSingle() as unknown as PromiseLike<Result<Omit<AlertPrefs, 'domain' | 'platform'> & { connected_sites: { domain: string } }>>,
      )
      return row ? { ...row, domain: row.connected_sites.domain, platform: await platformOf(db, siteId) } : null
    },
    async emailOf(userId) {
      const { data, error } = await db.auth.admin.getUserById(userId)
      if (error) throw new Error(`owner address: ${error.message}`)
      return data.user?.email ?? null
    },
    async usage(now) {
      const day = utcDay(now)
      const month = `${day.slice(0, 7)}-01`
      // Raised with every email we send, and by what Resend reports back.
      const told = await must<Array<{ day: string; used_day: number; used_month: number }>>(
        'email quota',
        db.from('email_quota_usage').select('day, used_day, used_month').gte('day', month),
      )
      return {
        day: told.find((t) => t.day === day)?.used_day ?? 0,
        month: Math.max(0, ...told.map((t) => t.used_month)),
      }
    },
    async recordUsage(now, u) {
      await must(
        'record email quota',
        db
          .from('email_quota_usage')
          .upsert({ day: utcDay(now), used_day: u.day, used_month: u.month, updated_at: new Date(now).toISOString() }),
      )
    },
    async markSent(ids, delivery, resendId, at) {
      await must(
        'mark sent',
        db.from('alert_sends').update({ status: 'sent', delivery, resend_id: resendId, sent_at: at, reason: null }).in('id', ids),
      )
    },
    async markUnsent(ids, reason) {
      await must('mark unsent', db.from('alert_sends').update({ status: 'unsent', reason }).in('id', ids))
    },
    async markWaiting(ids, reason) {
      await must('mark waiting', db.from('alert_sends').update({ reason }).in('id', ids))
    },
  }
}
