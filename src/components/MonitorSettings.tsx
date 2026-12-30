'use client'

import { useCallback, useEffect, useState } from 'react'
import { monitorRequest } from '@/components/MonitorAlerts'
import { Button } from '@/components/ui/Button'
import { Disclosure } from '@/components/ui/Disclosure'
import { Field, Select, Textarea } from '@/components/ui/Field'
import { Notice } from '@/components/ui/Notice'
import { useToast } from '@/components/ui/Toast'
import type { MonitorView } from '@/lib/monitor/view-types'

/** Monitoring preferences and watched pages for one site, on the Sites page. */
export function MonitorSettings({ siteId, domain }: { siteId: string; domain: string }) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<MonitorView | null>(null)
  const [pages, setPages] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const id = `monitoring-${siteId}`

  const show = useCallback((v: MonitorView) => {
    setView(v)
    setPages(v.watched.join('\n'))
  }, [])

  useEffect(() => {
    if (window.location.hash === `#${id}`) setOpen(true)
  }, [id])

  useEffect(() => {
    if (!open || view) return
    monitorRequest('GET', siteId)
      .then(show)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Not loaded'))
  }, [open, view, siteId, show])

  async function save(body: object) {
    setBusy(true)
    setError(null)
    try {
      show(await monitorRequest('PATCH', siteId, body))
      toast('Saved.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Not saved')
    } finally {
      setBusy(false)
    }
  }

  const extra = view ? view.plan.watchedPages - 1 : 0
  return (
    <div id={id} className="mt-5 scroll-mt-24 border-t border-line pt-4">
      <Disclosure label="Monitoring and alerts" open={open} onToggle={setOpen} testId="monitor-settings">
        {error && (
          <Notice status="needs" role="alert" className="mb-4">
            <p>{error}</p>
          </Notice>
        )}
        {!view && !error && <p className="text-reading text-subtle">Loading…</p>}
        {view && (
          <div className="max-w-xl space-y-5">
            {!view.plan.included && view.enabled && (
              <p className="text-reading text-subtle">
                The {view.plan.label} plan watches {view.plan.sites} site{view.plan.sites === 1 ? '' : 's'}: your default site, or the
                oldest one with monitoring on.
              </p>
            )}
            <Field
              label="Monitoring"
              help={view.plan.everyDays === 1 ? 'We check this site every day.' : `We check this site every ${view.plan.everyDays} days.`}
            >
              <Select value={view.enabled ? 'on' : 'off'} disabled={busy} onChange={(e) => void save({ enabled: e.target.value === 'on' })}>
                <option value="on">On</option>
                <option value="off">Off</option>
              </Select>
            </Field>
            {view.enabled && (
              <>
                <Field
                  label="Emails"
                  help="Off means no emails at all, not even when the site goes down. Alerts still appear here."
                >
                  <Select value={view.emails ? 'on' : 'off'} disabled={busy} onChange={(e) => void save({ emails: e.target.value === 'on' })}>
                    <option value="on">On</option>
                    <option value="off">Off</option>
                  </Select>
                </Field>
                {!view.emails && (
                  <Notice status="needs" title="Email alerts are off for this site" data-testid="settings-emails-off">
                    <p>They were turned off here or with the unsubscribe link in an alert email. Set Emails to On to get them again.</p>
                  </Notice>
                )}
                {view.emails && (
                  <Field
                    label="Less urgent alerts"
                    help="A blocked homepage or a site that is down is always emailed right away."
                  >
                    <Select value={view.delivery} disabled={busy} onChange={(e) => void save({ delivery: e.target.value })}>
                      <option value="immediate">Email right away</option>
                      <option value="digest">One email a day</option>
                    </Select>
                  </Field>
                )}
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void save({ watched: pages.split('\n') })
                  }}
                >
                  <Field
                    label="Pages we watch"
                    help={`One address per line, up to ${extra}. The homepage of ${domain} is always watched. Leave this empty to watch the pages with the most internal links.`}
                  >
                    <Textarea rows={Math.min(10, Math.max(4, extra))} value={pages} onChange={(e) => setPages(e.target.value)} />
                  </Field>
                  <Button type="submit" variant="secondary" disabled={busy}>
                    {busy ? 'Saving…' : 'Save pages'}
                  </Button>
                </form>
              </>
            )}
          </div>
        )}
      </Disclosure>
    </div>
  )
}
