/**
 * Sends what is waiting in the outbox (alert_sends). A row is queued by a
 * database trigger together with its incident, so an alert always exists
 * before anything tries to send it, and every row ends as sent or as unsent
 * with a reason.
 */
import { createHash } from 'node:crypto'
import {
  ALERT_FROM,
  ALERT_MAX_AGE_MS,
  DIGEST_HOUR_UTC,
  EMAIL_DAILY_LIMIT,
  EMAIL_MONTHLY_LIMIT,
  EMAIL_PRESSURE_FRACTION,
} from './constants'
import { isPlaceholderEmail } from '@/lib/placeholder-sites'
import { renderAlertEmail, type EmailItem } from './email'
import type { SitePlatform } from '@/lib/site-fix-status'
import type { Incident } from './types'

export type OutboxRow = {
  id: number
  kind: EmailItem['event']
  site_id: string
  user_id: string
  created_at: string
  reason: string | null
  incident: Incident
}

export type AlertPrefs = {
  domain: string
  monitoring_enabled: boolean
  email_enabled: boolean
  noncritical_delivery: 'immediate' | 'digest'
  unsubscribe_token: string
  /** Seen by the latest crawl, or named by the site's connection. */
  platform: SitePlatform | null
}

export type Usage = { day: number; month: number }

export type AlertStore = {
  queueReminders(now: number): Promise<void>
  queued(): Promise<OutboxRow[]>
  prefs(siteId: string): Promise<AlertPrefs | null>
  /** The account's address at send time. Never stored with the alert. */
  emailOf(userId: string): Promise<string | null>
  usage(now: number): Promise<Usage>
  recordUsage(now: number, usage: Usage): Promise<void>
  markSent(ids: number[], delivery: 'immediate' | 'digest', resendId: string, at: string): Promise<void>
  markUnsent(ids: number[], reason: string): Promise<void>
  /** Still queued; remember why. */
  markWaiting(ids: number[], reason: string): Promise<void>
}

export type SendResult =
  | { ok: true; id: string; used: Partial<Usage> }
  | { ok: false; reason: string; quota: boolean }

export type Mail = {
  to: string
  subject: string
  html: string
  text: string
  unsubscribePostUrl: string
  idempotencyKey: string
}

export type AlertDeps = {
  store: AlertStore
  send: (mail: Mail) => Promise<SendResult>
  now: () => number
  appUrl: string
  warn: (message: string, extra: Record<string, unknown>) => void
}

const atLimit = (u: Usage) => u.day >= EMAIL_DAILY_LIMIT || u.month >= EMAIL_MONTHLY_LIMIT
const underPressure = (u: Usage) =>
  u.day > EMAIL_DAILY_LIMIT * EMAIL_PRESSURE_FRACTION || u.month > EMAIL_MONTHLY_LIMIT * EMAIL_PRESSURE_FRACTION

