'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useParams } from 'next/navigation'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { FixStepper } from '@/components/ui/FixStepper'
import { Icon } from '@/components/ui/Icon'
import { Loading } from '@/components/ui/Loading'
import { Notice } from '@/components/ui/Notice'
import { PageBody, PageHeader } from '@/components/ui/PageHeader'
import { usePageSite, withSite } from '@/components/ui/SitesContext'
import { StatusChip } from '@/components/ui/StatusChip'
import { useToast } from '@/components/ui/Toast'
import { itemUiStep } from '@/lib/fix-strategies/findings-ui/fix-run/phases'
import { fixItemTone, fixSteps, fixTitle } from '@/lib/fix-strategies/findings-ui/fix-view'
import { fullDateTime } from '@/lib/fix-strategies/findings-ui/site-view'

type Evidence = {
  url?: string
  status?: number | null
  bodySha256?: string | null
  postconditionMet?: boolean
  detail?: string
  fetchedAt?: string
}

type Receipt = {
  itemId: string
  siteId?: string
  pageUrl: string | null
  plainEnglish: string
  verdict?: string
  path: string | null
  commitSha: string | null
  prUrl: string | null
  prNumber: number | null
  mergeSha: string | null
  previewVerifiedAt: string | null
  productionVerifiedAt: string | null
  sharePath: string | null
  status: string
  runCreatedAt?: string | null
  approvedAt?: string | null
  prOpenedAt?: string | null
  mergedAt?: string | null
  outcome?: {
    deploymentId: string | null
    productionVerifiedAt: string | null
    beforeEvidence: Evidence | null
    afterEvidence: Evidence | null
    recrawlResult: {
      crawlStatus?: string
      findingObserved?: boolean | null
      finishedAt?: string | null
    } | null
  } | null
}

type Period = { impressions: number; clicks: number; avg_position: number | null }
type BeforeAfter = { baseline: Period; observation: Period; label: string; message: string }

