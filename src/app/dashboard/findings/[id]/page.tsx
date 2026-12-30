'use client'

import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { Button, ButtonLink, TextLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Disclosure } from '@/components/ui/Disclosure'
import { EvidenceTable, PageList, showsPages } from '@/components/ui/EvidenceDrawer'
import { RawRenderedTable } from '@/components/ui/RawRenderedTable'
import { Tag } from '@/components/ui/Tag'
import { AI_LABEL, jsOnlyEvidence } from '@/lib/fix-strategies/topic-75/copy'
import { affectedPagesText } from '@/components/ui/IssueCard'
import { Loading } from '@/components/ui/Loading'
import { Notice } from '@/components/ui/Notice'
import { PageBody, PageHeader } from '@/components/ui/PageHeader'
import { usePageSite, withSite } from '@/components/ui/SitesContext'
import { StatusChip } from '@/components/ui/StatusChip'
import { canOfferFix, type UiFinding } from '@/lib/fix-strategies/findings-ui/client'
import { affectedUrlsForFinding } from '@/lib/fix-strategies/findings-ui/affected-urls'
import { fixItemTone } from '@/lib/fix-strategies/findings-ui/fix-view'
import { itemUiStep } from '@/lib/fix-strategies/findings-ui/fix-run/phases'
import {
  TONE_LABEL,
  affectedCount,
  cleanDetail,
  findingEvidence,
  findingTone,
  fullDateTime,
} from '@/lib/fix-strategies/findings-ui/site-view'
import { jurisdictionSettingsHref } from '@/lib/compliance/jurisdiction'

type FixRunItem = { itemId: string; status: string; prUrl: string | null }

type IndexDiagnosis = {
  inboundInternalLinksRaw?: number
  wordCount?: number
  canonical?: string | null
  robots?: string | null
  lastModified?: string | null
  classification?: string
  classificationDetail?: string
}