export async function flushAlerts(deps: AlertDeps): Promise<{ emails: number; waiting: number; unsent: number }> {
  const { store } = deps
  const now = deps.now()
  const out = { emails: 0, waiting: 0, unsent: 0 }
  await store.queueReminders(now)
  const rows = await store.queued()
  if (rows.length === 0) return out
  const usage = await store.usage(now)
  const pressure = underPressure(usage)
  let diverted = 0

  const unsent = async (list: OutboxRow[], reason: string) => {
    if (!list.length) return
    await store.markUnsent(list.map((r) => r.id), reason)
    out.unsent += list.length
  }

  for (const siteId of new Set(rows.map((r) => r.site_id))) {
    let mine = rows.filter((r) => r.site_id === siteId)
    const prefs = await store.prefs(siteId)
    if (!prefs || !prefs.monitoring_enabled || !prefs.email_enabled) {
      await unsent(mine, prefs?.monitoring_enabled ? 'Emails are turned off for this site' : 'Monitoring is turned off for this site')
      continue
    }

    // Never announce something that is already over.
    const over = mine.filter((r) => r.kind !== 'recovered' && r.incident.closed_at != null)
    await unsent(over, 'Closed before the email was sent')
    mine = mine.filter((r) => !over.includes(r))

    const late = mine.filter((r) => now - Date.parse(r.created_at) > ALERT_MAX_AGE_MS)
    if (late.length) {
      const why = late.find((r) => r.reason)?.reason
      deps.warn('Site monitor: alerts could not be sent within 48 hours', { siteId, count: late.length, why })
      await unsent(late, `Not sent within 48 hours${why ? `: ${why}` : ''}`)
      mine = mine.filter((r) => !late.includes(r))
    }
    if (!mine.length) continue

    const digestToday = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T${String(DIGEST_HOUR_UTC).padStart(2, '0')}:00:00Z`)
    const immediate: OutboxRow[] = []
    const digest: OutboxRow[] = []
    for (const r of mine) {
      const { severity } = r.incident
      if (severity === 'critical') immediate.push(r)
      else if (severity === 'info' || prefs.noncritical_delivery === 'digest') digest.push(r)
      else if (pressure) {
        digest.push(r)
        diverted += 1
      } else immediate.push(r)
    }

    const groups: Array<{ kind: EmailItem['event'] | 'digest'; rows: OutboxRow[] }> = [
      { kind: 'opened' as const, rows: immediate.filter((r) => r.kind === 'opened') },
      { kind: 'recovered' as const, rows: immediate.filter((r) => r.kind === 'recovered') },
      { kind: 'reminder' as const, rows: immediate.filter((r) => r.kind === 'reminder') },
    ]
    const digestDue = now >= digestToday && digest.some((r) => Date.parse(r.created_at) < digestToday)
    if (digestDue) groups.push({ kind: 'digest', rows: digest })
    else if (digest.length) {
      await store.markWaiting(digest.map((r) => r.id), 'Waiting for the daily digest')
      out.waiting += digest.length
    }

    for (const g of groups) {
      if (!g.rows.length) continue
      const ids = g.rows.map((r) => r.id)
      const wait = async (reason: string) => {
        await store.markWaiting(ids, reason)
        out.waiting += ids.length
      }
      if (atLimit(usage)) {
        await wait('The email limit for today is reached')
        deps.warn('Site monitor: email limit reached, alerts are waiting', { siteId, count: ids.length, ...usage })
        continue
      }
      const to = await store.emailOf(g.rows[0].user_id)
      if (!to) {
        await wait('No email address on the account')
        continue
      }
      if (isPlaceholderEmail(to)) {
        await unsent(g.rows, 'The account has a placeholder address')
        continue
      }
      const mail = renderAlertEmail({
        kind: g.kind,
        items: g.rows.map((r) => ({ event: r.kind, incident: r.incident })),
        domain: prefs.domain,
        platform: prefs.platform,
        siteId,
        appUrl: deps.appUrl,
        unsubscribeUrl: `${deps.appUrl}/unsubscribe/${prefs.unsubscribe_token}`,
      })
      const res = await deps.send({
        to,
        ...mail,
        unsubscribePostUrl: `${deps.appUrl}/api/public/monitor/unsubscribe?token=${prefs.unsubscribe_token}`,
        // Same rows, same key: a repeat after a crash is not a second email.
        idempotencyKey: `monitor-${createHash('sha256').update([...ids].sort((a, b) => a - b).join(',')).digest('hex').slice(0, 32)}`,
      })
      if (!res.ok) {
        if (res.quota) usage.day = EMAIL_DAILY_LIMIT
        await wait(res.reason)
        deps.warn('Site monitor: an alert email was not sent', { siteId, reason: res.reason })
        continue
      }
      await store.markSent(ids, g.kind === 'digest' ? 'digest' : 'immediate', res.id, new Date(now).toISOString())
      usage.day = Math.max(usage.day + 1, res.used.day ?? 0)
      usage.month = Math.max(usage.month + 1, res.used.month ?? 0)
      await store.recordUsage(now, usage)
      out.emails += 1
    }
  }
  if (diverted > 0) {
    deps.warn('Site monitor: over 80% of the email limit, non-critical alerts moved to the daily digest', { ...usage, diverted })
  }
  return out
}

/** Resend over HTTP, like the other senders in this repo. */
export async function sendWithResend(mail: Mail): Promise<SendResult> {
  const key = process.env.RESEND_API_KEY?.trim()
  if (!key) return { ok: false, reason: 'RESEND_API_KEY is not set', quota: false }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': mail.idempotencyKey,
      },
      body: JSON.stringify({
        from: ALERT_FROM,
        to: [mail.to],
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        headers: {
          'List-Unsubscribe': `<${mail.unsubscribePostUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      }),
      signal: AbortSignal.timeout(20_000),
    })
    const body = (await res.json().catch(() => null)) as { id?: string; name?: string } | null
    if (!res.ok || !body?.id) {
      return {
        ok: false,
        reason: `Resend answered HTTP ${res.status}${body?.name ? ` (${body.name})` : ''}`,
        quota: /quota_exceeded/.test(body?.name ?? ''),
      }
    }
    // Used so far by the whole Resend account, other products included.
    const used = (h: string) => {
      const n = Number.parseInt(res.headers.get(h) ?? '', 10)
      return Number.isFinite(n) ? n : undefined
    }
    return { ok: true, id: body.id, used: { day: used('x-resend-daily-quota'), month: used('x-resend-monthly-quota') } }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message.slice(0, 200) : 'Request failed', quota: false }
  }
}
