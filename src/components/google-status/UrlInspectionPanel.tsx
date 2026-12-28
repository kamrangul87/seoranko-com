'use client'

import { useCallback, useEffect, useState } from 'react'
import { GooglesViewCard } from '@/components/google-status/GooglesViewCard'

type Quota = { requests_used?: number; exhausted_at?: string | null } | null

/**
 * Sites → Search Console: run a URL Inspection sync for the site and show
 * Google's last recorded view next to the crawler's.
 */
export function UrlInspectionPanel({ siteId }: { siteId: string }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [inspected, setInspected] = useState<number | null>(null)
  const [quota, setQuota] = useState<Quota>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const loadSummary = useCallback(async () => {
    try {
      const res = await fetch(`/api/gsc/inspections?siteId=${encodeURIComponent(siteId)}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) return
      setInspected(Array.isArray(json.inspections) ? json.inspections.length : 0)
      setQuota(json.quota || null)
    } catch {
      /* non-fatal: the card below shows its own state */
    }
  }, [siteId])

  useEffect(() => {
    void loadSummary()
  }, [loadSummary])

  async function runSync() {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/api/gsc/inspections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Inspection sync failed')
      setMessage(
        `Checked ${json.result?.inspected ?? 0} page(s)` +
          (json.result?.deferred ? `, ${json.result.deferred} left for later` : '') +
          `. ${json.result?.remainingBudget ?? 'An unknown number of'} checks left today.` +
          (json.result?.stoppedReason ? ` Stopped: ${json.result.stoppedReason}.` : ''),
      )
      await loadSummary()
      setReloadKey((k) => k + 1)
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Inspection sync failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      <div className="border border-line rounded-control px-4 py-4 bg-surface space-y-2">
        <div className="flex flex-wrap justify-between gap-2 items-start">
          <div>
            <h2 className="font-medium">Google&apos;s records for each page</h2>
            <p className="text-reading text-subtle">
              {inspected === null
                ? 'Loading…'
                : `${inspected} page${inspected === 1 ? '' : 's'} checked with Google so far.`}
              {quota ? ` ${quota.requests_used ?? 0} checked today${quota.exhausted_at ? ", which is Google's daily limit" : ''}.` : ''}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runSync()}
            className="min-h-[40px] px-3 py-1.5 rounded-control border border-line bg-surface text-reading disabled:opacity-50"
          >
            {busy ? 'Asking Google…' : "Update Google's records"}
          </button>
        </div>
        {message && <p className="text-secondary text-subtle">{message}</p>}
      </div>
      <GooglesViewCard siteId={siteId} reloadKey={reloadKey} />
    </div>
  )
}
