import { Button } from '@/components/ui/Button'
import { Notice } from '@/components/ui/Notice'
import type { MonitorView } from '@/lib/monitor/view-types'

/**
 * Stays on the site overview for as long as alert emails are off, for example
 * after the unsubscribe link in an email. It can't be dismissed: emails off
 * means no email even when the site goes down.
 */
export function EmailAlertsOff({
  view,
  busy,
  onTurnOn,
}: {
  view: Pick<MonitorView, 'enabled' | 'emails'> & { plan: Pick<MonitorView['plan'], 'included'> }
  busy: boolean
  onTurnOn: () => void
}) {
  // Without monitoring there is nothing to email about.
  if (view.emails || !view.enabled || !view.plan.included) return null
  return (
    <Notice
      status="needs"
      title="Email alerts are off for this site"
      data-testid="email-alerts-off"
      action={
        <Button variant="secondary" disabled={busy} onClick={onTurnOn}>
          Turn back on
        </Button>
      }
    >
      <p>We won’t email you about it, not even when the site goes down. Alerts still appear on this page.</p>
    </Notice>
  )
}
