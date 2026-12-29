/** Alert emails: the design-system tokens in email-safe HTML, plus plain text. */
import { NEUTRAL, RADIUS, STATUS, type StatusTone } from '@/design/tokens'
import type { SitePlatform } from '@/lib/site-fix-status'
import { incidentCopy, platformStep, sentence } from './copy'
import type { Incident } from './types'

export type EmailItem = { event: 'opened' | 'recovered' | 'reminder'; incident: Incident }
export type RenderedEmail = { subject: string; html: string; text: string }

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function utcTime(iso: string): string {
  const d = new Date(iso)
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  return `${date}, ${d.toISOString().slice(11, 16)} UTC`
}

function toneOf({ event, incident }: EmailItem): { tone: StatusTone; label: string } {
  if (event === 'recovered') return { tone: 'live', label: 'Recovered' }
  if (incident.severity === 'critical') return { tone: 'blocks', label: 'Blocks indexing' }
  if (incident.severity === 'warning') return { tone: 'needs', label: 'Needs you' }
  return { tone: 'info', label: 'Informational' }
}

function headline(item: EmailItem, domain: string): string {
  const c = incidentCopy(item.incident, domain)
  if (item.event === 'recovered') return `Fixed: ${domain} ${c.fixed}`
  if (item.event === 'reminder') return `Still open: ${domain}: ${c.title}`
  return `${domain}: ${c.title}`
}

export function subjectFor(kind: EmailItem['event'] | 'digest', items: EmailItem[], domain: string): string {
  if (kind === 'digest') return `${domain}: daily summary, ${items.length} change${items.length === 1 ? '' : 's'}`
  const more = items.length > 1 ? ` and ${items.length - 1} more` : ''
  return `${headline(items[0], domain)}${more}`
}

const MAX_ROWS = 10

export function renderAlertEmail(input: {
  kind: EmailItem['event'] | 'digest'
  items: EmailItem[]
  domain: string
  siteId: string
  appUrl: string
  unsubscribeUrl: string
  platform?: SitePlatform | null
}): RenderedEmail {
  const { kind, domain, siteId, appUrl, unsubscribeUrl } = input
  // Worst first: the subject names the first one.
  const rank = { critical: 0, warning: 1, info: 2 }
  const items = [...input.items].sort((a, b) => rank[a.incident.severity] - rank[b.incident.severity])
  const subject = subjectFor(kind, items, domain)

  const blocks = items.map((item) => {
    const { incident: i, event } = item
    const c = incidentCopy(i, domain)
    const { tone, label } = toneOf(item)
    const recovered = event === 'recovered'
    const title = recovered ? `${domain} ${c.fixed}` : sentence(c.title)
    const evidence = (recovered && i.recovery?.length ? i.recovery : i.evidence).slice(0, MAX_ROWS)
    const extra = i.evidence.length - evidence.length
    const times = recovered
      ? `First seen ${utcTime(i.first_seen_at)}. Fixed when we checked at ${utcTime(i.closed_at ?? i.last_seen_at)}.`
      : `First seen ${utcTime(i.first_seen_at)}. Confirmed by a second check at ${utcTime(i.confirmed_at)}.`
    const url = `${appUrl}/dashboard?site=${siteId}#incident-${i.id}`
    return { c, tone, label, recovered, title, evidence, extra, times, url, step: recovered ? null : platformStep(i.kind, input.platform) }
  })

  const text = [
    ...blocks.flatMap((b) => [
      b.title,
      b.times,
      '',
      ...b.evidence.flatMap((e) => [e.url, `  Before: ${e.before}`, `  Now: ${e.after}`]),
      ...(b.extra > 0 ? [`  and ${b.extra} more`] : []),
      '',
      ...(b.recovered ? [] : [`Why it matters: ${b.c.why}`, `What to do: ${b.c.next}`, ...(b.step ? [b.step] : []), '']),
      `See it in SEORANKO: ${b.url}`,
      '',
      '---',
      '',
    ]),
    `You get this because SEORANKO checks ${domain} for you.`,
    `Settings: ${appUrl}/dashboard/settings#monitoring-${siteId}`,
    `Stop emails about ${domain}: ${unsubscribeUrl}`,
  ].join('\n')

  const p = (s: string, style = '') =>
    `<p style="margin:0 0 12px;font-size:16px;line-height:24px;color:${NEUTRAL.ink};${style}">${s}</p>`
  const cards = blocks
    .map((b) => {
      const t = STATUS[b.tone]
      const rows = b.evidence
        .map(
          (e) => `<tr><td style="padding:10px 14px;border-top:1px solid ${NEUTRAL.line};font-family:${MONO};font-size:14px;line-height:20px;color:${NEUTRAL.ink};word-break:break-word">
<div>${esc(e.url)}</div>
<div style="color:${NEUTRAL.subtle}">Before: ${esc(e.before)}</div>
<div>Now: ${esc(e.after)}</div></td></tr>`,
        )
        .join('')
      return `<div style="background:${NEUTRAL.surface};border:1px solid ${NEUTRAL.line};border-radius:${RADIUS.card};padding:24px;margin:0 0 16px">
<span style="display:inline-block;background:${t.bg};color:${t.fg};border-radius:999px;padding:4px 10px;font-size:14px;line-height:20px;font-weight:500">${b.label}</span>
<h1 style="margin:12px 0 8px;font-size:24px;line-height:32px;font-weight:600;color:${NEUTRAL.ink}">${esc(b.title)}</h1>
${p(esc(b.times), `color:${NEUTRAL.subtle}`)}
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${NEUTRAL.canvas};border:1px solid ${NEUTRAL.line};border-top:0;border-radius:${RADIUS.control};margin:0 0 16px">${rows}</table>
${b.extra > 0 ? p(`and ${b.extra} more`) : ''}
${b.recovered ? '' : p(`<strong>Why it matters.</strong> ${esc(b.c.why)}`) + p(`<strong>What to do.</strong> ${esc(b.c.next)}`) + (b.step ? p(esc(b.step)) : '')}
<a href="${esc(b.url)}" style="display:inline-block;background:${NEUTRAL.ink};color:${NEUTRAL.surface};border-radius:${RADIUS.control};padding:10px 16px;font-size:14px;line-height:20px;font-weight:500;text-decoration:none">See it in SEORANKO</a>
</div>`
    })
    .join('\n')
  const foot = `margin:0 0 4px;font-size:14px;line-height:20px;color:${NEUTRAL.subtle}`
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${NEUTRAL.canvas};font-family:${FONT}">
<div style="max-width:600px;margin:0 auto;padding:24px 16px">
<p style="margin:0 0 16px;font-size:16px;line-height:24px;font-weight:600;color:${NEUTRAL.ink}">SEORANKO</p>
${cards}
<p style="${foot}">You get this because SEORANKO checks ${esc(domain)} for you.</p>
<p style="${foot}"><a href="${esc(`${appUrl}/dashboard/settings#monitoring-${siteId}`)}" style="color:${NEUTRAL.subtle}">Alert settings</a> · <a href="${esc(unsubscribeUrl)}" style="color:${NEUTRAL.subtle}">Unsubscribe from ${esc(domain)} emails</a></p>
</div></body></html>`
  return { subject, html, text }
}
