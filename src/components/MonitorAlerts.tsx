'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button, TextLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Disclosure } from '@/components/ui/Disclosure'
import { Notice } from '@/components/ui/Notice'
import { SectionTitle } from '@/components/ui/PageHeader'
import { withSite } from '@/components/ui/SitesContext'
import { StatusChip } from '@/components/ui/StatusChip'
import { useToast } from '@/components/ui/Toast'
import type { StatusTone } from '@/design/tokens'
import type { IncidentView, MonitorView } from '@/lib/monitor/view-types'

const FAILED = 'Alerts could not be loaded.'

export async function monitorRequest(method: 'GET' | 'PATCH' | 'POST', siteId: string, body?: object): Promise<MonitorView> {
  const res = await fetch(method === 'GET' ? `/api/monitor?siteId=${encodeURIComponent(siteId)}` : '/api/monitor', {
    method,
    cache: 'no-store',
    ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ siteId, ...body }) }),
  })
  const data = (await res.json().catch(() => null)) as (MonitorView & { error?: string }) | null
  if (!res.ok || !data) throw new Error(data?.error || FAILED)
  return data
}

export function time(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export type Monitor = {
  view: MonitorView | null
  error: string | null
  busy: boolean
  load: () => Promise<void>
  act: (method: 'PATCH' | 'POST', body: object, done: string) => Promise<void>
}

/** One site's monitoring, shared by the parts of the overview that show it. */
export function useMonitor(siteId: string): Monitor {
  const toast = useToast()
  const [view, setView] = useState<MonitorView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setView(await monitorRequest('GET', siteId))
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : FAILED)
    }
  }, [siteId])
  useEffect(() => {
    void load()
  }, [load])

  async function act(method: 'PATCH' | 'POST', body: object, done: string) {
    setBusy(true)
    setError(null)
    try {
      setView(await monitorRequest(method, siteId, body))
      toast(done)
    } catch (e) {
      setError(e instanceof Error ? e.message : FAILED)
    } finally {
      setBusy(false)
    }
  }
  return { view, error, busy, load, act }
}

/** Alerts on the site overview: open ones first, then what was resolved. */
export function MonitorAlerts({ siteId, monitor }: { siteId: string; monitor: Monitor }) {
  const { view, error, busy, load, act } = monitor
  const settings = `${withSite('/dashboard/settings', siteId)}#monitoring-${siteId}`

  const loaded = view != null
  useEffect(() => {
    const id = window.location.hash.slice(1)
    if (loaded && id.startsWith('incident-')) document.getElementById(id)?.scrollIntoView({ block: 'center' })
  }, [loaded])

  const on = view?.enabled && view.plan.included
  return (
    <section id="alerts" data-testid="monitor-alerts">
      <SectionTitle
        aside={
          on && (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void act('POST', { action: 'check' }, 'We’ll check your site within 15 minutes.')}
            >
              Check now
            </Button>
          )
        }
      >
        Alerts
      </SectionTitle>
      {error && (
        <Notice
          status="needs"
          role="alert"
          className="mb-4"
          action={
            !view && (
              <Button variant="secondary" onClick={() => void load()}>
                Try again
              </Button>
            )
          }
        >
          <p>{error}</p>
        </Notice>
      )}
      {!view && !error && <p className="text-reading text-subtle">Loading alerts…</p>}
      {view && (
        <Card padded={false}>
          {view.open.length > 0 && (
            <ul className="divide-y divide-line">
              {view.open.map((i) => (
                <OpenIncident
                  key={i.id}
                  incident={i}
                  busy={busy}
                  onAccept={() => void act('POST', { action: 'accept', incidentId: i.id }, 'Marked as intended.')}
                />
              ))}
            </ul>
          )}
          <div className={`space-y-1 p-5 text-reading sm:p-6 ${view.open.length ? 'border-t border-line' : ''}`}>
            <p>{summary(view)}</p>
            {on && <p className="text-subtle">{coverage(view)}</p>}
            {view.aiBlockedByChoice.length > 0 && (
              <p className="text-subtle">AI crawlers: {view.aiBlockedByChoice.join(', ')} blocked by your robots.txt (your choice).</p>
            )}
            <p>
              <TextLink href={!view.enabled || view.plan.included ? settings : '/dashboard/billing'}>
                {!view.enabled || view.plan.included ? 'Monitoring settings' : 'See plans'}
              </TextLink>
            </p>
          </div>
          {view.recent.length > 0 && (
            <div className="border-t border-line px-5 py-3 sm:px-6">
              <Disclosure label={`Earlier alerts (${view.recent.length})`}>
                <ul className="divide-y divide-line">
                  {view.recent.map((i) => (
                    <ClosedIncident key={i.id} incident={i} />
                  ))}
                </ul>
              </Disclosure>
            </div>
          )}
        </Card>
      )}
    </section>
  )
}

