/** An in-memory site, database and mailbox for the monitor's tests. */
import type { SafeFetchResult } from '@/lib/fix-strategies/findings-ui/crawl/safe-crawl-fetch'
import type { MonitorPlanLimits } from '@/lib/stripe/plan-limits'
import { flushAlerts, type AlertPrefs, type AlertStore, type Mail, type OutboxRow, type SendResult, type Usage } from './alerts'
import { REMINDER_AFTER_MS } from './constants'
import { runBatch, type MonitorStore } from './runner'
import type { Incident, MonitorSite, SiteValues, TlsValue } from './types'

export const DOMAIN = 'shop.seoranko-demo.com'
export const HOME = `https://${DOMAIN}/`
export const PRICING = `${HOME}pricing`
export const SITEMAP = `${HOME}sitemap.xml`
const SITE = '10000000-0000-0000-0000-000000000001'
const USER = '00000000-0000-0000-0000-000000000001'
const MIN = 60_000
export const DAY = 86_400_000

export type Reply = { status?: number; body?: string; headers?: Record<string, string>; to?: string; fail?: string }

export const html = (head = '', body = 'Hello') => `<!doctype html><html><head><title>x</title>${head}</head><body>${body}</body></html>`
export const sitemapOf = (n: number) =>
  `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${Array.from({ length: n }, (_, i) => `<url><loc>${HOME}p${i}</loc></url>`).join('')}</urlset>`

