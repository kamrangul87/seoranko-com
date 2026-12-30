/**
 * Item 5 — shareable, read-only, per-site fix report.
 *
 * Reads fix_strategies_findings (via the existing FindingsStore +
 * persistedToUiFinding, same as the findings dashboard) and the fix_outcomes
 * ledger (Phase 2: one append-only row per fix-run item terminal state) for the
 * PR / merge / production-verify / timestamp fields a finding's own row
 * doesn't carry. The public route resolves the share token first and reads
 * with the service role; the token is the only key.
 *
 * Wording rules: every finding line here comes from OWNER_PLAIN_ENGLISH /
 * WHY_NOT_FIXED (owner-copy.ts) via persistedToUiFinding — already
 * scanned banned-word-clean by owner-copy.test.ts. The only copy this
 * file adds itself is section headers / structural labels, scanned by
 * share-report.test.ts against the same BANNED_CLAIM_WORDS_RE.
 */

import { loadShownFindings } from './shown-findings'
import type { FindingsStore } from './crawl'
import { persistedToUiFinding } from './map-persisted'
import { ownerPlainEnglish } from './owner-copy'
import type { UiFinding } from './client'

export type LedgerEntry = {
  page: string | null
  topic: string | null
  verdict: string | null
  fixDetail: string | null
  prUrl: string | null
  prNumber: number | null
  mergeSha: string | null
  productionVerifyOk: boolean | null
  productionVerifyAt: string | null
  fixedAt: string | null
  outcome: string | null
}

