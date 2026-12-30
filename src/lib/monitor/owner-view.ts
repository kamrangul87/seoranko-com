/** What the signed-in owner sees and may change. */
import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadReadableView } from '@/lib/crawl-render/readability'
import { planLimitsForUser } from '@/lib/stripe/entitlements'
import type { OwnedSite } from '@/lib/require-site-owner'
import { MANUAL_CHECK_GAP_MS } from './constants'
import { ACCEPTABLE_KINDS, incidentCopy, platformStep, sentence } from './copy'
import { homepageOf } from './runner'
import { platformOf, supabaseMonitorStore } from './store'
import type { Baseline, Incident } from './types'
import type { IncidentView, MonitorView } from './view-types'

export class MonitorInputError extends Error {}

const RECENT = 10

export async function loadMonitorView(db: SupabaseClient, site: OwnedSite): Promise<MonitorView> {
  const [prefs, state, incidents, watched, limits, order, platform] = await Promise.all([
    db.from('notification_preferences').select('monitoring_enabled, email_enabled, noncritical_delivery').eq('site_id', site.id).maybeSingle(),
    db.from('monitor_state').select('next_check_at, confirm_at, last_check_at, last_outcome, baseline_at, baseline->robots').eq('site_id', site.id).maybeSingle(),
    db
      .from('monitor_incidents')
      .select('*, alert_sends(kind, status, reason, sent_at)')
      .eq('site_id', site.id)
      .order('closed_at', { ascending: false, nullsFirst: true })
      .limit(50),
    db.from('monitor_watched_urls').select('url').eq('site_id', site.id).order('position').order('url'),
    planLimitsForUser({ userId: site.user_id }),
    supabaseMonitorStore(db).siteOrder(site.user_id),
    platformOf(db, site.id),
  ])
  for (const r of [prefs, state, incidents, watched]) if (r.error) throw new Error(r.error.message)

  type Row = Incident & { alert_sends: Array<{ kind: string; status: string; reason: string | null; sent_at: string | null }> }
  const rows = (incidents.data ?? []) as Row[]
  const view = (i: Row): IncidentView => {
    const c = incidentCopy(i, site.domain)
    const opened = i.alert_sends.find((a) => a.kind === 'opened')
    return {
      id: i.id,
      severity: i.severity,
      title: sentence(c.title),
      why: c.why,
      next: c.next,
      platformStep: platformStep(i.kind, platform),
      evidence: i.evidence,
      firstSeenAt: i.first_seen_at,
      confirmedAt: i.confirmed_at,
      lastSeenAt: i.last_seen_at,
      closedAt: i.closed_at,
      resolution: i.resolution,
      canAccept: i.closed_at == null && ACCEPTABLE_KINDS.has(i.kind),
      emailedAt: opened?.sent_at ?? null,
      emailNote: opened && opened.status !== 'sent' ? opened.reason : null,
    }
  }
  const s = state.data as {
    next_check_at: string
    confirm_at: string | null
    last_check_at: string | null
    last_outcome: string | null
    baseline_at: string | null
    robots: Baseline['robots'] | null
  } | null
  const inPlan = limits.monitor.sites > order.indexOf(site.id) && order.includes(site.id)
  const homepage = homepageOf(site.domain)
  const watchedPages = ((watched.data ?? []) as Array<{ url: string }>).map((w) => w.url).slice(0, limits.monitor.watchedPages - 1)
  // The alerts must load even when this can't.
  const readable = await loadReadableView(db, site.id, [homepage, ...watchedPages]).catch((err) => {
    console.error('[monitor-view] key pages could not be read', { siteId: site.id, error: String(err) })
    return null
  })
  return {
    enabled: prefs.data?.monitoring_enabled ?? true,
    emails: prefs.data?.email_enabled ?? true,
    delivery: (prefs.data?.noncritical_delivery as 'immediate' | 'digest' | undefined) ?? 'immediate',
    plan: { ...limits.monitor, label: limits.planLabel, included: inPlan },
    lastCheckAt: s?.last_check_at ?? null,
    unreachable: s?.last_outcome === 'unreachable',
    noDns: s?.last_outcome === 'does_not_resolve',
    nextCheckAt: s?.next_check_at ?? null,
    confirming: s?.confirm_at != null,
    watchingSince: s?.baseline_at ?? null,
    aiBlockedByChoice: s?.robots?.ai ?? [],
    open: rows.filter((i) => !i.closed_at).map(view),
    recent: rows.filter((i) => i.closed_at && i.resolution !== 'superseded').slice(0, RECENT).map(view),
    homepage,
    watched: watchedPages,
    readable,
  }
}

/** The owner's own list, one URL or path per entry. The homepage is always watched. */
export function parseWatched(domain: string, lines: string[], max: number): string[] {
  const homepage = homepageOf(domain)
  const bare = (h: string) => h.toLowerCase().replace(/^www\./, '')
  const out: string[] = []
  for (const raw of lines.map((l) => String(l).trim()).filter(Boolean)) {
    let u: URL
    try {
      u = new URL(raw, homepage)
    } catch {
      throw new MonitorInputError(`“${raw.slice(0, 80)}” is not a page address.`)
    }
    if (!/^https?:$/.test(u.protocol) || bare(u.hostname) !== bare(domain) || u.port || u.username) {
      throw new MonitorInputError(`“${raw.slice(0, 80)}” is not a page on ${domain}.`)
    }
    u.hash = ''
    if (u.href.length > 2048) throw new MonitorInputError('One of the addresses is too long.')
    if (u.pathname === '/' && !u.search) continue
    if (!out.includes(u.href)) out.push(u.href)
  }
  if (out.length > max) {
    throw new MonitorInputError(`Your plan watches ${max} page${max === 1 ? '' : 's'} besides the homepage. You listed ${out.length}.`)
  }
  return out
}

