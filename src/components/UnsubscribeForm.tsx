'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Notice } from '@/components/ui/Notice'

export function UnsubscribeForm({ token }: { token: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ domain: string; emails: boolean } | null>(null)

  async function save(resume: boolean) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(
        `/api/public/monitor/unsubscribe?token=${encodeURIComponent(token)}${resume ? '&resume=1' : ''}`,
        { method: 'POST' },
      )
      const body = (await res.json()) as { error?: string; domain?: string; emails?: boolean }
      if (!res.ok || !body.domain) throw new Error(body.error || 'That didn’t save. Try again.')
      setDone({ domain: body.domain, emails: body.emails === true })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t save. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={done ? (done.emails ? 'Emails are on again' : 'You’re unsubscribed') : 'Stop alert emails for this site?'}>
      <div className="space-y-4">
        <p role="status" className="text-reading text-subtle">
          {done
            ? done.emails
              ? `We’ll email you when something on ${done.domain} stops Google indexing it.`
              : `We won’t email you about ${done.domain}, not even when it goes down. Checks continue, and alerts still appear in SEORANKO.`
            : 'You won’t be emailed when something stops Google indexing the site, not even when it goes down. Checks continue, and alerts still appear in SEORANKO.'}
        </p>
        {error && (
          <Notice status="needs" role="alert">
            <p>{error}</p>
          </Notice>
        )}
        {done && !done.emails ? (
          <Button variant="secondary" disabled={busy} onClick={() => void save(true)}>
            {busy ? 'Saving…' : 'Turn emails back on'}
          </Button>
        ) : (
          !done && (
            <Button disabled={busy} onClick={() => void save(false)}>
              {busy ? 'Saving…' : 'Stop emails'}
            </Button>
          )
        )}
      </div>
    </Card>
  )
}
