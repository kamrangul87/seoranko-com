'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { RecoverFixCard, type RecoverableRun } from '@/components/RecoverFixCard'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { Loading } from '@/components/ui/Loading'
import { Notice } from '@/components/ui/Notice'
import { PageBody, PageHeader, SectionTitle } from '@/components/ui/PageHeader'
import { useSites, withSite } from '@/components/ui/SitesContext'
import { StatusChip } from '@/components/ui/StatusChip'
import { itemUiStep } from '@/lib/fix-strategies/findings-ui/fix-run/phases'
import { fixItemTone, fixTitle } from '@/lib/fix-strategies/findings-ui/fix-view'
import { shortDateTime } from '@/lib/fix-strategies/findings-ui/site-view'

type ReceiptRow = {
  itemId: string
  pageUrl: string | null
  plainEnglish: string
  verdict?: string
  prUrl: string | null
  prNumber: number | null
  productionVerifiedAt: string | null
  sharePath: string | null
  alsoPrNumbers?: number[]
}

type ActiveRun = {
  id: string
  prNumber: number | null
  items: Array<{ id: string; findingId: string; status: string; failureReason: string | null }>
}

/** The receipts API returns at most this many; say so instead of implying "all". */
const LISTED_MAX = 50

export default function FixesPage() {
  const { site, loading: sitesLoading } = useSites()
  const siteId = site?.id ?? null
  const [receipts, setReceipts] = useState<ReceiptRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [activeRun, setActiveRun] = useState<ActiveRun | null>(null)
  const [recoverableRuns, setRecoverableRuns] = useState<RecoverableRun[]>([])
  const [recoveringRunId, setRecoveringRunId] = useState<string | null>(null)
  const [recoverMsg, setRecoverMsg] = useState<string | null>(null)

  const load = useCallback(async (id: string) => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/fix-strategies/receipts?siteId=${encodeURIComponent(id)}`)
      const body = (await res.json()) as { receipts?: ReceiptRow[]; error?: string }
      if (!res.ok) {
        setError(body.error || 'Could not load fixes')
        setReceipts([])
        return
      }
      setReceipts(body.receipts || [])
    } catch {
      setError('Could not load fixes')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (siteId) void load(siteId)
  }, [siteId, load])

  useEffect(() => {
    if (!siteId) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`/api/fix-strategies/runs?siteId=${encodeURIComponent(siteId)}&includeLastFailed=1`)
        const json = (await res.json()) as { run?: ActiveRun | null; recoverable?: RecoverableRun[] }
        if (cancelled) return
        setActiveRun(json.run ?? null)
        setRecoverableRuns(json.recoverable || [])
      } catch {
        /* ignore */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [siteId])

  async function recover(runId: string) {
    if (!runId || recoveringRunId) return
    setRecoverMsg(null)
    setRecoveringRunId(runId)
    try {
      const res = await fetch(`/api/fix-strategies/runs/${runId}/tick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'recover' }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error || 'The check failed')
      }
      setRecoverMsg('Checked again. Anything confirmed live is listed below.')
      if (siteId) await load(siteId)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The check failed')
    } finally {
      setRecoveringRunId(null)
    }
  }

  const header = (
    <PageHeader
      title="Fixes"
      lead="Every fix SEORANKO made on this site, checked on the live page. Open one to see the proof."
    />
  )

  if (!sitesLoading && !siteId) {
    return (
      <PageBody>
        {header}
        <EmptyState title="Add a site first" action={<ButtonLink href="/dashboard/settings?add=1">Add your first site</ButtonLink>}>
          <p>Fixes appear here after SEORANKO audits a site and you approve a change.</p>
        </EmptyState>
      </PageBody>
    )
  }

  return (
    <PageBody>
      {header}
      {error && (
        <Notice status="needs" role="alert">
          <p>{error}</p>
        </Notice>
      )}
      {loading && <Loading label="Loading fixes…" />}

      {activeRun && activeRun.items.length > 0 && (
        <section>
          <SectionTitle>In progress</SectionTitle>
          <Card padded={false}>
            <ul className="divide-y divide-line">
              {activeRun.items.map((i, n) => (
                <li key={i.id}>
                  <Link
                    href={`/dashboard/findings/${i.findingId}`}
                    className="flex min-h-[64px] flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-canvas"
                  >
                    <span className="text-reading font-medium">
                      Fix {n + 1}
                      {activeRun.prNumber ? ` in pull request #${activeRun.prNumber}` : ''}
                    </span>
                    <StatusChip
                      status={fixItemTone(i.status)}
                      label={itemUiStep(i.status as Parameters<typeof itemUiStep>[0])}
                    />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}

      {!loading && !error && receipts.length === 0 && (
        <>
          <EmptyState
            title="No verified fixes yet"
            action={<ButtonLink href={withSite('/dashboard/findings', siteId)}>Open the audit</ButtonLink>}
          >
            <p>When a fix goes live, SEORANKO loads the page again and records the before and after here.</p>
          </EmptyState>
          {recoverableRuns.length > 0 && (
            <RecoverFixCard
              run={recoverableRuns[0]!}
              busy={Boolean(recoveringRunId)}
              message={recoverMsg}
              onCheck={() => void recover(recoverableRuns[0]!.id)}
            />
          )}
        </>
      )}

      {receipts.length > 0 && (
        <section>
          <SectionTitle>Verified live</SectionTitle>
          <Card padded={false}>
            <ul className="divide-y divide-line" data-testid="fix-list">
              {receipts.map((r) => (
                <li key={r.itemId}>
                  <Link
                    href={`/dashboard/receipts/${r.itemId}`}
                    className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-5 py-4 hover:bg-canvas sm:px-6"
                  >
                    <span className="min-w-0 flex-1 basis-72">
                      <span className="block text-reading font-medium">{fixTitle(r.verdict, r.plainEnglish)}</span>
                      {r.pageUrl && (
                        <span className="mt-1 block break-all font-evidence text-secondary text-subtle">{r.pageUrl}</span>
                      )}
                      <span className="mt-1 block text-secondary tabular-nums text-subtle">
                        {[
                          r.productionVerifiedAt ? `Checked live ${shortDateTime(r.productionVerifiedAt)}` : null,
                          r.prNumber
                            ? `pull request #${[r.prNumber, ...(r.alsoPrNumbers ?? [])].slice(0, 4).join(', #')}${
                                (r.alsoPrNumbers?.length ?? 0) > 3 ? ` and ${r.alsoPrNumbers!.length - 3} earlier` : ''
                              }`
                            : null,
                          r.sharePath ? 'shared by link' : null,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      </span>
                    </span>
                    <StatusChip status="live" />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
          <p className="mt-3 text-secondary text-subtle">
            Taken from the latest {LISTED_MAX} verified fixes. Repeat fixes to the same page are shown once.
          </p>
        </section>
      )}
    </PageBody>
  )
}
