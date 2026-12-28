'use client'

import { useEffect, useMemo, useState } from 'react'
import type { IndexDiagnosisResult } from '@/lib/index-diagnosis/types'
import type { PageAuditIssue } from '@/lib/page-audit-engine'
import type { LinkFinding, LinkGraphResult } from '@/lib/link-graph/types'
import {
  LINK_REDIRECT_HOP_RULES,
  buildLinkGraphFixAgentIssues,
  buildRedirectHopBulkIssue,
  buildSingleHrefRewriteIssue,
} from '@/lib/link-graph/fix-agent-issues'
import {
  fixRequiresConnectingHost,
  fixRequiresConnectingMessage,
} from '@/lib/link-graph/fix-write-gate'
import { applyPasteAndFix } from '@/lib/manual-paste-fix'

interface LinkFindingRow {
  ruleId?: string
  rule_id?: string
  severity: string
  sourceUrl?: string | null
  source_url?: string | null
  targetUrl?: string | null
  target_url?: string | null
  suggestedTarget?: string | null
  suggested_target?: string | null
  evidence?: Record<string, unknown>
}

interface LinkGraphSummary {
  verdictHeadline: string
  topCauses: Array<{
    ruleId: string
    title: string
    affectedCount: number
    whyItMatters: string
    whatToChange: string
  }>
  findingCount: number
  criticalCount: number
  failCount: number
  warnCount: number
  jsSuspected?: boolean
  trailingSlashConvention?: boolean
}

function toFinding(row: LinkFindingRow): LinkFinding {
  return {
    ruleId: row.ruleId || row.rule_id || 'unknown',
    severity: (row.severity as LinkFinding['severity']) || 'WARN',
    sourceUrl: row.sourceUrl ?? row.source_url ?? null,
    targetUrl: row.targetUrl ?? row.target_url ?? null,
    suggestedTarget: row.suggestedTarget ?? row.suggested_target ?? null,
    evidence: row.evidence || {},
  }
}

function toResult(findings: LinkFindingRow[]): LinkGraphResult {
  const normalized = findings.map(toFinding)
  return {
    edges: [],
    targets: [],
    findings: normalized,
    rankedFindings: normalized,
    trailingSlashConvention: false,
    jsSuspected: false,
    jsSuspectedUrls: [],
    verdictHeadline: '',
    topCauses: [],
    ranAt: new Date().toISOString(),
  }
}