export default function FixProofPage() {
  const { id } = useParams<{ id: string }>()
  const toast = useToast()
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [beforeAfter, setBeforeAfter] = useState<BeforeAfter | null>(null)
  usePageSite(receipt?.siteId)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch(`/api/fix-strategies/receipts/${id}`)
      const body = (await res.json()) as { receipt?: Receipt; error?: string }
      if (!res.ok) {
        setError(body.error || 'Not found')
        setReceipt(null)
        return
      }
      setReceipt(body.receipt || null)
    } catch {
      setError('Could not load this fix')
    }
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!receipt?.siteId || !receipt.pageUrl) return
    const appliedAt = receipt.productionVerifiedAt
    if (!appliedAt) return
    void (async () => {
      try {
        const res = await fetch(
          `/api/gsc/before-after?siteId=${encodeURIComponent(
            receipt.siteId!,
          )}&url=${encodeURIComponent(receipt.pageUrl!)}&appliedAt=${encodeURIComponent(appliedAt)}`,
        )
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Could not load Search Console change')
        setBeforeAfter(data)
      } catch {
        setBeforeAfter(null)
      }
    })()
  }, [receipt])

  async function shareAction(action: 'share' | 'revoke') {
    setBusy(true)
    try {
      const res = await fetch(`/api/fix-strategies/receipts/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      })
      const body = (await res.json()) as { receipt?: Receipt; error?: string }
      if (!res.ok) {
        setError(body.error || 'Action failed')
        return
      }
      // The share response carries no step times or evidence: keep what is loaded.
      setReceipt((cur) => (cur ? { ...cur, sharePath: body.receipt?.sharePath ?? null } : body.receipt ?? null))
      toast(action === 'share' ? 'Share link created.' : 'Share link revoked.')
    } catch {
      setError('Action failed')
    } finally {
      setBusy(false)
    }
  }

  async function copyShare() {
    if (!receipt?.sharePath) return
    await navigator.clipboard.writeText(`${window.location.origin}${receipt.sharePath}`)
    toast('Link copied.')
  }

  if (error && !receipt) {
    return (
      <Notice
        status="needs"
        role="alert"
        title="This fix couldn't be loaded."
        action={
          <ButtonLink href="/dashboard/receipts" variant="secondary">
            Back to Fixes
          </ButtonLink>
        }
      >
        <p>{error}</p>
      </Notice>
    )
  }
  if (!receipt) return <Loading label="Loading this fix…" />

  const o = receipt.outcome ?? null
  const steps = fixSteps({
    status: receipt.status,
    runCreatedAt: receipt.runCreatedAt ?? null,
    prNumber: receipt.prNumber,
    prUrl: receipt.prUrl,
    mergeSha: receipt.mergeSha,
    prOpenedAt: receipt.prOpenedAt ?? null,
    mergedAt: receipt.mergedAt ?? null,
    approvedAt: receipt.approvedAt ?? null,
    previewVerifiedAt: receipt.previewVerifiedAt,
    productionVerifiedAt: receipt.productionVerifiedAt,
    recrawl: o?.recrawlResult ?? null,
  })
  const details: Array<[string, ReactNode]> = [
    ['Page', receipt.pageUrl ?? 'Whole site'],
    [
      'Pull request',
      receipt.prUrl ? (
        <a key="pr" href={receipt.prUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
          {receipt.prUrl}
        </a>
      ) : (
        'Not recorded'
      ),
    ],
    ['File changed', receipt.path ?? 'Not recorded'],
    ['Commit', receipt.commitSha ?? 'Not recorded'],
    ['Merge commit', receipt.mergeSha ?? 'Not recorded'],
    ['Deployment ID', o?.deploymentId ?? 'Not recorded'],
  ]

  return (
    <PageBody>
      <div>
        <PageHeader
          back={{ href: withSite('/dashboard/receipts', receipt.siteId), label: 'Fixes' }}
          title={fixTitle(receipt.verdict, receipt.plainEnglish)}
          actions={
            <Button variant="secondary" onClick={() => window.print()}>
              <Icon name="print" className="h-4 w-4" />
              Print or save as PDF
            </Button>
          }
        />
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <StatusChip
            status={fixItemTone(receipt.status)}
            label={itemUiStep(receipt.status as Parameters<typeof itemUiStep>[0])}
          />
          {receipt.pageUrl && (
            <span className="min-w-0 break-all font-evidence text-secondary text-subtle">{receipt.pageUrl}</span>
          )}
        </div>
      </div>

      <Card title="From proposal to proof">
        <div className="mt-5">
          <FixStepper steps={steps} />
        </div>
      </Card>

      {o ? (
        <Card title="Before and after, on the live page" data-print="keep">
          <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-2">
            <LiveCheck label="Before the fix" ev={o.beforeEvidence} />
            <LiveCheck label="After the fix" ev={o.afterEvidence} />
          </div>
          <p className="mt-4 text-reading">
            {o.recrawlResult?.findingObserved === false
              ? `A new crawl${o.recrawlResult.finishedAt ? ` finished ${fullDateTime(o.recrawlResult.finishedAt)} and` : ''} no longer found the problem.`
              : o.recrawlResult?.findingObserved
                ? 'A new crawl still found the problem.'
                : 'No crawl has confirmed this fix yet.'}
          </p>
        </Card>
      ) : (
        <Notice status="info">
          <p>The before and after evidence is saved when the fix finishes, after the recrawl.</p>
        </Notice>
      )}

      <Card title="What was changed">
        <dl className="divide-y divide-line rounded-control border border-line bg-canvas font-evidence text-secondary" data-print="keep">
          {details.map(([k, v]) => (
            <div key={k} className="grid gap-x-4 px-4 py-2.5 sm:grid-cols-[160px_1fr]">
              <dt className="text-subtle">{k}</dt>
              <dd className="min-w-0 [overflow-wrap:anywhere]">{v}</dd>
            </div>
          ))}
        </dl>
      </Card>

      {receipt.pageUrl && beforeAfter && beforeAfter.baseline.impressions + beforeAfter.observation.impressions > 0 && (
        <Card title="What Google Search Console recorded" data-print="hide">
          <p className="text-reading text-subtle">
            These are Google&apos;s own numbers for this page. They don&apos;t show that the fix caused any change.
          </p>
          <div className="mt-4 overflow-x-auto" tabIndex={0}>
            <table className="w-full text-left text-secondary tabular-nums">
              <thead className="border-b border-line text-subtle">
                <tr>
                  <th className="py-2 pr-4 font-medium">Period</th>
                  <th className="py-2 pr-4 font-medium">Times shown</th>
                  <th className="py-2 pr-4 font-medium">Clicks</th>
                  <th className="py-2 font-medium">Average position</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {(
                  [
                    ['28 days before', beforeAfter.baseline],
                    ['Since the fix', beforeAfter.observation],
                  ] as const
                ).map(([k, p]) => (
                  <tr key={k}>
                    <td className="py-2 pr-4">{k}</td>
                    <td className="py-2 pr-4">{p.impressions.toLocaleString()}</td>
                    <td className="py-2 pr-4">{p.clicks.toLocaleString()}</td>
                    <td className="py-2">{p.avg_position != null ? p.avg_position.toFixed(1) : 'Not recorded'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-secondary text-subtle">{beforeAfter.message}</p>
        </Card>
      )}

      <Card title="Share this proof" data-print="hide">
        <p className="text-reading text-subtle">
          Only you can see this page. Create a link to show it to a client. If you revoke the link, it stops working
          straight away.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {receipt.sharePath ? (
            <>
              <code className="min-w-0 break-all rounded-control border border-line bg-canvas px-3 py-2 font-evidence text-secondary">
                {receipt.sharePath}
              </code>
              <Button onClick={() => void copyShare()}>Copy link</Button>
              <Button variant="secondary" disabled={busy} onClick={() => void shareAction('revoke')}>
                Revoke link
              </Button>
            </>
          ) : (
            <Button disabled={busy || receipt.status !== 'verified_live'} onClick={() => void shareAction('share')}>
              Create share link
            </Button>
          )}
        </div>
        {error && (
          <Notice status="needs" role="alert" className="mt-4">
            <p>{error}</p>
          </Notice>
        )}
      </Card>
    </PageBody>
  )
}

function LiveCheck({ label, ev }: { label: string; ev: Evidence | null }) {
  const rows: Array<[string, string]> = ev
    ? [
        [
          'Result',
          ev.postconditionMet === true
            ? 'Correct on the live page'
            : ev.postconditionMet === false
              ? 'Not correct on the live page'
              : 'Not checked',
        ],
        ['Seen', ev.detail ?? 'Not recorded'],
        ['URL', ev.url ?? 'Not recorded'],
        ['HTTP status', ev.status != null ? String(ev.status) : 'Not recorded'],
        ['When', fullDateTime(ev.fetchedAt)],
        ['Page fingerprint', ev.bodySha256 ? `SHA-256 ${ev.bodySha256}` : 'Not recorded'],
      ]
    : []
  return (
    <div data-print="keep">
      <h3 className="text-reading font-semibold">{label}</h3>
      {ev ? (
        <dl className="mt-2 divide-y divide-line rounded-control border border-line bg-canvas font-evidence text-secondary">
          {rows.map(([k, v]) => (
            <div key={k} className="px-4 py-2.5">
              <dt className="text-subtle">{k}</dt>
              <dd className="[overflow-wrap:anywhere]">{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="mt-2 text-reading text-subtle">Not recorded.</p>
      )}
    </div>
  )
}
