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
        `Inspected ${json.result?.inspected ?? 0} URL(s)` +
          (json.result?.deferred ? `, deferred ${json.result.deferred}` : '') +
          `. Remaining daily budget: ${json.result?.remainingBudget ?? '—'}.` +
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
      <div className="border border-[#E5E5E5] rounded-lg px-4 py-4 bg-white space-y-2">
        <div className="flex flex-wrap justify-between gap-2 items-start">
          <div>
            <h2 className="font-medium">URL Inspection</h2>
            <p className="text-sm text-[#6B6B6B]">
              {inspected === null
                ? 'Loading…'
                : `${inspected} URL(s) inspected so far.`}
              {quota ? ` Quota used today: ${quota.requests_used ?? 0}${quota.exhausted_at ? ' (exhausted)' : ''}.` : ''}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runSync()}
            className="px-3 py-1.5 rounded-lg border border-[#E5E5E5] bg-white text-sm disabled:opacity-50"
          >
            {busy ? 'Syncing Google…' : "Sync Google's last recorded view"}
          </button>
        </div>
        {message && <p className="text-xs text-[#6B6B6B]">{message}</p>}
      </div>
      <GooglesViewCard siteId={siteId} reloadKey={reloadKey} />
    </div>
  )
}
