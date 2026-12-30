/**
 * Change Monitoring 3.4 — what-changed digest between two crawl finishes.
 *
 * Compares finding lifecycle on the same scope (site or detect-origin):
 * new / resolved / regressed since the previous terminal run.
 * Does not invent rankings or traffic claims.
 */

import type { PersistedFindingRow } from './constants'
import { isCurrentlyPresentFindingStatus } from '../finding-status'
import { isReportOnlyOrInformational } from '../list-groups'
import { ownerFacingVerdictTitle } from '../owner-copy'
import { buildRegressionReport } from './regression-report'

export type WhatChangedFindingRef = {
  id: string
  topicId: string
  verdict: string
  pageUrl: string | null
  status: PersistedFindingRow['status']
  detail: string
  /** Present for regressions — names PR when SEORANKO fixed it. */
  regressionDetail?: string | null
  fixPrUrl?: string | null
  fixPrNumber?: number | null
}

export type WhatChangedGroup = {
  key: string
  verdict: string
  title: string
  count: number
  representativeId: string
  pageUrls: string[]
  ids: string[]
}

export type WhatChangedDigest = {
  runId: string
  previousRunId: string | null
  generatedAt: string
  newFindings: WhatChangedFindingRef[]
  newFindingGroups: WhatChangedGroup[]
  newInformationalGroups: WhatChangedGroup[]
  resolvedFindings: WhatChangedFindingRef[]
  regressedFindings: WhatChangedFindingRef[]
  stillOpenCount: number
  /**
   * Open findings this run could not re-check (their page / robots.txt /
   * sitemap was not fetched successfully, or a needed render failed).
   */
  notRecheckedCount: number
  summaryLine: string
}

function ref(
  f: PersistedFindingRow,
  opts?: { fixFlow?: { prUrl: string | null; prNumber: number | null } | null },
): WhatChangedFindingRef {
  const base: WhatChangedFindingRef = {
    id: f.id,
    topicId: f.topicId,
    verdict: f.verdict,
    pageUrl: f.pageUrl,
    status: f.status,
    detail: f.detail,
  }
  if (f.status === 'regressed') {
    const report = buildRegressionReport(f, { fixFlow: opts?.fixFlow })
    base.regressionDetail = report.detail
    base.fixPrUrl = report.fixPr?.prUrl ?? null
    base.fixPrNumber = report.fixPr?.prNumber ?? null
  }
  return base
}

export function groupWhatChangedRefs(
  refs: WhatChangedFindingRef[],
): WhatChangedGroup[] {
  const groups = new Map<string, WhatChangedGroup>()
  for (const r of refs) {
    const title = ownerFacingVerdictTitle(r.verdict)
    const existing = groups.get(r.verdict)
    if (!existing) {
      groups.set(r.verdict, {
        key: r.verdict,
        verdict: r.verdict,
        title,
        count: 1,
        representativeId: r.id,
        pageUrls: r.pageUrl ? [r.pageUrl] : [],
        ids: [r.id],
      })
      continue
    }
    existing.count += 1
    existing.ids.push(r.id)
    if (r.pageUrl && !existing.pageUrls.includes(r.pageUrl)) {
      existing.pageUrls.push(r.pageUrl)
    }
  }
  return Array.from(groups.values())
}

function isInformationalChange(f: PersistedFindingRow): boolean {
  return isReportOnlyOrInformational({
    bucket: f.bucket,
    reportOnly: f.reportOnly,
    surfaceClass: f.surfaceClass,
    kind: f.kind,
    verdict: f.verdict,
    topicId: f.topicId,
  })
}

/**
 * Build a what-changed digest for `currentRunId` given the scope's findings
 * and the previous terminal run id (if any).
 */