export async function savePreferences(
  db: SupabaseClient,
  site: OwnedSite,
  p: { enabled?: unknown; emails?: unknown; delivery?: unknown },
): Promise<void> {
  const row: Record<string, unknown> = { site_id: site.id, user_id: site.user_id, updated_at: new Date().toISOString() }
  if (typeof p.enabled === 'boolean') row.monitoring_enabled = p.enabled
  if (typeof p.emails === 'boolean') row.email_enabled = p.emails
  if (p.delivery === 'immediate' || p.delivery === 'digest') row.noncritical_delivery = p.delivery
  const { error } = await db.from('notification_preferences').upsert(row, { onConflict: 'site_id' })
  if (error) throw new Error(error.message)
}

export async function saveWatched(db: SupabaseClient, site: OwnedSite, lines: string[]): Promise<void> {
  const { monitor } = await planLimitsForUser({ userId: site.user_id })
  const urls = parseWatched(site.domain, lines, monitor.watchedPages - 1)
  if (urls.length) {
    const { error } = await db.from('monitor_watched_urls').upsert(
      urls.map((url, i) => ({ site_id: site.id, user_id: site.user_id, url, position: i + 1, source: 'owner' })),
      { onConflict: 'site_id,url' },
    )
    if (error) throw new Error(error.message)
  }
  // An empty list goes back to the pages with the most internal links.
  const { data, error } = await db.from('monitor_watched_urls').select('url').eq('site_id', site.id)
  if (error) throw new Error(error.message)
  const gone = ((data ?? []) as Array<{ url: string }>).map((r) => r.url).filter((u) => !urls.includes(u))
  for (const url of gone) {
    const del = await db.from('monitor_watched_urls').delete().eq('site_id', site.id).eq('url', url)
    if (del.error) throw new Error(del.error.message)
  }
}

/** The next quarter-hour batch takes the site. */
export async function requestCheck(db: SupabaseClient, site: OwnedSite, now = Date.now()): Promise<void> {
  const { data, error } = await db.from('monitor_state').select('manual_requested_at, confirm_at').eq('site_id', site.id).maybeSingle()
  if (error) throw new Error(error.message)
  const row = data as { manual_requested_at: string | null; confirm_at: string | null } | null
  // A site added minutes ago has no row yet, and its first check is already next.
  if (!row) return
  if (row.confirm_at) throw new MonitorInputError('A second check is already on its way.')
  if (row.manual_requested_at && now - Date.parse(row.manual_requested_at) < MANUAL_CHECK_GAP_MS) {
    throw new MonitorInputError('You asked for a check a few minutes ago. It starts within 15 minutes.')
  }
  const at = new Date(now).toISOString()
  const upd = await db.from('monitor_state').update({ next_check_at: at, manual_requested_at: at }).eq('site_id', site.id)
  if (upd.error) throw new Error(upd.error.message)
}

/** "I meant to do this": close the incident and take the new values as healthy. */
export async function acceptIncident(db: SupabaseClient, site: OwnedSite, incidentId: string, now = Date.now()): Promise<void> {
  const { data, error } = await db
    .from('monitor_incidents')
    .select('*')
    .eq('id', incidentId)
    .eq('site_id', site.id)
    .is('closed_at', null)
    .maybeSingle()
  if (error) throw new Error(error.message)
  const incident = data as Incident | null
  if (!incident || !ACCEPTABLE_KINDS.has(incident.kind)) throw new MonitorInputError('This alert is no longer open.')
  const st = await db.from('monitor_state').select('baseline, lease_until').eq('site_id', site.id).single()
  if (st.error) throw new Error(st.error.message)
  const { baseline, lease_until } = st.data as { baseline: Baseline | null; lease_until: string | null }
  if (lease_until && Date.parse(lease_until) > now) {
    throw new MonitorInputError('A check is running right now. Try again in a few minutes.')
  }
  const upd = await db.from('monitor_state').update({ baseline: forget(baseline, incident) }).eq('site_id', site.id)
  if (upd.error) throw new Error(upd.error.message)
  const close = await db
    .from('monitor_incidents')
    .update({ closed_at: new Date(now).toISOString(), resolution: 'accepted' })
    .eq('id', incident.id)
    .is('closed_at', null)
  if (close.error) throw new Error(close.error.message)
}

/** Without a baseline for the subject, the next check records a new one. */
export function forget(baseline: Baseline | null, incident: Pick<Incident, 'kind' | 'evidence'>): Baseline | null {
  if (!baseline) return null
  const next: Baseline = { ...baseline, pages: { ...baseline.pages }, sitemaps: { ...baseline.sitemaps } }
  if (incident.kind === 'robots-blocks' || incident.kind === 'ai-blocked') delete next.robots
  else {
    const from: Record<string, unknown> = incident.kind.startsWith('sitemap') ? next.sitemaps : next.pages
    for (const e of incident.evidence) delete from[e.url]
  }
  return next
}