export default function FindingDetailPage() {
  const params = useParams()
  const id = String(params?.id ?? '')
  const [finding, setFinding] = useState<UiFinding | null>(null)
  const [fixRunItem, setFixRunItem] = useState<FixRunItem | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [acceptBusy, setAcceptBusy] = useState(false)
  const [acceptError, setAcceptError] = useState<string | null>(null)
  const [liveRecheck, setLiveRecheck] = useState<UiFinding['liveRecheck']>(null)
  usePageSite(finding?.siteId)

  const load = useCallback(async () => {
    if (!id) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/fix-strategies/findings/${id}`)
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error || `HTTP ${res.status}`)
      }
      const body = (await res.json()) as { finding: UiFinding; fixRunItem: FixRunItem | null }
      setFinding(body.finding)
      setFixRunItem(body.fixRunItem)
      setLiveRecheck(body.finding.liveRecheck ?? null)
      // One live look at the affected URL (cached 10 min server-side): a
      // finding fixed since the last crawl says so instead of looking stale.
      if (body.finding.status === 'open' || body.finding.status === 'regressed') {
        void fetch(`/api/fix-strategies/findings/${id}/recheck`, { method: 'POST' })
          .then((r) => (r.ok ? r.json() : null))
          .then((b: { liveRecheck?: UiFinding['liveRecheck'] } | null) => {
            if (b?.liveRecheck) setLiveRecheck(b.liveRecheck)
          })
          .catch(() => undefined)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load')
      setFinding(null)
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

  async function setAccepted(accepted: boolean) {
    if (!finding) return
    setAcceptBusy(true)
    setAcceptError(null)
    try {
      const res = await fetch(`/api/fix-strategies/findings/${finding.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accepted }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string; finding?: UiFinding }
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
      if (body.finding) setFinding(body.finding)
    } catch (e) {
      setAcceptError(e instanceof Error ? e.message : 'Update failed')
    } finally {
      setAcceptBusy(false)
    }
  }

  if (loading) return <Loading label="Loading this problem…" />
  const auditHref = withSite('/dashboard/findings', finding?.siteId)
  if (error || !finding) {
    return (
      <Notice
        status="needs"
        role="alert"
        title="This problem couldn't be loaded."
        action={
          <ButtonLink href="/dashboard/findings" variant="secondary">
            Back to Audit
          </ButtonLink>
        }
      >
        {error && <p>{error}</p>}
      </Notice>
    )
  }

  const f = finding
  const resolved = f.status === 'resolved'
  const tone = findingTone(f)
  const pages = affectedUrlsForFinding(f)
  const evidence = findingEvidence({ ...f, liveRecheck })
  const diagnosis = f.evidenceValues?.indexDiagnosis as IndexDiagnosis | null | undefined
  const js = jsOnlyEvidence(f.kind, f.evidenceValues)
  const offerFix = canOfferFix(f.surfaceClass, { paused: f.fixTypePaused })
  const leftAlone = Array.from(
    new Set(f.internalEvidence.map((e) => cleanDetail(e.whyNotFixed ?? e.detail)).filter((x): x is string => !!x)),
  )

  return (
    <PageBody narrow>
      <div>
        <PageHeader
          back={{ href: auditHref, label: 'Audit' }}
          title={f.title ?? 'Problem found'}
          titleTestId="finding-title"
          lead={f.whyItMatters}
        />
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="finding-class">
          <StatusChip status={tone} label={f.acceptedAt && !resolved ? 'Accepted' : TONE_LABEL[tone]} />
          <span className="text-secondary tabular-nums text-subtle">{affectedPagesText(affectedCount(f))}</span>
          {js && !resolved && <Tag>{AI_LABEL}</Tag>}
        </div>
      </div>

      {resolved && (
        <Notice status="live" title="Resolved" data-testid="finding-resolved">
          <p>
            The crawl{f.resolvedAt ? ` of ${fullDateTime(f.resolvedAt)}` : ''} checked this again and the
            problem was gone.
          </p>
        </Notice>
      )}
      {!resolved && liveRecheck?.conditionGone === true && (
        <Notice status="live" title="May already be fixed: recrawl to confirm" data-testid="may-be-fixed">
          <p className="break-words">
            {liveRecheck.observed} on {liveRecheck.url} (checked {fullDateTime(liveRecheck.checkedAt)}). The
            next crawl marks it resolved.
          </p>
        </Notice>
      )}
      {f.status === 'regressed' && (
        <Notice
          status="needs"
          title="This problem came back"
          action={
            f.regressionReport?.fixPrUrl ? (
              <ButtonLink href={f.regressionReport.fixPrUrl} external variant="secondary">
                Open the earlier fix{f.regressionReport.fixPrNumber != null ? ` #${f.regressionReport.fixPrNumber}` : ''}
              </ButtonLink>
            ) : undefined
          }
        >
          <p>
            An earlier crawl found it fixed. The latest crawl found the same problem again.
          </p>
        </Notice>
      )}

      {!resolved && f.whatToDo && (
        <Card title="What to do" data-testid="what-to-do">
          <p className="text-reading">{f.whatToDo}</p>
          {f.verdict === 'human-review-jurisdiction-not-set' && (
            <p className="mt-3 text-reading">
              <TextLink href={jurisdictionSettingsHref(f.siteId)}>Set the country on the Sites page</TextLink>. SEORANKO
              won&apos;t write legal text for you.
            </p>
          )}
          {offerFix && (
            <div className="mt-4">
              <ButtonLink href={auditHref}>Fix from Audit</ButtonLink>
            </div>
          )}
        </Card>
      )}

      {!resolved && f.plainChange && (
        <Card title="Proposed change" data-testid="proposed-change">
          <p className="break-words text-reading text-subtle">{f.plainChange.label}</p>
          <dl className="mt-3 grid gap-px overflow-hidden rounded-control border border-line bg-line sm:grid-cols-2">
            {(
              [
                ['Before', f.plainChange.before],
                ['After', f.plainChange.after],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="bg-canvas p-4">
                <dt className="text-secondary font-medium text-subtle">{k}</dt>
                <dd className="mt-1 whitespace-pre-wrap break-words font-evidence text-secondary [overflow-wrap:anywhere]">
                  {v}
                </dd>
              </div>
            ))}
          </dl>
          {!f.autoFixable && (
            <p className="mt-3 text-reading text-subtle">
              Shown for your decision. SEORANKO won&apos;t apply it automatically.
            </p>
          )}
        </Card>
      )}

      {!resolved && f.whyNotAutoFixed && (
        <Card title="Why SEORANKO didn't fix this">
          <p className="text-reading">{f.whyNotAutoFixed}</p>
        </Card>
      )}

      <Card title="Evidence">
        <EvidenceTable row={evidence} />
        {js?.examples.map((e) => (
          <div key={e.url} className="mt-5">
            <p className="mb-2 break-all font-evidence text-secondary">{e.url}</p>
            <RawRenderedTable raw={e.raw} rendered={e.rendered} />
            {e.linksOnlyRendered && (
              <p className="mt-2 text-secondary text-subtle">
                Links that exist only after JavaScript, for example:{' '}
                <span className="break-all font-evidence">{e.linksOnlyRendered.join(', ')}</span>
              </p>
            )}
          </div>
        ))}
        {js && (
          <p className="mt-4 text-secondary text-subtle">
            {`Compared ${js.comparedPages.toLocaleString()} of the ${js.crawledPages.toLocaleString()} pages crawled: key pages, pages that looked empty, and one page of each type.`}
          </p>
        )}
        {showsPages(pages, evidence.url) && <PageList pages={pages} />}
        {diagnosis && typeof diagnosis === 'object' && <GoogleRecord d={diagnosis} />}
      </Card>

      {f.surfaceClass === 'human-review' && !resolved && (
        <Card title={f.acceptedAt ? 'You accepted this' : 'Fine as it is?'}>
          <p className="text-reading text-subtle">
            {f.acceptedAt
              ? `Marked OK on ${fullDateTime(f.acceptedAt)}. If a later crawl sees something different, it comes back.`
              : 'If this is deliberate, mark it OK and it leaves your list. You can undo that later.'}
          </p>
          {acceptError && (
            <Notice status="needs" role="alert" className="mt-3">
              <p>{acceptError}</p>
            </Notice>
          )}
          <Button
            variant="secondary"
            className="mt-4"
            disabled={acceptBusy}
            onClick={() => void setAccepted(!f.acceptedAt)}
            data-testid="mark-as-ok"
          >
            {acceptBusy ? 'Saving…' : f.acceptedAt ? 'Undo Mark as OK' : 'Mark as OK'}
          </Button>
        </Card>
      )}

      {fixRunItem && (
        <Card title="Last fix">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <StatusChip
              status={fixItemTone(fixRunItem.status)}
              label={itemUiStep(fixRunItem.status as Parameters<typeof itemUiStep>[0])}
            />
            {fixRunItem.status === 'verified_live' && (
              <ButtonLink href={`/dashboard/receipts/${fixRunItem.itemId}`} variant="secondary">
                View proof
              </ButtonLink>
            )}
          </div>
        </Card>
      )}

      {f.sources.length > 0 && (
        <Card title={f.sources.length === 1 ? 'Source' : 'Sources'}>
          <ul className="space-y-2 text-reading">
            {f.sources.map((s) => (
              <li key={s.sourceId}>
                {s.url ? (
                  <TextLink href={s.url} external>
                    {s.section}
                  </TextLink>
                ) : (
                  s.section
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {leftAlone.length > 0 && (
        <Disclosure label="What SEORANKO checked here and left alone">
          <ul className="list-disc space-y-1 pl-5 text-reading text-subtle">
            {leftAlone.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </Disclosure>
      )}
    </PageBody>
  )
}

/** Page facts recorded next to a Search Console status. */
function GoogleRecord({ d }: { d: IndexDiagnosis }) {
  const rows: Array<[string, string]> = [
    ['Internal links to it', d.inboundInternalLinksRaw != null ? String(d.inboundInternalLinksRaw) : 'Not recorded'],
    ['Words on the page', d.wordCount != null ? String(d.wordCount) : 'Not recorded'],
    ['Canonical', d.canonical ?? 'None'],
    ['Robots setting', d.robots ?? 'None'],
    ['Last modified', d.lastModified ?? 'Not recorded'],
  ]
  return (
    <div className="mt-5">
      <p className="text-reading font-medium">
        {d.classification === 'technical_cause_found'
          ? 'We found a technical cause on this page.'
          : "We found no technical cause. Whether to index this page is Google's decision."}
      </p>
      <dl className="mt-3 divide-y divide-line rounded-control border border-line bg-canvas font-evidence text-secondary">
        {rows.map(([k, v]) => (
          <div key={k} className="grid gap-x-4 px-4 py-2.5 sm:grid-cols-[200px_1fr]">
            <dt className="text-subtle">{k}</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