export function buildWhatChangedDigest(input: {
  currentRunId: string
  previousRunId: string | null
  findings: PersistedFindingRow[]
  /** Optional fix-flow PR lookup keyed by finding id. */
  fixFlowByFindingId?: Map<
    string,
    { prUrl: string | null; prNumber: number | null }
  >
  nowIso?: string
}): WhatChangedDigest {
  const generatedAt = input.nowIso ?? new Date().toISOString()
  const listable = input.findings.filter((f) => f.bucket !== 'internal')

  const newlySeen = listable.filter(
    (f) => f.firstSeenRunId === input.currentRunId,
  )
  // One rule for every count: only problems the owner would act on. Counting
  // informational rows for "came back" and "resolved" but not for "new" made a
  // site with no problems read as "2 came back, 1 resolved" (30 Dec).
  const problems = listable.filter((f) => !isInformationalChange(f))
  const newFindings = newlySeen
    .filter((f) => !isInformationalChange(f))
    .map((f) =>
      ref(f, { fixFlow: input.fixFlowByFindingId?.get(f.id) }),
    )
  const newInformational = newlySeen
    .filter((f) => isInformationalChange(f))
    .map((f) =>
      ref(f, { fixFlow: input.fixFlowByFindingId?.get(f.id) }),
    )

  // Phase 4: only findings THIS run resolved, with evidence (a successful
  // re-fetch of their evidence source). Before, every historical resolution
  // was counted ("28 resolved since the previous crawl" on autodun.com).
  const resolvedFindings = problems
    .filter(
      (f) =>
        f.status === 'resolved' &&
        f.resolvedByRunId === input.currentRunId &&
        f.resolvedAt != null,
    )
    .map((f) => ref(f))
  const notRecheckedCount = problems.filter(
    (f) =>
      isCurrentlyPresentFindingStatus(f.status) &&
      f.lastRecheckRunId === input.currentRunId &&
      f.lastRecheckState === 'not_rechecked',
  ).length

  const regressedFindings = problems
    .filter(
      (f) =>
        f.status === 'regressed' && f.lastSeenRunId === input.currentRunId,
    )
    .map((f) =>
      ref(f, { fixFlow: input.fixFlowByFindingId?.get(f.id) }),
    )

  const stillOpenCount = problems.filter((f) =>
    isCurrentlyPresentFindingStatus(f.status),
  ).length

  const parts: string[] = []
  if (newFindings.length)
    parts.push(
      `${newFindings.length} new finding${newFindings.length === 1 ? '' : 's'}`,
    )
  if (resolvedFindings.length)
    parts.push(
      `${resolvedFindings.length} resolved`,
    )
  if (regressedFindings.length)
    parts.push(
      `${regressedFindings.length} regression${regressedFindings.length === 1 ? '' : 's'}`,
    )
  if (notRecheckedCount)
    parts.push(`${notRecheckedCount} not re-checked`)
  if (parts.length === 0) {
    parts.push(
      stillOpenCount > 0
        ? `No changes — ${stillOpenCount} still open`
        : 'No changes — no open problems',
    )
  }

  return {
    runId: input.currentRunId,
    previousRunId: input.previousRunId,
    generatedAt,
    newFindings,
    newFindingGroups: groupWhatChangedRefs(newFindings),
    newInformationalGroups: groupWhatChangedRefs(newInformational),
    resolvedFindings,
    regressedFindings,
    stillOpenCount,
    notRecheckedCount,
    summaryLine: parts.join(' · '),
  }
}

/** Previous terminal scheduled (preferred) or any terminal run, excluding current. */
export function pickPreviousTerminalRunId(
  runs: Array<{ id: string; status: string; trigger?: string; createdAt: string }>,
  currentRunId: string,
): string | null {
  const terminals = runs.filter(
    (r) =>
      r.id !== currentRunId &&
      (r.status === 'complete' || r.status === 'partial'),
  )
  const scheduled = terminals.filter((r) => r.trigger === 'scheduled')
  const pool = scheduled.length > 0 ? scheduled : terminals
  return pool[0]?.id ?? null
}