/** One fix_outcomes row as the report reads it. */
export type OutcomeLedgerRow = {
  finding_id: string | null
  finding_code: string
  terminal_step: string
  pr_url: string | null
  pr_number: number | null
  merge_sha: string | null
  production_verified_at: string | null
  created_at: string
  before_evidence: Record<string, unknown> | null
  after_evidence: Record<string, unknown> | null
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

/** Map a fix_outcomes row onto the report's ledger entry shape. */
export function outcomeToLedgerEntry(o: OutcomeLedgerRow): LedgerEntry {
  const before = o.before_evidence || {}
  const after = o.after_evidence || {}
  const verifiedLive =
    o.production_verified_at != null && after.postconditionMet === true
  return {
    page: str(after.url) ?? str(before.url),
    topic: o.finding_code.split('/')[0] || null,
    verdict: str(before.detectorVerdict),
    fixDetail: str(after.detail),
    prUrl: o.pr_url,
    prNumber: o.pr_number,
    mergeSha: o.merge_sha,
    productionVerifyOk: verifiedLive,
    productionVerifyAt: o.production_verified_at,
    fixedAt: o.production_verified_at ?? o.created_at,
    outcome: o.terminal_step,
  }
}

export type LoadSiteOutcomes = (siteId: string) => Promise<OutcomeLedgerRow[]>

export const loadSiteOutcomesFromSupabase: LoadSiteOutcomes = async (siteId) => {
  const { createServiceRoleClient } = await import('@/lib/supabase/service-role')
  const sb = createServiceRoleClient()
  const { data, error } = await sb
    .from('fix_outcomes')
    .select(
      'finding_id, finding_code, terminal_step, pr_url, pr_number, merge_sha, production_verified_at, created_at, before_evidence, after_evidence',
    )
    .eq('site_id', siteId)
    .order('created_at', { ascending: false })
    .limit(500)
  if (error) throw new Error(`fix_outcomes read failed: ${error.message}`)
  return (data || []) as OutcomeLedgerRow[]
}

function inRange(iso: string | null, from: string | null, to: string | null): boolean {
  if (!iso) return false
  if (from && iso < from) return false
  if (to && iso > to) return false
  return true
}

export type ReportFinding = {
  finding: UiFinding
  ledger: LedgerEntry | null
}

/**
 * A fix applied is recorded in the ledger whether or not the finding it
 * closed still exists as an open fix_strategies_findings row today — a
 * verified-closed fix has no reason to still be an open row, and (per the
 * ledger's own "Honest accounting" section) this product's resolution
 * lifecycle did not reliably fire for its earlier fixes anyway. Requiring
 * a live findings-table match here would silently under-report real,
 * production-verified fixes. plainEnglish falls back to the ledger's own
 * "Fix detail" text only when the verdict isn't one of the fixed static
 * OWNER_PLAIN_ENGLISH lines (still never model-generated).
 */
export type FixAppliedEntry = {
  page: string | null
  plainEnglish: string
  ledger: LedgerEntry
}

export type ShareableReport = {
  origin: string
  from: string | null
  to: string | null
  generatedAt: string
  detected: ReportFinding[]
  fixesApplied: FixAppliedEntry[]
  resolved: ReportFinding[]
  regressed: ReportFinding[]
  notFixed: ReportFinding[]
}

function isSameOrigin(page: string | null, origin: string): boolean {
  if (!page) return false
  try {
    return new URL(page).origin === new URL(origin).origin
  } catch {
    return page.startsWith(origin)
  }
}

export async function buildShareableReport(input: {
  siteId: string
  origin: string
  from?: string | null
  to?: string | null
  store: FindingsStore
  /** Defaults to the service-role fix_outcomes reader. */
  loadOutcomes?: LoadSiteOutcomes
}): Promise<ShareableReport> {
  const from = input.from ?? null
  const to = input.to ?? null
  const { rows } = await loadShownFindings(input.store, { siteId: input.siteId })
  const outcomes = await (input.loadOutcomes ?? loadSiteOutcomesFromSupabase)(
    input.siteId,
  )
  const byFinding = new Map<string, LedgerEntry>()
  for (const o of outcomes) {
    if (o.finding_id && !byFinding.has(o.finding_id)) {
      byFinding.set(o.finding_id, outcomeToLedgerEntry(o))
    }
  }

  const detected: ReportFinding[] = []
  const resolved: ReportFinding[] = []
  const regressed: ReportFinding[] = []
  const notFixed: ReportFinding[] = []

  for (const row of rows) {
    if (!inRange(row.firstSeenAt, from, to) && !inRange(row.lastSeenAt, from, to)) {
      const resolvedInRange = inRange(row.resolvedAt, from, to)
      const regressedInRange = inRange(row.regressionObservedAt, from, to)
      const fixedInRange = inRange(row.fixedAt, from, to)
      if (!resolvedInRange && !regressedInRange && !fixedInRange) continue
    }

    const ledger = byFinding.get(row.id) ?? null
    const uiFinding = persistedToUiFinding(row, [], {
      fixFlow: ledger?.prUrl
        ? { prUrl: ledger.prUrl, prNumber: ledger.prNumber }
        : null,
    })
    const entry: ReportFinding = { finding: uiFinding, ledger }

    if (inRange(row.firstSeenAt, from, to)) detected.push(entry)
    if (row.status === 'resolved' && inRange(row.resolvedAt, from, to)) {
      resolved.push(entry)
    }
    if (row.status === 'regressed' && inRange(row.regressionObservedAt, from, to)) {
      regressed.push(entry)
    }
    if (uiFinding.whyNotAutoFixed && !ledger && !row.fixedAt) {
      notFixed.push(entry)
    }
  }

  // Fixes applied = outcomes whose change was verified on the live site.
  const fixesApplied: FixAppliedEntry[] = outcomes
    .filter((o) => o.production_verified_at != null)
    .map(outcomeToLedgerEntry)
    .filter((e) => e.productionVerifyOk)
    .filter((e) => !e.page || isSameOrigin(e.page, input.origin))
    .filter((e) => inRange(e.fixedAt, from, to) || (!from && !to))
    .map((ledger) => ({
      page: ledger.page,
      plainEnglish:
        (ledger.verdict ? ownerPlainEnglish(ledger.verdict) : null) ??
        ledger.fixDetail ??
        'Fix applied — see the pull request for detail.',
      ledger,
    }))

  return {
    origin: input.origin,
    from,
    to,
    generatedAt: new Date().toISOString(),
    detected,
    fixesApplied,
    resolved,
    regressed,
    notFixed,
  }
}

/**
 * Public share-link projection. A share link is keyed by its token alone, so
 * the payload must not carry internal identifiers: no siteId, no finding id,
 * no acceptedBy user id, no proposed diffs or internal evidence. Only the
 * fields the /report/[token] page and renderReportText actually read.
 */
export type PublicReportFinding = {
  finding: {
    pageUrl: string | null
    ownerPlainEnglish: string | null
    whyNotAutoFixed: string | null
    sourceTier: UiFinding['sourceTier']
    primarySourceId: number | null
    sources: { sourceId: number; url: string | null; verifiedOn: string | null }[]
  }
  ledger: LedgerEntry | null
}

export type PublicShareableReport = {
  origin: string
  from: string | null
  to: string | null
  generatedAt: string
  detected: PublicReportFinding[]
  fixesApplied: FixAppliedEntry[]
  resolved: PublicReportFinding[]
  regressed: PublicReportFinding[]
  notFixed: PublicReportFinding[]
}

function toPublicFinding(entry: ReportFinding): PublicReportFinding {
  const f = entry.finding
  return {
    finding: {
      pageUrl: f.pageUrl,
      ownerPlainEnglish: f.ownerPlainEnglish,
      whyNotAutoFixed: f.whyNotAutoFixed,
      sourceTier: f.sourceTier,
      primarySourceId: f.primarySourceId,
      sources: f.sources.map((s) => ({
        sourceId: s.sourceId,
        url: s.url,
        verifiedOn: s.verifiedOn ?? null,
      })),
    },
    ledger: entry.ledger,
  }
}

export function toPublicShareableReport(report: ShareableReport): PublicShareableReport {
  return {
    origin: report.origin,
    from: report.from,
    to: report.to,
    generatedAt: report.generatedAt,
    detected: report.detected.map(toPublicFinding),
    fixesApplied: report.fixesApplied.map((e) => ({
      page: e.page,
      plainEnglish: e.plainEnglish,
      ledger: e.ledger,
    })),
    resolved: report.resolved.map(toPublicFinding),
    regressed: report.regressed.map(toPublicFinding),
    notFixed: report.notFixed.map(toPublicFinding),
  }
}

function sourceLine(f: PublicReportFinding['finding']): string {
  const id = f.primarySourceId
  const row = (id != null ? f.sources.find((s) => s.sourceId === id) : null) ?? f.sources[0] ?? null
  const verified = row?.verifiedOn ? `, verified ${row.verifiedOn}` : ''
  const link = row?.url ? ` — ${row.url}` : ''
  return `${f.sourceTier} · #${row?.sourceId ?? id ?? '—'}${verified}${link}`
}

/** Plain-text rendering — what a share link's page shows, and what pastes cleanly into chat. */
export function renderReportText(report: ShareableReport | PublicShareableReport): string {
  const lines: string[] = []
  const range =
    report.from || report.to
      ? `${report.from ?? '…'} to ${report.to ?? '…'}`
      : 'all time'
  lines.push(`SEORANKO fix report — ${report.origin}`)
  lines.push(`Range: ${range} · generated ${report.generatedAt}`)
  lines.push('')

  lines.push(`## Findings detected (${report.detected.length})`)
  for (const { finding } of report.detected) {
    lines.push(`- ${finding.pageUrl ?? '(site-level)'}: ${finding.ownerPlainEnglish}`)
  }
  lines.push('')

  lines.push(`## Fixes applied (${report.fixesApplied.length})`)
  for (const { page, plainEnglish, ledger } of report.fixesApplied) {
    const pr = `PR ${ledger.prUrl ?? '(none)'}${ledger.mergeSha ? ` (commit ${ledger.mergeSha})` : ''}`
    const verify = ledger.productionVerifyOk
      ? `production verified${ledger.productionVerifyAt ? ` ${ledger.productionVerifyAt}` : ''}`
      : 'production verification not recorded'
    const fixedAt = ledger.fixedAt ? ` · fixed ${ledger.fixedAt}` : ''
    const recrawl =
      ledger.outcome === 'recrawl_confirmed' ? ' · confirmed by recrawl' : ''
    lines.push(`- ${page ?? '(site-level)'}: ${plainEnglish}`)
    lines.push(`  ${pr} · ${verify}${fixedAt}${recrawl}`)
  }
  lines.push('')

  lines.push(`## Resolved (${report.resolved.length})`)
  for (const { finding } of report.resolved) {
    lines.push(`- ${finding.pageUrl ?? '(site-level)'}: ${finding.ownerPlainEnglish}`)
  }
  lines.push('')

  lines.push(`## Regressed (${report.regressed.length})`)
  for (const { finding } of report.regressed) {
    lines.push(`- ${finding.pageUrl ?? '(site-level)'}: ${finding.ownerPlainEnglish}`)
  }
  lines.push('')

  lines.push(`## Deliberately not fixed (${report.notFixed.length})`)
  for (const { finding } of report.notFixed) {
    lines.push(`- ${finding.pageUrl ?? '(site-level)'}: ${finding.ownerPlainEnglish}`)
    lines.push(`  Why: ${finding.whyNotAutoFixed}`)
  }
  lines.push('')

  lines.push(`## Sources`)
  const seen = new Set<string>()
  for (const bucket of [report.detected, report.resolved, report.regressed, report.notFixed]) {
    for (const { finding } of bucket) {
      const line = sourceLine(finding)
      if (seen.has(line)) continue
      seen.add(line)
      lines.push(`- ${finding.pageUrl ?? '(site-level)'}: ${line}`)
    }
  }

  return lines.join('\n')
}