function ManualHrefPaste({
  sourceUrl,
  fromHref,
  toHref,
}: {
  sourceUrl: string
  fromHref: string
  toHref: string
}) {
  const [open, setOpen] = useState(false)
  const [html, setHtml] = useState('')
  const [output, setOutput] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [summary, setSummary] = useState<string | null>(null)

  function run() {
    setError(null)
    setSummary(null)
    const result = applyPasteAndFix({
      html,
      fixKind: 'link_href',
      hrefFixes: [{ fromHref, toHref }],
    })
    if (!result.ok) {
      setOutput(null)
      setError(result.error || 'Could not apply href fix.')
      return
    }
    setOutput(result.html)
    setSummary(result.summary)
  }

  return (
    <div className="mt-1 font-sans">
      <button
        type="button"
        className="min-h-[40px] text-secondary text-ink underline"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? 'Hide manual fix' : 'Manual fix (paste HTML)'}
      </button>
      {open && (
        <div className="mt-1 border border-line rounded-control p-2 bg-canvas space-y-2">
          <p className="text-secondary text-subtle">
            Paste HTML for <span className="font-evidence break-all">{sourceUrl}</span>. Only the
            flagged href is rewritten ({fromHref} → {toHref}).
          </p>
          <textarea
            value={html}
            onChange={(e) => setHtml(e.target.value)}
            rows={5}
            placeholder="Paste source page HTML here…"
            className="w-full text-secondary font-evidence border border-line rounded-control p-2 bg-surface"
          />
          <button
            type="button"
            onClick={run}
            disabled={!html.trim()}
            className="text-secondary px-2 py-1 rounded-control bg-ink text-surface disabled:opacity-50"
          >
            Apply href fix
          </button>
          {error && <p className="text-secondary text-needs">{error}</p>}
          {summary && <p className="text-secondary text-ink">{summary}</p>}
          {output && (
            <pre className="text-secondary font-evidence p-2 bg-surface border rounded-control max-h-48 overflow-auto whitespace-pre-wrap break-all">
              {output}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Link Graph Audit panel — verdict-first report over Index Diagnosis crawl.
 * Copy constraints: crawl-budget / contradictory signals — never "Google link policy".
 */
export function LinkGraphPanel({
  diagnosis,
  domain,
  siteId,
  cmsConnected,
  connectedDomain,
  auditUrl,
  fixRunning,
  onRunFixAgent,
  initialSaved,
  fixConnectionHint,
}: {
  diagnosis: IndexDiagnosisResult
  domain?: string
  siteId?: string
  cmsConnected?: boolean
  /** Exact connected_sites.domain for the active CMS write connection. */
  connectedDomain?: string | null
  auditUrl?: string
  fixRunning?: boolean
  onRunFixAgent?: (issues: PageAuditIssue[]) => void
  /** Hydrated from GET /api/audit/saved — shown without re-running. */
  initialSaved?: {
    auditId: string
    createdAt?: string
    summary: LinkGraphSummary
    topFindings: LinkFindingRow[]
  } | null
  /** When Fix Agent cannot write (e.g. subdomain not registered). */
  fixConnectionHint?: {
    needsExactSiteRegistration?: boolean
    suggestedDomain?: string
    parentDomain?: string
    prompt?: string
  } | null
}) {
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [summary, setSummary] = useState<LinkGraphSummary | null>(initialSaved?.summary ?? null)
  const [findings, setFindings] = useState<LinkFindingRow[]>(initialSaved?.topFindings ?? [])
  const [auditId, setAuditId] = useState<string | null>(initialSaved?.auditId ?? null)
  const [savedAt, setSavedAt] = useState<string | null>(initialSaved?.createdAt ?? null)
  const [persistWarning, setPersistWarning] = useState<string | null>(null)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})
  const [diffPreview, setDiffPreview] = useState<string | null>(null)
  const resolvedDomain = domain || diagnosis.coverage.domain

  // Parent may hydrate saved Link Graph after mount (session restore).
  useEffect(() => {
    if (!initialSaved) return
    setAuditId(initialSaved.auditId)
    setSummary(initialSaved.summary)
    setFindings(initialSaved.topFindings || [])
    setSavedAt(initialSaved.createdAt || null)
  }, [initialSaved])

  const result = useMemo(() => toResult(findings), [findings])
  const allFixIssues = useMemo(() => buildLinkGraphFixAgentIssues(result), [result])
  const redirectBulk = useMemo(() => buildRedirectHopBulkIssue(result), [result])
  const nonCanonicalBulk = useMemo(
    () => allFixIssues.find((i) => i.id === 'link-bulk-non-canonical') || null,
    [allFixIssues],
  )
  const redirectCount = useMemo(
    () => findings.filter((f) => LINK_REDIRECT_HOP_RULES.has(f.ruleId || f.rule_id || '')).length,
    [findings],
  )

  /** Hosts among redirect findings that the current CMS connection cannot write. */
  const redirectBlockedHosts = useMemo(() => {
    const hosts = new Set<string>()
    for (const f of findings) {
      if (!LINK_REDIRECT_HOP_RULES.has(f.ruleId || f.rule_id || '')) continue
      const finding = toFinding(f)
      const need = fixRequiresConnectingHost({
        sourceUrl: finding.sourceUrl,
        cmsConnected: !!cmsConnected,
        connectedDomain,
      })
      if (need) hosts.add(need)
    }
    return Array.from(hosts).sort()
  }, [findings, cmsConnected, connectedDomain])

  const canBulkRedirectFix =
    !!cmsConnected &&
    !!siteId &&
    !!onRunFixAgent &&
    !!redirectBulk &&
    redirectBlockedHosts.length === 0

  const auditBlockedHost =
    fixConnectionHint?.suggestedDomain ||
    fixRequiresConnectingHost({
      sourceUrl: auditUrl || null,
      cmsConnected: !!cmsConnected,
      connectedDomain,
    }) ||
    (redirectBlockedHosts[0] ?? null)

  const bulkBlockedMessage =
    redirectBlockedHosts.length > 0
      ? redirectBlockedHosts.length === 1
        ? fixRequiresConnectingMessage(redirectBlockedHosts[0]!)
        : `These fixes require connecting: ${redirectBlockedHosts.join(', ')} — go to Settings to connect each host.`
      : auditBlockedHost
        ? fixRequiresConnectingMessage(auditBlockedHost)
        : fixConnectionHint?.prompt ||
          'Connect this site in Settings before fixes can be applied.'

  // Restore latest saved Link Graph for this domain when parent didn't pass one.
  useEffect(() => {
    if (initialSaved || !resolvedDomain) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`/api/audit/saved?domain=${encodeURIComponent(resolvedDomain)}`)
        if (!res.ok) return
        const json = await res.json()
        if (cancelled || !json.linkGraph) return
        setAuditId(json.linkGraph.auditId)
        setSummary(json.linkGraph.summary)
        setFindings(json.linkGraph.topFindings || [])
        setSavedAt(json.linkGraph.createdAt || null)
      } catch {
        /* ignore */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [resolvedDomain, initialSaved])

  async function run() {
    setRunning(true)
    setError(null)
    setDiffPreview(null)
    setPersistWarning(null)
    try {
      const res = await fetch('/api/audit/new/links/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: resolvedDomain,
          // Never send the in-memory Index Diagnosis — it is often a saved
          // stale crawl. The API always re-crawls when auditId is "new".
          forceFresh: true,
          resolveExternal: false,
        }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Link graph failed')
      setAuditId(json.auditId)
      setSummary(json.summary)
      setFindings(json.topFindings || json.findings || [])
      setSavedAt(new Date().toISOString())
      if (!json.auditId) {
        setPersistWarning(
          'Link Graph ran but was not saved. Apply the link_graph_audit migration on hosted Supabase.',
        )
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Link graph failed')
    } finally {
      setRunning(false)
    }
  }

  function previewBulkDiff() {
    const fixes = redirectBulk?.fixMetadata?.hrefFixes || []
    if (fixes.length === 0) {
      setDiffPreview(null)
      return
    }
    setDiffPreview(
      `Before → after (${fixes.length} href rewrite(s)):\n\n` +
        fixes.map((f) => `${f.sourceUrl}\n  ${f.fromHref}  →  ${f.toHref}`).join('\n\n'),
    )
  }

  const byRule = new Map<string, LinkFindingRow[]>()
  for (const f of findings) {
    const id = f.ruleId || f.rule_id || 'unknown'
    const list = byRule.get(id) || []
    list.push(f)
    byRule.set(id, list)
  }

  return (
    <div className="border border-line rounded-card p-4 bg-surface space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-medium text-ink">Link Graph</h2>
          <p className="text-secondary text-subtle mt-0.5">
            Finds broken, redirected, and non-canonical internal links — and pages Google can&apos;t
            reach through your own links. Each run crawls the live site fresh (not the saved Index
            Diagnosis snapshot).
          </p>
          {savedAt && summary && (
            <p className="text-secondary text-subtle mt-1">
              Showing saved run from {new Date(savedAt).toLocaleString()} — re-run to refresh.
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => void run()}
          disabled={running}
          className="min-h-[40px] text-reading px-3 py-1.5 rounded-control bg-ink text-surface disabled:opacity-50"
        >
          {running ? 'Analysing links…' : summary ? 'Re-run Link Graph' : 'Run Link Graph'}
        </button>
      </div>

      {error && <p className="text-secondary text-needs">{error}</p>}
      {persistWarning && <p className="text-secondary text-needs">{persistWarning}</p>}

      {summary && (
        <div className="space-y-3">
          <p className="text-reading text-ink font-medium">{summary.verdictHeadline}</p>
          <div className="flex flex-wrap gap-2 text-secondary">
            <span className="px-2 py-0.5 rounded bg-needs-bg text-needs">
              {summary.criticalCount} critical
            </span>
            <span className="px-2 py-0.5 rounded bg-needs-bg text-needs">
              {summary.failCount} fail
            </span>
            <span className="px-2 py-0.5 rounded bg-canvas text-subtle">
              {summary.warnCount} warn
            </span>
            <span className="px-2 py-0.5 rounded bg-canvas text-subtle">
              {summary.findingCount} total
            </span>
          </div>

          {summary.jsSuspected && (
            <p className="text-secondary text-needs bg-needs-bg border border-line rounded-control px-3 py-2">
              JavaScript-rendered links suspected — link coverage on this site may be incomplete.
              Structural orphan findings are suppressed for this run.
            </p>
          )}

          {redirectCount > 0 && (
            <div className="border border-line rounded-control p-3 bg-canvas space-y-2">
              <div className="text-reading font-medium text-ink">
                Fix all redirect-hop links ({redirectCount})
              </div>
              <p className="text-secondary text-subtle">
                Updates each source page&apos;s &lt;a href&gt; to the suggested final URL in one
                action. Preview the before/after list first
                {onRunFixAgent ? ' — applied changes keep a full revert snapshot.' : '.'}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={previewBulkDiff}
                  className="min-h-[40px] text-secondary px-3 py-1.5 rounded-control border border-line bg-surface"
                >
                  Preview before/after
                </button>
                {onRunFixAgent && canBulkRedirectFix ? (
                  <button
                    type="button"
                    onClick={() => {
                      previewBulkDiff()
                      onRunFixAgent!([redirectBulk!])
                    }}
                    disabled={!!fixRunning}
                    className="min-h-[40px] text-secondary px-3 py-1.5 rounded-control bg-ink text-surface disabled:opacity-50"
                  >
                    {fixRunning ? 'Applying…' : 'Fix all redirect-hop links'}
                  </button>
                ) : onRunFixAgent ? (
                  <div className="text-secondary text-needs bg-needs-bg border border-line rounded-control px-3 py-2 max-w-xl space-y-1">
                    <p className="font-medium">Cannot write here yet</p>
                    <p>{bulkBlockedMessage}</p>
                    {fixConnectionHint?.parentDomain ? (
                      <p>
                        You have {fixConnectionHint.parentDomain} connected — each host needs its
                        own CMS connection (GSC listing alone does not grant write access).
                      </p>
                    ) : null}
                    <a href="/dashboard/settings" className="underline text-ink">
                      Open Settings → Your Sites
                    </a>
                  </div>
                ) : (
                  <p className="text-secondary text-subtle">
                    Apply these link updates from{' '}
                    <a href="/dashboard/findings" className="underline text-ink">
                      Audit
                    </a>
                    .
                  </p>
                )}
                {canBulkRedirectFix && nonCanonicalBulk && (
                  <button
                    type="button"
                    onClick={() => onRunFixAgent!([nonCanonicalBulk])}
                    disabled={!!fixRunning}
                    className="min-h-[40px] text-secondary px-3 py-1.5 rounded-control border border-line bg-surface disabled:opacity-50"
                  >
                    Fix all non-canonical targets
                  </button>
                )}
              </div>
              {diffPreview && (
                <pre className="text-secondary font-evidence p-2 bg-surface border rounded-control max-h-56 overflow-auto whitespace-pre-wrap break-all">
                  {diffPreview}
                </pre>
              )}
            </div>
          )}

          {summary.topCauses.length > 0 && (
            <div>
              <div className="text-secondary font-medium text-subtle  mb-1">Top causes</div>
              <ul className="space-y-2">
                {summary.topCauses.map((c) => (
                  <li key={c.ruleId} className="text-reading border border-line rounded-control p-2">
                    <div className="font-medium">
                      {c.title}{' '}
                      <span className="text-subtle font-normal">({c.affectedCount})</span>
                    </div>
                    <div className="text-secondary text-subtle mt-0.5">{c.whyItMatters}</div>
                    <div className="text-secondary text-ink mt-1">What to change: {c.whatToChange}</div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <div className="text-secondary font-medium text-subtle  mb-1">Findings</div>
            <ul className="space-y-1">
              {Array.from(byRule.entries()).map(([ruleId, rows]) => {
                const open = openGroups[ruleId] ?? ruleId.startsWith('L0')
                return (
                  <li key={ruleId} className="border border-line rounded-control">
                    <button
                      type="button"
                      className="w-full text-left px-2 py-1.5 text-reading flex justify-between gap-2"
                      onClick={() => setOpenGroups((p) => ({ ...p, [ruleId]: !open }))}
                    >
                      <span>
                        <span className="font-evidence text-secondary text-subtle">{ruleId}</span>{' '}
                        {rows[0]?.severity} · {rows.length}
                      </span>
                      <span className="text-subtle">{open ? '▾' : '▸'}</span>
                    </button>
                    {open && (
                      <ul className="px-2 pb-2 space-y-2 text-secondary font-evidence text-subtle max-h-64 overflow-y-auto">
                        {rows.slice(0, 40).map((r, i) => {
                          const finding = toFinding(r)
                          const single = buildSingleHrefRewriteIssue(finding)
                          const fromHref =
                            typeof finding.evidence.hrefRaw === 'string'
                              ? finding.evidence.hrefRaw
                              : finding.targetUrl || ''
                          const requiresHost = fixRequiresConnectingHost({
                            sourceUrl: finding.sourceUrl,
                            cmsConnected: !!cmsConnected,
                            connectedDomain,
                          })
                          const canWriteThisFinding =
                            !requiresHost && !!cmsConnected && !!onRunFixAgent && !!single
                          return (
                            <li
                              key={i}
                              className="break-all border-t border-line pt-1 first:border-0 first:pt-0"
                            >
                              {finding.sourceUrl && <span>{finding.sourceUrl} → </span>}
                              {finding.targetUrl || '—'}
                              {finding.suggestedTarget && (
                                <span className="text-ink">
                                  {' '}
                                  (suggest: {finding.suggestedTarget})
                                </span>
                              )}
                              <div className="flex flex-wrap gap-2 mt-1 font-sans">
                                {canWriteThisFinding ? (
                                  <button
                                    type="button"
                                    disabled={!!fixRunning}
                                    className="text-secondary px-2 py-0.5 rounded border border-line bg-surface disabled:opacity-50"
                                    onClick={() => onRunFixAgent!([single!])}
                                  >
                                    Auto-fix
                                  </button>
                                ) : single || finding.sourceUrl ? (
                                  <p className="text-secondary text-needs bg-needs-bg border border-line rounded px-2 py-1">
                                    {fixRequiresConnectingMessage(
                                      requiresHost ||
                                        fixConnectionHint?.suggestedDomain ||
                                        resolvedDomain ||
                                        'this host',
                                    )}
                                    {' · '}
                                    <a
                                      href="/dashboard/settings"
                                      className="underline text-ink"
                                    >
                                      Settings
                                    </a>
                                  </p>
                                ) : null}
                              </div>
                              {canWriteThisFinding &&
                              finding.sourceUrl &&
                              finding.suggestedTarget &&
                              fromHref ? (
                                <ManualHrefPaste
                                  sourceUrl={finding.sourceUrl}
                                  fromHref={fromHref}
                                  toHref={finding.suggestedTarget}
                                />
                              ) : null}
                              {ruleId === 'L01' && (
                                <p className="text-secondary font-sans text-subtle mt-1">
                                  Dead link — remove or update the outbound link from the source
                                  page. Destination content is never invented; restoring the page is a
                                  human task (companion finding).
                                </p>
                              )}
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>

          {auditId && (
            <div className="flex flex-wrap gap-2">
              <a
                href={`/api/audit/${auditId}/links/export?format=csv`}
                className="min-h-[40px] text-secondary px-3 py-1.5 rounded-control border border-line bg-surface hover:bg-canvas"
              >
                Download fix list (CSV)
              </a>
              <a
                href={`/api/audit/${auditId}/links/export?format=json`}
                className="min-h-[40px] text-secondary px-3 py-1.5 rounded-control border border-line bg-surface hover:bg-canvas"
              >
                Download fix list (JSON)
              </a>
            </div>
          )}

          <p className="text-secondary text-subtle">
            Trailing-slash convention detected:{' '}
            {summary.trailingSlashConvention ? 'with trailing slash' : 'without trailing slash'}.
            {auditUrl ? ` · Audit URL: ${auditUrl}` : ''}
          </p>
        </div>
      )}
    </div>
  )
}
