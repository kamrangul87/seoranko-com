'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { DashboardNav } from '@/components/DashboardNav'
import {
  canOfferFix,
  type UiFinding,
} from '@/lib/fix-strategies/findings-ui/client'
import { affectedUrlsForFinding } from '@/lib/fix-strategies/findings-ui/affected-urls'
import { jurisdictionSettingsHref } from '@/lib/compliance/jurisdiction'

function primarySourceForFinding(f: UiFinding) {
  const id = f.primarySourceId
  return (
    (id != null ? f.sources.find((s) => s.sourceId === id) : null) ??
    f.sources[0] ??
    null
  )
}

export default function FindingDetailPage() {
  const params = useParams()
  const id = String(params?.id ?? '')
  const [finding, setFinding] = useState<UiFinding | null>(null)
  const [fixRunItem, setFixRunItem] = useState<{
    itemId: string
    status: string
    prUrl: string | null
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [showInternal, setShowInternal] = useState(false)
  const [acceptBusy, setAcceptBusy] = useState(false)
  const [acceptError, setAcceptError] = useState<string | null>(null)
  const [liveRecheck, setLiveRecheck] = useState<UiFinding['liveRecheck']>(null)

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
      const body = (await res.json()) as {
        finding: UiFinding
        fixRunItem: { itemId: string; status: string; prUrl: string | null } | null
      }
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

  const offerFix = finding
    ? canOfferFix(finding.surfaceClass, { paused: finding.fixTypePaused })
    : false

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
      const body = (await res.json().catch(() => ({}))) as {
        error?: string
        finding?: UiFinding
      }
      if (!res.ok) {
        throw new Error(body.error || `HTTP ${res.status}`)
      }
      if (body.finding) setFinding(body.finding)
    } catch (e) {
      setAcceptError(e instanceof Error ? e.message : 'Update failed')
    } finally {
      setAcceptBusy(false)
    }
  }

  return (
    <div
      className="flex h-screen bg-[#FAFAF8] text-[#0F0F0F] overflow-hidden"
      style={{ fontFamily: "'Outfit', sans-serif", fontSize: '15px' }}
    >
      <DashboardNav />
      <main className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-8 py-8">
          <Link
            href="/dashboard/findings"
            className="text-sm text-[#6B6B6B] hover:text-[#0F0F0F]"
          >
            ← Findings
          </Link>

          {loading && (
            <div className="mt-6 h-40 rounded-[10px] bg-white border border-[#E8E8E4] animate-pulse" />
          )}
          {error && (
            <div className="mt-6 rounded-[10px] border border-red-100 bg-red-50 text-red-800 px-4 py-3 text-sm">
              {error}
            </div>
          )}

          {finding && (
            <div className="mt-6 space-y-6">
              <header>
                <p className="text-xs uppercase tracking-wide text-[#9B9B9B] mb-1" data-testid="finding-class">
                  {finding.findingClass === 'BLOCKS_INDEXING'
                    ? 'Blocks indexing'
                    : finding.findingClass === 'ENHANCEMENT'
                      ? 'Optional rich-result markup'
                      : "Doesn't block indexing"}
                  {' · '}
                  Affects {Math.max(finding.affectedUrlCount || 1, 1)} page
                  {Math.max(finding.affectedUrlCount || 1, 1) === 1 ? '' : 's'}
                </p>
                {finding.title && (
                  <h1 className="text-xl font-semibold text-[#0F0F0F] mb-1" data-testid="finding-title">
                    {finding.title}
                  </h1>
                )}
                {finding.whyItMatters && (
                  <p className="text-sm text-[#333] mb-3">{finding.whyItMatters}</p>
                )}
                {finding.status === 'resolved' && (
                  <div
                    className="mb-3 rounded-[10px] border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
                    data-testid="finding-resolved"
                  >
                    <p className="font-semibold">Resolved</p>
                    <p className="mt-1">
                      The crawl
                      {finding.resolvedAt ? ` of ${new Date(finding.resolvedAt).toLocaleString()}` : ''} re-checked
                      this and found it fixed.
                    </p>
                  </div>
                )}
                {finding.status !== 'resolved' && liveRecheck?.conditionGone === true && (
                  <div
                    className="mb-3 rounded-[10px] border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
                    data-testid="may-be-fixed"
                  >
                    <p className="font-semibold">May already be fixed: recrawl to confirm</p>
                    <p className="mt-1">
                      {liveRecheck.observed} on {liveRecheck.url} (checked{' '}
                      {new Date(liveRecheck.checkedAt).toLocaleString()}). The next crawl marks it resolved.
                    </p>
                  </div>
                )}
                {finding.status === 'regressed' && (
                  <div className="mb-3 rounded-[10px] border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                    <p className="font-semibold tracking-wide">
                      {finding.regressionReport?.headline ?? 'REGRESSION'}
                    </p>
                    <p className="mt-1 leading-relaxed">
                      {finding.regressionReport?.detail ??
                        'This finding previously resolved and the condition has reappeared — same finding, not a new one.'}
                    </p>
                    {finding.regressionReport?.fixPrUrl && (
                      <p className="mt-2">
                        Fix PR:{' '}
                        <a
                          href={finding.regressionReport.fixPrUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline text-[#FF6B2C]"
                        >
                          {finding.regressionReport.fixPrNumber != null
                            ? `#${finding.regressionReport.fixPrNumber}`
                            : finding.regressionReport.fixPrUrl}
                        </a>
                        {' — '}fix was reverted or undone.
                      </p>
                    )}
                  </div>
                )}
                {finding.ownerPlainEnglish && (
                  <p className="text-lg text-[#0F0F0F] leading-snug mb-2">
                    {finding.ownerPlainEnglish}
                  </p>
                )}
                {(() => {
                  const row = primarySourceForFinding(finding)
                  if (!row?.url) return null
                  return (
                    <p className="mt-3 text-xs text-[#6B6B6B]">
                      Source:{' '}
                      <a
                        href={row.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[#FF6B2C] hover:underline"
                      >
                        {row.section}
                      </a>
                    </p>
                  )
                })()}
                {(() => {
                  const urls = affectedUrlsForFinding(finding)
                  const multi = finding.rolledUp || urls.length > 1
                  if (multi) {
                    return (
                      <div className="mt-2">
                        <p className="text-[#6B6B6B]">
                          {finding.declarationSite ? (
                            <>
                              Component{' '}
                              <span className="font-mono text-[#0F0F0F]">
                                {finding.declarationSite}
                              </span>
                              {' · '}
                            </>
                          ) : null}
                          {finding.affectedUrlCount} URLs affected
                        </p>
                        <ul className="mt-2 space-y-1 text-sm font-mono text-[#6B6B6B]">
                          {urls.map((url) => (
                            <li key={url} className="break-all">
                              {url}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )
                  }
                  return (
                    finding.pageUrl && (
                      <p className="text-[#6B6B6B] mt-2 break-all">
                        {finding.pageUrl}
                      </p>
                    )
                  )
                })()}
              </header>

              <section className="rounded-[10px] border border-[#E8E8E4] bg-white p-5">
                <h2 className="text-sm font-medium mb-2">Observation</h2>
                <p className="text-[#6B6B6B] leading-relaxed">{finding.detail}</p>
                {finding.evidenceValues && (
                  <dl className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    {finding.evidenceValues.left != null && (
                      <div className="rounded-md border border-[#E8E8E4] p-3">
                        <dt className="text-xs text-[#9B9B9B] mb-1">
                          {finding.evidenceValues.leftLabel ?? 'Left'}
                        </dt>
                        <dd className="font-mono break-all">
                          {finding.evidenceValues.left}
                        </dd>
                      </div>
                    )}
                    {finding.evidenceValues.right != null && (
                      <div className="rounded-md border border-[#E8E8E4] p-3">
                        <dt className="text-xs text-[#9B9B9B] mb-1">
                          {finding.evidenceValues.rightLabel ?? 'Right'}
                        </dt>
                        <dd className="font-mono break-all">
                          {finding.evidenceValues.right}
                        </dd>
                      </div>
                    )}
                  </dl>
                )}
                {(() => {
                  const d = finding.evidenceValues?.indexDiagnosis as
                    | {
                        inboundInternalLinksRaw?: number
                        wordCount?: number
                        canonical?: string | null
                        robots?: string | null
                        lastModified?: string | null
                        classification?: string
                        classificationDetail?: string
                        technicalCauses?: string[]
                      }
                    | null
                    | undefined
                  if (!d || typeof d !== 'object') return null
                  return (
                    <div className="mt-4 rounded-md border border-[#E8E8E4] p-4">
                      <h3 className="text-xs uppercase tracking-wide text-[#9B9B9B] mb-3">
                        Index Diagnosis
                      </h3>
                      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                        <div>
                          <dt className="text-xs text-[#9B9B9B]">
                            Inbound internal links (raw HTML)
                          </dt>
                          <dd className="font-mono">
                            {d.inboundInternalLinksRaw ?? '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-[#9B9B9B]">Word count</dt>
                          <dd className="font-mono">{d.wordCount ?? '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-[#9B9B9B]">Canonical</dt>
                          <dd className="font-mono break-all">
                            {d.canonical ?? 'none'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-[#9B9B9B]">Robots</dt>
                          <dd className="font-mono break-all">
                            {d.robots ?? 'none'}
                          </dd>
                        </div>
                        <div className="sm:col-span-2">
                          <dt className="text-xs text-[#9B9B9B]">
                            Last modified
                          </dt>
                          <dd className="font-mono">
                            {d.lastModified ?? 'unknown'}
                          </dd>
                        </div>
                      </dl>
                      <p className="mt-3 text-sm text-[#0F0F0F]">
                        {d.classification === 'technical_cause_found'
                          ? 'Technical cause found'
                          : 'No technical blocker found – Google\'s quality or priority decision'}
                      </p>
                      {d.classificationDetail && (
                        <p className="mt-1 text-sm text-[#6B6B6B]">
                          {d.classificationDetail}
                        </p>
                      )}
                      <p className="mt-2 text-xs text-[#9B9B9B]">
                        Never promises indexing.
                      </p>
                    </div>
                  )
                })()}
                {finding.evidenceValues?.relatedFindings &&
                  finding.evidenceValues.relatedFindings.length > 0 && (
                    <div className="mt-4">
                      <h3 className="text-xs uppercase tracking-wide text-[#9B9B9B] mb-2">
                        Related evidence
                        {finding.evidenceValues.rootCause
                          ? ` · ${finding.evidenceValues.rootCause}`
                          : ''}
                      </h3>
                      <ul className="space-y-2 text-sm">
                        {finding.evidenceValues.relatedFindings.map((r, i) => (
                          <li
                            key={`${r.topicId}-${r.verdict}-${i}`}
                            className="rounded-md border border-[#E8E8E4] p-3"
                          >
                            <p className="font-mono text-xs text-[#6B6B6B]">
                              Topic {r.topicId} · {r.verdict}
                              {r.relationship ? ` · ${r.relationship}` : ''}
                            </p>
                            {r.pageUrl && (
                              <p className="font-mono text-xs break-all mt-1">
                                {r.pageUrl}
                              </p>
                            )}
                            <p className="text-[#6B6B6B] mt-1">{r.detail}</p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
              </section>

              {finding.status !== 'resolved' && finding.plainChange && (
                <section className="rounded-[10px] border border-[#E8E8E4] bg-white p-5" data-testid="proposed-change">
                  <h2 className="text-sm font-medium mb-2">Proposed change</h2>
                  <p className="text-sm text-[#0F0F0F]">
                    {finding.plainChange.label}:{' '}
                    <span className="font-mono text-red-700">{finding.plainChange.before}</span>
                    {' → '}
                    <span className="font-mono text-emerald-700">{finding.plainChange.after}</span>
                  </p>
                  {!finding.autoFixable && (
                    <p className="text-sm text-[#6B6B6B] mt-2">
                      Shown for your decision: SEORANKO won&apos;t apply it automatically.
                    </p>
                  )}
                </section>
              )}

              {finding.status !== 'resolved' && finding.whatToDo && (
                <section className="rounded-[10px] border border-[#E8E8E4] bg-white p-5" data-testid="what-to-do">
                  <h2 className="text-sm font-medium mb-2">What to do</h2>
                  <p className="text-[#0F0F0F] leading-relaxed">{finding.whatToDo}</p>
                </section>
              )}

              {!finding.plainChange &&
                (finding.surfaceClass === 'human-review' ||
                  finding.surfaceClass === 'finding') &&
                !finding.acceptedAt && (
                  <section className="rounded-[10px] border border-amber-100 bg-amber-50 p-5">
                    <h2 className="text-sm font-medium mb-2 text-amber-950">
                      Awaiting your decision
                    </h2>
                    <p className="text-sm text-amber-900/80">
                      {finding.whyNotAutoFixed ||
                        'This finding is not auto-fixable. Review the observation and evidence above — no change will be applied until you decide.'}
                    </p>
                    {finding.verdict ===
                      'human-review-jurisdiction-not-set' && (
                      <p className="text-sm mt-3">
                        <Link
                          href={jurisdictionSettingsHref(finding.siteId)}
                          className="underline text-amber-950"
                        >
                          Set jurisdiction in Sites settings
                        </Link>
                        {' — '}
                        SEORANKO will not write legal text automatically.
                      </p>
                    )}
                  </section>
                )}

              {finding.surfaceClass === 'human-review' && (
                <section className="rounded-[10px] border border-[#E8E8E4] bg-white p-5">
                  <h2 className="text-sm font-medium mb-2">
                    {finding.acceptedAt
                      ? 'Reviewed and accepted'
                      : 'Human review'}
                  </h2>
                  {finding.acceptedAt ? (
                    <p className="text-sm text-[#6B6B6B] mb-3">
                      Marked OK
                      {finding.acceptedAt
                        ? ` on ${new Date(finding.acceptedAt).toLocaleString()}`
                        : ''}
                      . If this page&apos;s observation changes on a later
                      crawl, it returns to Needs you.
                    </p>
                  ) : (
                    <p className="text-sm text-[#6B6B6B] mb-3">
                      If this is acceptable for your site, mark it OK. You can
                      reverse that later.
                    </p>
                  )}
                  {acceptError && (
                    <p className="text-sm text-red-600 mb-2" role="alert">
                      {acceptError}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={acceptBusy}
                    onClick={() => void setAccepted(!finding.acceptedAt)}
                    className="px-4 py-2 rounded-lg bg-[#0F0F0F] text-white text-sm font-medium disabled:opacity-50"
                    data-testid="mark-as-ok"
                  >
                    {acceptBusy
                      ? 'Saving…'
                      : finding.acceptedAt
                        ? 'Undo Mark as OK'
                        : 'Mark as OK'}
                  </button>
                </section>
              )}

              {finding.status !== 'resolved' && finding.whyNotAutoFixed && (
                <section className="rounded-[10px] border border-[#E8E8E4] bg-white p-5">
                  <h2 className="text-sm font-medium mb-2">
                    Why SEORANKO did not fix this
                  </h2>
                  <p className="text-[#6B6B6B] leading-relaxed">
                    {finding.whyNotAutoFixed}
                  </p>
                </section>
              )}

              <section className="rounded-[10px] border border-[#E8E8E4] bg-white p-5">
                <h2 className="text-sm font-medium mb-3">Sources</h2>
                {finding.sources.length === 0 ? (
                  <p className="text-sm text-[#9B9B9B]">
                    No primary source rows linked for this dossier yet.
                  </p>
                ) : (
                  <ul className="space-y-3">
                    {finding.sources.map((s) => (
                      <li key={s.sourceId} className="text-sm">
                        {s.url ? (
                          <a
                            href={s.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[#FF6B2C] hover:underline break-all"
                          >
                            {s.url}
                          </a>
                        ) : (
                          <span className="text-[#6B6B6B]">
                            Product / absence-of-spec (#{s.sourceId})
                          </span>
                        )}
                        <p className="text-[#6B6B6B] mt-0.5">
                          {s.section}
                          {s.verifiedOn ? ` · verified ${s.verifiedOn}` : ''}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="rounded-[10px] border border-[#E8E8E4] bg-white p-5">
                <button
                  type="button"
                  className="text-sm text-[#6B6B6B] hover:text-[#0F0F0F]"
                  onClick={() => setShowInternal((v) => !v)}
                >
                  {showInternal ? 'Hide' : 'Show'} what SEORANKO checked and left
                  alone
                  {finding.internalEvidence.length > 0
                    ? ` (${finding.internalEvidence.length})`
                    : ''}
                </button>
                {showInternal && (
                  <ul className="mt-3 space-y-2 text-sm">
                    {finding.internalEvidence.length === 0 ? (
                      <li className="text-[#9B9B9B]">
                        No suppress / ok / route rows attached to this finding.
                      </li>
                    ) : (
                      finding.internalEvidence.map((e, i) => (
                        <li
                          key={`${e.verdict}-${i}`}
                          className="rounded-md border border-[#E8E8E4] bg-[#F4F4F2] px-3 py-2"
                        >
                          <p className="text-[#0F0F0F] leading-snug">
                            {e.whyNotFixed ?? e.detail}
                          </p>
                          <p className="font-mono text-xs text-[#6B6B6B] mt-1">
                            {e.verdict}
                          </p>
                          {e.detail && e.whyNotFixed && e.detail !== e.whyNotFixed && (
                            <p className="text-[#6B6B6B] mt-1 text-xs">
                              {e.detail}
                            </p>
                          )}
                        </li>
                      ))
                    )}
                  </ul>
                )}
              </section>

              <div className="flex flex-wrap gap-3">
                {offerFix ? (
                  <Link
                    href="/dashboard/findings"
                    className="inline-flex items-center px-4 py-2 rounded-md bg-[#FF6B2C] text-white text-sm font-medium hover:opacity-90"
                    title="Fixes run per site from the Audit page (Fix my site)"
                  >
                    Fix from Audit
                  </Link>
                ) : (
                  <span
                    className="inline-flex items-center px-4 py-2 rounded-md border border-[#E8E8E4] text-[#9B9B9B] text-sm"
                    title="Report-only and human-review findings do not offer auto-apply"
                  >
                    No auto-fix
                  </span>
                )}
                {fixRunItem && (
                  <span className="text-sm text-[#6B6B6B] self-center">
                    Last fix:{' '}
                    {fixRunItem.status === 'verified_live' ? (
                      <Link
                        href={`/dashboard/receipts/${fixRunItem.itemId}`}
                        className="underline"
                      >
                        verified live — view proof
                      </Link>
                    ) : (
                      fixRunItem.status.replace(/_/g, ' ')
                    )}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