export function world(opts: { plan?: MonitorPlanLimits; watched?: string[]; start?: string } = {}) {
  let now = Date.parse(opts.start ?? '2026-03-02T09:00:00Z')
  const pages: Record<string, Reply> = {
    [HOME]: { body: html() },
    [PRICING]: { body: html() },
    [`${HOME}robots.txt`]: { body: `User-agent: *\nDisallow: /private\nSitemap: ${SITEMAP}\n`, headers: { 'content-type': 'text/plain' } },
    [SITEMAP]: { body: sitemapOf(20), headers: { 'content-type': 'application/xml' } },
  }
  const state = {
    site_id: SITE,
    user_id: USER,
    domain: DOMAIN,
    next_check_at: new Date(now).toISOString(),
    confirm_at: null,
    confirm_attempts: 0,
    pending: [],
    baseline: null,
    baseline_at: null,
    unreachable_days: 0,
    last_unreachable_day: null,
  } as MonitorSite & Record<string, unknown>
  const incidents: Incident[] = []
  const outbox: Array<OutboxRow & { status: string; delivery?: string; resend_id?: string }> = []
  const checks: Array<{ kind: string; outcome: string; requests: number; values: SiteValues }> = []
  const mails: Mail[] = []
  const warnings: string[] = []
  const errors: string[] = []
  const prefs: AlertPrefs = {
    domain: DOMAIN,
    monitoring_enabled: true,
    email_enabled: true,
    noncritical_delivery: 'immediate',
    unsubscribe_token: '30000000-0000-0000-0000-000000000001',
    platform: null,
  }
  const usage: Usage = { day: 0, month: 0 }
  const w = {
    pages,
    state,
    incidents,
    outbox,
    checks,
    mails,
    warnings,
    errors,
    prefs,
    usage,
    order: [SITE],
    email: 'owner@seoranko-demo.com',
    resolves: true,
    tls: { host: DOMAIN, validTo: new Date(now + 300 * DAY).toISOString() } as TlsValue,
    plan: opts.plan ?? { sites: 50, everyDays: 1, watchedPages: 10 },
    planError: null as Error | null,
    sendResult: null as SendResult | null,
    now: () => now,
    advance(ms: number) {
      now += ms
    },
    /** One pg_cron call. */
    async tick() {
      const batch = await runBatch({ store, fetchUrl, readTls: async () => w.tls, sleep: async () => undefined, now: () => now, resolves: async () => w.resolves, onError: (m) => errors.push(m) })
      const alerts = await flushAlerts({
        store: alertStore,
        now: () => now,
        appUrl: 'https://app.example',
        warn: (m) => warnings.push(m),
        async send(mail) {
          if (w.sendResult) return w.sendResult
          mails.push(mail)
          return { ok: true, id: `re_${mails.length}`, used: {} }
        },
      })
      return { ...batch, alerts }
    },
    /** Quarter-hour calls until `ms` have passed. */
    async run(ms: number) {
      const end = now + ms
      while (now < end) {
        await w.tick()
        now += 15 * MIN
      }
    },
    /** The daily check, and the confirmation if it asks for one. */
    async day() {
      now = Math.max(now, Date.parse(state.next_check_at))
      await w.tick()
      now += 15 * MIN
      await w.tick()
    },
    open: () => incidents.filter((i) => !i.closed_at),
  }

  async function fetchUrl(url: string): Promise<SafeFetchResult> {
    const hops = [url]
    let r = pages[url]
    while (r?.to) {
      hops.push(r.to)
      r = pages[r.to]
    }
    if (r?.fail) return { ok: false, error: r.fail, url, redirectHops: hops }
    return {
      ok: true,
      status: r ? (r.status ?? 200) : 404,
      url,
      finalUrl: hops[hops.length - 1],
      text: r?.body ?? '',
      headers: new Headers(r?.headers ?? { 'content-type': 'text/html' }),
      redirectHops: hops,
    }
  }

  const queue = (incident: Incident, kind: OutboxRow['kind']) => {
    if (outbox.some((r) => r.incident.id === incident.id && r.kind === kind)) return
    outbox.push({ id: outbox.length + 1, kind, site_id: SITE, user_id: USER, created_at: new Date(now).toISOString(), reason: null, incident, status: 'queued' })
  }

  const store: MonitorStore = {
    async claimDue() {
      const due = Date.parse(state.next_check_at) <= now || (state.confirm_at != null && Date.parse(state.confirm_at) <= now)
      return { busy: false, sites: due && prefs.monitoring_enabled ? [structuredClone(state)] : [] }
    },
    async planFor() {
      if (w.planError) throw w.planError
      return w.plan
    },
    siteOrder: async () => w.order,
    watchedPages: async (_s, _h, limit) => (opts.watched ?? [PRICING]).slice(0, limit - 1),
    knownSitemaps: async () => [],
    openIncidents: async () => w.open(),
    async openIncident(row) {
      if (w.open().some((i) => i.kind === row.kind && i.subject === row.subject)) return false
      const incident: Incident = { ...row, id: `inc-${incidents.length + 1}`, closed_at: null, resolution: null, recovery: null }
      incidents.push(incident)
      queue(incident, 'opened')
      return true
    },
    async touchIncidents(ids, at) {
      for (const i of incidents) if (ids.includes(i.id)) i.last_seen_at = at
    },
    async closeIncident(id, resolution, recovery, at) {
      const i = incidents.find((x) => x.id === id)!
      Object.assign(i, { closed_at: at, resolution, recovery })
      if (resolution === 'recovered') queue(i, 'recovered')
    },
    async saveCheck(row) {
      checks.push(row)
    },
    async saveState(_id, patch) {
      Object.assign(state, JSON.parse(JSON.stringify(patch)))
    },
  }

  const rowsOf = (ids: number[]) => outbox.filter((r) => ids.includes(r.id))
  const alertStore: AlertStore = {
    async queueReminders(at) {
      for (const i of w.open()) if (i.severity !== 'info' && Date.parse(i.confirmed_at) < at - REMINDER_AFTER_MS) queue(i, 'reminder')
    },
    queued: async () => outbox.filter((r) => r.status === 'queued'),
    prefs: async () => prefs,
    emailOf: async () => w.email,
    usage: async () => ({ ...usage }),
    async recordUsage(_n, u) {
      Object.assign(usage, u)
    },
    async markSent(ids, delivery, resend_id) {
      for (const r of rowsOf(ids)) Object.assign(r, { status: 'sent', delivery, resend_id, reason: null })
    },
    async markUnsent(ids, reason) {
      for (const r of rowsOf(ids)) Object.assign(r, { status: 'unsent', reason })
    },
    async markWaiting(ids, reason) {
      for (const r of rowsOf(ids)) r.reason = reason
    },
  }
  return w
}