function summary(v: MonitorView): string {
  if (!v.enabled) return 'Monitoring is off for this site.'
  if (!v.plan.included) {
    return `The ${v.plan.label} plan watches ${v.plan.sites} site${v.plan.sites === 1 ? '' : 's'}, and this one isn’t included.`
  }
  if (v.noDns) return 'This domain doesn’t resolve yet, so there is nothing to check. We look again every day.'
  if (!v.lastCheckAt) return 'The first check starts within 15 minutes.'
  if (v.confirming) return 'Something changed. We check again after 10 minutes before we alert you.'
  if (v.open.length) return `${v.open.length} open alert${v.open.length === 1 ? '' : 's'}.`
  if (v.unreachable) return 'We couldn’t reach your site at the last check. We’ll try again tomorrow.'
  return 'Nothing on the pages we watch has started blocking Google.'
}

function coverage(v: MonitorView): string {
  const pages = v.watched.length + 1
  const often = v.plan.everyDays === 1 ? 'every day' : `every ${v.plan.everyDays} days`
  return [
    `We check robots.txt, your sitemap, your certificate and ${pages} page${pages === 1 ? '' : 's'} ${often}.`,
    v.lastCheckAt && `Last check ${time(v.lastCheckAt)}.`,
    v.nextCheckAt && `Next ${time(v.nextCheckAt)}.`,
  ]
    .filter(Boolean)
    .join(' ')
}

const TONE: Record<IncidentView['severity'], StatusTone> = { critical: 'blocks', warning: 'needs', info: 'info' }

function EvidenceList({ incident }: { incident: IncidentView }) {
  return (
    <ul className="divide-y divide-line rounded-control border border-line bg-canvas font-evidence text-secondary">
      {incident.evidence.map((e) => (
        <li key={e.url} className="px-4 py-2.5 [overflow-wrap:anywhere]">
          <p>{e.url}</p>
          <p className="text-subtle">Before: {e.before}</p>
          <p>Now: {e.after}</p>
        </li>
      ))}
    </ul>
  )
}

function OpenIncident({ incident: i, busy, onAccept }: { incident: IncidentView; busy: boolean; onAccept: () => void }) {
  return (
    <li id={`incident-${i.id}`} data-testid="open-incident" className="scroll-mt-24 space-y-3 p-5 sm:p-6">
      <StatusChip status={TONE[i.severity]} />
      <h3 className="text-title-card font-semibold [overflow-wrap:anywhere]">{i.title}</h3>
      <EvidenceList incident={i} />
      <p className="text-reading">{i.why}</p>
      <p className="text-reading">
        <strong className="font-semibold">What to do.</strong> {i.next}
      </p>
      {i.platformStep && <p className="text-reading">{i.platformStep}</p>}
      <p className="text-secondary text-subtle">
        First seen {time(i.firstSeenAt)}, confirmed {time(i.confirmedAt)}, last seen {time(i.lastSeenAt)}.{' '}
        {i.emailedAt ? `Emailed ${time(i.emailedAt)}.` : i.emailNote ? `Not emailed yet: ${i.emailNote}.` : ''}
      </p>
      {i.canAccept && (
        <Button variant="quiet" disabled={busy} onClick={onAccept}>
          This was intentional
        </Button>
      )}
    </li>
  )
}

function ClosedIncident({ incident: i }: { incident: IncidentView }) {
  return (
    <li id={`incident-${i.id}`} className="scroll-mt-24 space-y-2 py-4">
      <StatusChip
        status={i.resolution === 'recovered' ? 'live' : 'info'}
        label={i.resolution === 'recovered' ? 'Recovered' : 'Marked as intended'}
      />
      <p className="text-reading font-medium [overflow-wrap:anywhere]">{i.title}</p>
      <p className="text-secondary text-subtle">
        {time(i.firstSeenAt)} to {i.closedAt ? time(i.closedAt) : 'now'}
      </p>
      <Disclosure label="Evidence">
        <EvidenceList incident={i} />
      </Disclosure>
    </li>
  )
}

