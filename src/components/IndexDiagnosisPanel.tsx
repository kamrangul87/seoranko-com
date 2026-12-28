'use client'

import { Fragment, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import type { IndexDiagnosisResult, InboundLinkEvidence } from '@/lib/index-diagnosis/types'
import { CRAWLER_JS_LIMITATION } from '@/lib/index-diagnosis/fix-agent-issues'
import { lookupManualFixForUrl, resolveManualFixForTask } from '@/lib/index-diagnosis/manual-fixes'
import { ManualFixPanel } from '@/components/ManualFixPanel'
import { deltaReasonLabel, type InspectionDelta } from '@/lib/gsc/inspection-deltas'
import { GooglesViewCard } from '@/components/google-status/GooglesViewCard'

const EXCLUDE_LABELS: Record<string, string> = {
  ROBOTS_DISALLOWED: 'Robots.txt disallowed',
  META_NOINDEX: 'Meta noindex',
  X_ROBOTS_NOINDEX: 'X-Robots noindex',
  NON_200: 'Non-200 HTTP',
  DEPTH_LIMIT: 'Depth limit',
  TIMEOUT: 'Timeout',
  PLAN_LIMIT: 'Plan limit',
  REDIRECT_CHAIN: 'Redirect chain',
  NOT_REACHED: 'Not reached',
}

function verdictColor(v: string): string {
  if (v === 'INDEXABLE') return 'text-ink bg-canvas'
  if (v === 'BLOCKED') return 'text-needs bg-needs-bg'
  return 'text-needs bg-needs-bg'
}

function ExcludedByReasonList({
  coverage,
}: {
  coverage: IndexDiagnosisResult['coverage']
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ NON_200: true })
  const excludedReasons = Object.entries(coverage.excludedByReason).filter(([, n]) => n > 0)

  if (excludedReasons.length === 0) return null

  return (
    <div className="mb-3">
      <div className="text-secondary font-medium text-subtle  mb-1">Excluded by reason</div>
      <ul className="text-reading space-y-2">
        {excludedReasons.map(([reason, count]) => {
          const items = coverage.excluded.filter((e) => e.reason === reason)
          const isOpen = expanded[reason] ?? false
          return (
            <li key={reason}>
              <button
                type="button"
                onClick={() => setExpanded((prev) => ({ ...prev, [reason]: !isOpen }))}
                className="min-h-[40px] text-left w-full flex items-center gap-2 hover:text-ink"
              >
                <span className="text-subtle w-4 shrink-0">{isOpen ? '▾' : '▸'}</span>
                <span>
                  {EXCLUDE_LABELS[reason] || reason}: <span className="font-medium">{count}</span>
                </span>
              </button>
              {isOpen && (
                <ul className="mt-1 ml-6 space-y-1 text-secondary font-evidence text-subtle max-h-48 overflow-y-auto">
                  {items.map((e) => (
                    <li key={`${e.url}-${e.evidence}`} className="break-all">
                      <a href={e.url} className="text-ink underline" target="_blank" rel="noreferrer">
                        {e.url}
                      </a>
                      {e.httpStatus != null && (
                        <span className="text-needs font-semibold"> — HTTP {e.httpStatus}</span>
                      )}
                      {!e.httpStatus && <span> — {e.evidence}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function googleViewLabel(row: {
  coverage_state?: string | null
  verdict?: string | null
} | null): string {
  if (!row) return '—'
  if (row.coverage_state) return row.coverage_state
  if (row.verdict) return row.verdict
  return 'Inspected'
}

export function IndexDiagnosisPanel({
  data,
  siteId,
  cmsConnected,
  connectedPlatform,
  onRegenerateSitemap,
  fixRunning,
}: {
  data: IndexDiagnosisResult
  siteId?: string
  cmsConnected?: boolean
  /** CMS/platform from site-connection (e.g. github, wordpress) — drives ManualFixPanel tabs. */
  connectedPlatform?: string | null
  onRegenerateSitemap?: () => void
  fixRunning?: boolean
}) {
  const { coverage, verdict, pages, cohorts, followUpTasks, sitemapDrift, crawlerJsLimitation } =
    data
  const topCauses = verdict.topCauses
  const [expandedFix, setExpandedFix] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {}
    for (const t of followUpTasks) {
      if (t.kind === 'canonical' || t.kind === 'non_200') initial[t.id] = true
    }
    return initial
  })
  const [urlLookup, setUrlLookup] = useState('')
  const [lookupFix, setLookupFix] = useState<ReturnType<typeof lookupManualFixForUrl>>(null)
  const [lookupMessage, setLookupMessage] = useState<string | null>(null)
  const [inspectionsByUrl, setInspectionsByUrl] = useState<
    Record<
      string,
      {
        coverage_state: string | null
        verdict: string | null
        deltas: InspectionDelta[]
        inspected_at?: string
      }
    >
  >({})
  const [inspectionQuota, setInspectionQuota] = useState<{
    requests_used?: number
    exhausted_at?: string | null
    deferred?: number
  } | null>(null)
  const [deferredPending, setDeferredPending] = useState(0)
  const [inspectionBusy, setInspectionBusy] = useState(false)
  const [inspectionMessage, setInspectionMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!siteId) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`/api/gsc/inspections?siteId=${encodeURIComponent(siteId)}`)
        const json = await res.json().catch(() => ({}))
        if (!res.ok || cancelled) return
        const map: typeof inspectionsByUrl = {}
        for (const row of json.inspections || []) {
          if (!row?.url) continue
          let key = row.url as string
          try {
            key = new URL(row.url).href.replace(/\/$/, '')
          } catch {
            /* keep */
          }
          map[key] = {
            coverage_state: row.coverage_state ?? null,
            verdict: row.verdict ?? null,
            deltas: Array.isArray(row.deltas) ? row.deltas : [],
            inspected_at: row.inspected_at,
          }
          // Also key by path-normalized variants the table may use
          map[row.url] = map[key]
        }
        setInspectionsByUrl(map)
        setInspectionQuota(json.quota || null)
        setDeferredPending(Number(json.deferredPending ?? 0))
      } catch {
        /* non-fatal */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [siteId])

  const inspectionLookup = useMemo(() => {
    return (url: string) => {
      if (inspectionsByUrl[url]) return inspectionsByUrl[url]
      try {
        const href = new URL(url).href.replace(/\/$/, '')
        if (inspectionsByUrl[href]) return inspectionsByUrl[href]
        if (inspectionsByUrl[`${href}/`]) return inspectionsByUrl[`${href}/`]
      } catch {
        /* ignore */
      }
      return null
    }
  }, [inspectionsByUrl])

  async function runInspectionSync() {
    if (!siteId) return
    setInspectionBusy(true)
    setInspectionMessage(null)
    try {
      const res = await fetch('/api/gsc/inspections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Inspection sync failed')
      setInspectionMessage(
        `Inspected ${json.result?.inspected ?? 0} URL(s)` +
          (json.result?.deferred ? `, deferred ${json.result.deferred}` : '') +
          `. Remaining daily budget: ${json.result?.remainingBudget ?? '—'}.` +
          (json.result?.stoppedReason ? ` Stopped: ${json.result.stoppedReason}.` : ''),
      )
      // Reload latest
      const reload = await fetch(`/api/gsc/inspections?siteId=${encodeURIComponent(siteId)}`)
      const data = await reload.json().catch(() => ({}))
      if (reload.ok) {
        const map: typeof inspectionsByUrl = {}
        setDeferredPending(Number(data.deferredPending ?? 0))
        for (const row of data.inspections || []) {
          if (!row?.url) continue
          map[row.url] = {
            coverage_state: row.coverage_state ?? null,
            verdict: row.verdict ?? null,
            deltas: Array.isArray(row.deltas) ? row.deltas : [],
            inspected_at: row.inspected_at,
          }
        }
        setInspectionsByUrl(map)
        setInspectionQuota(data.quota || null)
      }
    } catch (err) {
      setInspectionMessage(err instanceof Error ? err.message : 'Inspection sync failed')
    } finally {
      setInspectionBusy(false)
    }
  }

  function toggleFix(taskId: string) {
    setExpandedFix((prev) => ({ ...prev, [taskId]: !prev[taskId] }))
  }

  function inboundMapFromData(): Map<string, InboundLinkEvidence[]> {
    return new Map(Object.entries(data.inboundLinksByUrl || {}).map(([k, v]) => [k, v]))
  }

  function runUrlLookup() {
    const trimmed = urlLookup.trim()
    if (!trimmed) return
    const fix = lookupManualFixForUrl(trimmed, data, inboundMapFromData())
    setLookupFix(fix)
    setLookupMessage(fix ? null : 'No manual fix found for this URL in the current crawl.')
  }

  return (
    <div className="space-y-4">
      <div className="border border-line rounded-card p-4 bg-surface">
        <h2 className="font-medium mb-2">Index Diagnosis</h2>
        <p className="text-reading text-ink leading-relaxed">{verdict.headline}</p>
        {topCauses.length > 0 && (
          <ol className="mt-3 space-y-2 list-decimal list-inside text-reading">
            {topCauses.map((c) => (
              <li key={c.cause}>
                <span className="font-medium">{c.cause}</span>
                {' — '}
                {c.affectedUrlCount} URL{c.affectedUrlCount !== 1 ? 's' : ''}. Example:{' '}
                <a href={c.exampleUrl} className="text-ink underline break-all" target="_blank" rel="noreferrer">
                  {c.exampleUrl}
                </a>
                <div className="text-secondary text-subtle ml-5 mt-0.5 font-evidence">{c.exampleEvidence}</div>
              </li>
            ))}
          </ol>
        )}
        <div className="flex flex-wrap gap-3 mt-3 text-secondary text-subtle">
          <span>{verdict.indexableCount} indexable</span>
          <span>{verdict.blockedCount} blocked</span>
          <span>{verdict.atRiskCount} at risk</span>
          <span>· {coverage.fetchedCount} pages crawled</span>
        </div>
      </div>

      {siteId && <GooglesViewCard siteId={siteId} />}

      {sitemapDrift?.hasDrift && (
        <div className="border border-line rounded-card p-4 bg-needs-bg">
          <h2 className="font-medium mb-1">Sitemap drift detected</h2>
          <p className="text-reading text-subtle mb-2">
            Your live sitemap ({sitemapDrift.liveSitemapEvidence}) does not match this crawl.
            {sitemapDrift.missingFromLive.length > 0 && (
              <>
                {' '}
                {sitemapDrift.missingFromLive.length} URL(s) in the generated sitemap missing from live:
              </>
            )}
            {sitemapDrift.deadInLive.length > 0 && (
              <>
                {' '}
                {sitemapDrift.deadInLive.length} dead/stale URL(s) still listed
                {sitemapDrift.deadInLive.length <= 8
                  ? `: ${sitemapDrift.deadInLive.join(', ')}`
                  : ` (e.g. ${sitemapDrift.deadInLive.slice(0, 3).join(', ')}…)`}
                .
              </>
            )}
            {sitemapDrift.liveHealthFailures.length > 0 && (
              <> {sitemapDrift.liveHealthFailures.length} deployed URL(s) not returning HTTP 200.</>
            )}
            {sitemapDrift.noindexContradictions.length > 0 && (
              <> {sitemapDrift.noindexContradictions.length} noindex contradiction(s).</>
            )}
            {!sitemapDrift.liveSitemapFetched && <> No live sitemap found.</>}
          </p>
          {sitemapDrift.missingFromLive.length > 0 && (
            <ul className="text-secondary font-evidence text-needs mb-2 max-h-24 overflow-y-auto space-y-0.5">
              {sitemapDrift.missingFromLive.map((u) => (
                <li key={u} className="break-all">
                  {u}
                </li>
              ))}
            </ul>
          )}
          {sitemapDrift.deadInLive.length > 0 && (
            <ul className="text-secondary font-evidence text-needs mb-2 max-h-24 overflow-y-auto space-y-0.5">
              {sitemapDrift.deadInLive.map((u) => (
                <li key={`dead-${u}`} className="break-all">
                  dead/stale: {u}
                </li>
              ))}
            </ul>
          )}
          {sitemapDrift.sitemapExcludedUrls && sitemapDrift.sitemapExcludedUrls.length > 0 && (
            <p className="text-secondary text-subtle mb-2">
              Not a drift issue: {sitemapDrift.sitemapExcludedUrls.length} indexable URL(s) omitted from the sitemap
              as canonical duplicates (e.g.{' '}
              {sitemapDrift.sitemapExcludedUrls
                .map((e) => `${e.url.replace(/^https?:\/\/[^/]+/, '')} → ${e.keptUrl.replace(/^https?:\/\/[^/]+/, '')}`)
                .join(', ')}
              ).
            </p>
          )}
          {sitemapDrift.liveHealthFailures.length > 0 && (
            <ul className="text-secondary font-evidence text-needs mb-2 max-h-24 overflow-y-auto space-y-0.5">
              {sitemapDrift.liveHealthFailures.slice(0, 8).map((f) => (
                <li key={f.url} className="break-all">
                  {f.url}
                  {f.error ? ` — ${f.error}` : ` — HTTP ${f.httpStatus}`}
                </li>
              ))}
            </ul>
          )}
          {sitemapDrift.noindexContradictions.length > 0 && (
            <p className="text-secondary text-needs mb-2">
              Noindex in sitemap: either remove the URL from sitemap.xml, or remove the noindex directive from the
              page — whichever matches your intent.
            </p>
          )}
          <p className="text-secondary text-subtle mb-3">
            This check runs automatically on every audit. Until the live file is replaced, this finding will keep
            resurfacing.
          </p>
          <div className="flex flex-wrap gap-2">
            {cmsConnected && onRegenerateSitemap && (
              <button
                type="button"
                onClick={onRegenerateSitemap}
                disabled={fixRunning}
                className="min-h-[40px] text-secondary px-3 py-1.5 rounded-control bg-ink text-surface disabled:opacity-50"
              >
                {fixRunning ? 'Applying…' : 'Regenerate & apply'}
              </button>
            )}
            <Link
              href={`/dashboard/sitemap?domain=${encodeURIComponent(coverage.domain)}`}
              className="min-h-[40px] text-secondary px-3 py-1.5 rounded-control border border-line bg-surface text-ink"
            >
              {cmsConnected ? 'Preview sitemap' : 'Regenerate (Copy/Download)'}
            </Link>
          </div>
          {!cmsConnected && (
            <p className="text-secondary text-needs mt-2">
              Connect GitHub in Settings to auto-commit an updated sitemap.xml, or use Copy/Download from the Sitemap
              tool.
            </p>
          )}
        </div>
      )}

      <div className="border border-line rounded-card p-4 bg-surface">
        <h2 className="font-medium mb-2">Crawl coverage</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-reading mb-3">
          <div>
            <div className="text-title-section font-semibold">{coverage.discoveredCount}</div>
            <div className="text-secondary text-subtle">URLs discovered</div>
          </div>
          <div>
            <div className="text-title-section font-semibold">{coverage.fetchedCount}</div>
            <div className="text-secondary text-subtle">URLs fetched</div>
          </div>
          <div>
            <div className="text-title-section font-semibold">{coverage.excluded.length}</div>
            <div className="text-secondary text-subtle">URLs excluded</div>
          </div>
          <div>
            <div className="text-secondary text-subtle">Crawl stopped</div>
            <div className="text-reading font-medium">{coverage.terminationReason.replace(/_/g, ' ').toLowerCase()}</div>
          </div>
        </div>
        <p className="text-secondary text-subtle mb-2">
          {coverage.fetchedCount} URL{coverage.fetchedCount !== 1 ? 's' : ''} fetched and analysed above.
          {coverage.discoveredCount > coverage.fetchedCount && (
            <>
              {' '}
              {coverage.discoveredCount - coverage.fetchedCount} additional URL
              {coverage.discoveredCount - coverage.fetchedCount !== 1 ? 's' : ''} discovered but not fetched
              {coverage.excludedByReason.NON_200 > 0
                ? ` (${coverage.excludedByReason.NON_200} returned non-200)`
                : ''}
              .
            </>
          )}
        </p>
        <p className="text-secondary text-subtle mb-2">{coverage.terminationEvidence}</p>
        <p className="text-secondary text-subtle mb-2">{coverage.robotsTxtEvidence}</p>
        <ExcludedByReasonList coverage={coverage} />
        <div className="grid sm:grid-cols-2 gap-3 text-secondary">
          {coverage.sitemapOnlyUrls.length > 0 && (
            <div>
              <div className="font-medium mb-1">In sitemap, not linked internally ({coverage.sitemapOnlyUrls.length})</div>
              {(crawlerJsLimitation ?? true) && (
                <p className="text-secondary text-needs bg-needs-bg border border-line rounded px-2 py-1.5 mb-2">
                  {CRAWLER_JS_LIMITATION}
                </p>
              )}
              <ul className="text-subtle max-h-32 overflow-y-auto space-y-0.5">
                {coverage.sitemapOnlyUrls.map((u) => (
                  <li key={u} className="break-all">{u}</li>
                ))}
              </ul>
            </div>
          )}
          {coverage.linkedOnlyUrls.length > 0 && (
            <div>
              <div className="font-medium mb-1 flex flex-wrap items-center gap-2">
                Linked, absent from sitemap ({coverage.linkedOnlyUrls.length})
                <Link
                  href={`/dashboard/sitemap?domain=${encodeURIComponent(coverage.domain)}`}
                  className="text-ink underline font-normal"
                >
                  Open Sitemap Generator
                </Link>
              </div>
              <ul className="text-subtle max-h-32 overflow-y-auto space-y-0.5">
                {coverage.linkedOnlyUrls.map((u) => (
                  <li key={u} className="break-all">{u}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      {followUpTasks.length > 0 && (
        <div className="border border-line rounded-card p-4 bg-canvas">
          <h2 className="font-medium mb-2">Recommended site fixes</h2>
          <p className="text-secondary text-subtle mb-3">
            Mechanical follow-ups from this crawl — apply on your live site (not auto-fixed by SEORANKO).
          </p>

          <div className="mb-4 p-3 rounded-control bg-surface border border-line">
            <div className="text-secondary font-medium text-ink mb-1">Manual fix lookup</div>
            <p className="text-secondary text-subtle mb-2">Paste any URL from this crawl to get step-by-step or paste-and-fix guidance.</p>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={urlLookup}
                onChange={(e) => setUrlLookup(e.target.value)}
                placeholder="https://example.com/page or /path"
                className="min-h-[40px] flex-1 min-w-[200px] text-reading border border-line rounded-control px-2 py-1.5"
              />
              <button
                type="button"
                onClick={runUrlLookup}
                className="min-h-[40px] text-reading px-3 py-1.5 rounded-control bg-ink text-surface"
              >
                Get manual fix
              </button>
            </div>
            {lookupMessage && <p className="text-secondary text-subtle mt-2">{lookupMessage}</p>}
            {lookupFix && (
              <ManualFixPanel
                fix={lookupFix}
                siteId={siteId}
                connectedPlatform={connectedPlatform}
              />
            )}
          </div>

          <ul className="space-y-3 text-reading">
            {followUpTasks.map((t) => {
              const fix = resolveManualFixForTask(t, data, inboundMapFromData())
              const isOpen = expandedFix[t.id] ?? (t.kind === 'canonical' || t.kind === 'non_200')
              const isSitemapGap = t.kind === 'sitemap_gap' || t.id === 'sitemap-missing-linked-urls'
              return (
                <li key={t.id} className="border border-line rounded-control px-3 py-2 bg-surface">
                  <div className="font-medium">{t.title}</div>
                  <div className="text-subtle mt-0.5">{t.detail}</div>
                  <div className="text-secondary font-evidence text-subtle mt-1">{t.evidence}</div>
                  {isSitemapGap && (
                    <Link
                      href={`/dashboard/sitemap?domain=${encodeURIComponent(coverage.domain)}`}
                      className="min-h-[40px] inline-flex items-center mt-2 text-secondary px-3 py-1.5 rounded-control bg-ink text-surface"
                    >
                      Open Sitemap Generator
                    </Link>
                  )}
                  {t.affectedUrls.length > 0 && (
                    <ul className="mt-2 text-secondary space-y-0.5">
                      {t.affectedUrls.map((u) => (
                        <li key={u} className="break-all">
                          <a href={u} className="text-ink underline" target="_blank" rel="noreferrer">
                            {u}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                  {fix && !isSitemapGap && (
                    <>
                      <button
                        type="button"
                        onClick={() => toggleFix(t.id)}
                        className="min-h-[40px] mt-2 text-secondary text-ink underline"
                      >
                        {isOpen ? 'Hide manual fix' : 'Get manual fix'}
                      </button>
                      {isOpen && (
                        <ManualFixPanel
                          fix={fix}
                          siteId={siteId}
                          connectedPlatform={connectedPlatform}
                        />
                      )}
                    </>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {cohorts.filter((c) => c.flagged).length > 0 && (
        <div className="border border-line rounded-card p-4 bg-needs-bg">
          <h2 className="font-medium mb-2">Flagged cohorts</h2>
          <ul className="space-y-2 text-reading">
            {cohorts
              .filter((c) => c.flagged)
              .slice(0, 8)
              .map((c) => (
                <li key={c.cohortId}>
                  <div className="font-medium">{c.label}</div>
                  <div className="text-secondary text-subtle">
                    {c.size} URLs · median depth {c.medianDepth} · median links in {c.medianInternalLinksIn} ·{' '}
                    {(c.duplicateClusterDensity * 100).toFixed(0)}% near-duplicate ·{' '}
                    {(c.atRiskShare * 100).toFixed(0)}% AT_RISK
                  </div>
                  {c.flagEvidence && <div className="text-secondary font-evidence mt-0.5">{c.flagEvidence}</div>}
                </li>
              ))}
          </ul>
        </div>
      )}

      <div className="border border-line rounded-card p-4 bg-surface">
        <div className="flex flex-wrap items-start justify-between gap-2 mb-2">
          <div>
            <h2 className="font-medium">Per-URL indexability ({pages.length} crawled)</h2>
            <p className="text-secondary text-subtle mt-0.5 max-w-xl">
              Our current crawl vs Google&apos;s last recorded view — observed differences we can
              prove, plus the fix for each. Not a ranking explanation.
            </p>
          </div>
          {siteId && (
            <button
              type="button"
              disabled={inspectionBusy}
              onClick={() => void runInspectionSync()}
              className="min-h-[40px] text-secondary px-3 py-1.5 rounded-control border border-line bg-surface hover:bg-canvas disabled:opacity-50"
            >
              {inspectionBusy ? 'Syncing Google…' : "Sync Google’s last recorded view"}
            </button>
          )}
        </div>
        {inspectionMessage && (
          <p className="text-secondary text-subtle mb-2">{inspectionMessage}</p>
        )}
        {inspectionQuota && (
          <p className="text-secondary text-subtle mb-2">
            Inspection quota today: {inspectionQuota.requests_used ?? 0}
            {inspectionQuota.exhausted_at ? ' · exhausted' : ''}
            {deferredPending > 0 ? ` · ${deferredPending} deferred` : ''}
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-secondary">
            <thead>
              <tr className="text-left text-subtle border-b">
                <th className="py-1 pr-2">URL</th>
                <th className="py-1 pr-2">Our current crawl</th>
                <th className="py-1 pr-2">Google&apos;s last recorded view</th>
                <th className="py-1 pr-2">Observed difference</th>
              </tr>
            </thead>
            <tbody>
              {pages.map((p) => {
                const g = inspectionLookup(p.url)
                const deltas = g?.deltas || []
                return (
                  <tr
                    key={p.url}
                    className={`border-b border-line align-top ${
                      deltas.length ? 'bg-needs-bg' : ''
                    }`}
                  >
                    <td className="py-1.5 pr-2 max-w-[180px] break-all">
                      <a href={p.url} className="text-ink underline" target="_blank" rel="noreferrer">
                        {p.url.replace(/^https?:\/\/[^/]+/, '') || '/'}
                      </a>
                    </td>
                    <td className="py-1.5 pr-2 whitespace-nowrap">
                      <span className={`px-1.5 py-0.5 rounded ${verdictColor(p.verdict)}`}>
                        {p.verdict}
                      </span>
                    </td>
                    <td className="py-1.5 pr-2 max-w-[160px]">
                      <span
                        className={`px-1.5 py-0.5 rounded ${
                          deltas.length
                            ? 'text-needs bg-needs-bg'
                            : g
                              ? 'text-ink bg-canvas'
                              : 'text-subtle bg-transparent'
                        }`}
                      >
                        {googleViewLabel(g)}
                      </span>
                    </td>
                    <td className="py-1.5 text-subtle">
                      <div className="font-evidence break-all">{p.decisiveEvidence}</div>
                      {deltas.length > 0 && (
                        <ul className="mt-1 space-y-1 font-sans">
                          {deltas.map((d, i) => (
                            <li
                              key={`${d.reason}-${i}`}
                              className="text-secondary text-needs border border-line rounded px-1.5 py-1 bg-needs-bg"
                            >
                              <span className="font-medium">{deltaReasonLabel(d.reason)}</span>
                              <span className="block mt-0.5 text-needs">{d.explanation}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
