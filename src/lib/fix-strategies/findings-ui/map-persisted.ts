import type { PersistedEvidenceRow, PersistedFindingRow } from './crawl/constants'
import { buildRegressionReport } from './crawl/regression-report'
import { dossierSlugForTopic } from './topic-registry'
import {
  ownerPlainEnglish,
  primarySourceIdForTopic,
  sourceTierForTopic,
  whyFindingNotAutoFixed,
  whyNotFixedOrFallback,
} from './owner-copy'
import { sourceById, sourcesForTopic } from './sources'
import { classifyFinding, findingCopy } from './finding-class'
import { findingGuidance, type FixContext } from './finding-guidance'
import type {
  InternalEvidenceItem,
  LeftAloneItem,
  ProposedDiff,
  SourceCitation,
  UiFinding,
} from './types'
import type { FindingBucket, FindingSurfaceClass } from './types'

type FindingProposed = { summary?: string; before?: string | null; after?: string | null }

function normalizeProposedDiff(
  raw: Record<string, unknown> | null,
): ProposedDiff | null {
  if (!raw) return null
  if (typeof raw.summary === 'string') {
    return {
      summary: raw.summary,
      before: (raw.before as string | null | undefined) ?? null,
      after: (raw.after as string | null | undefined) ?? null,
      targetPath: (raw.targetPath as string | null | undefined) ?? null,
    }
  }
  if (raw.proposed != null) {
    return {
      summary: 'Proposed edit',
      after:
        typeof raw.proposed === 'string'
          ? raw.proposed
          : JSON.stringify(raw.proposed, null, 2),
    }
  }
  return {
    summary: 'Proposed change',
    after: JSON.stringify(raw, null, 2),
  }
}

function mapInternalEvidence(
  evidence: PersistedEvidenceRow[],
): InternalEvidenceItem[] {
  return evidence.map(
    (e): InternalEvidenceItem => ({
      verdict: e.verdict,
      detail: e.detail,
      pageUrl: e.pageUrl,
      whyNotFixed: whyNotFixedOrFallback(e.verdict),
    }),
  )
}

/**
 * Evidence rows are attached per topic (any finding of that topic gets the
 * run's "left alone" rows), and the last 3 crawls are kept. Shown on a
 * finding, that read as if it were about this page (28 Dec: a resolved
 * noindex finding listed 24 Dec "deliberate-utility-noindex" rows about cart
 * links). Only rows from the finding's own latest run, about one of its own
 * pages, are shown.
 */
export function evidenceAboutThisFinding(
  row: Pick<PersistedFindingRow, 'pageUrl' | 'lastSeenRunId' | 'evidenceValues'>,
  evidence: PersistedEvidenceRow[],
): PersistedEvidenceRow[] {
  const norm = (u: string) => u.replace(/#.*$/, '').replace(/\/$/, '')
  const pages = new Set<string>()
  if (row.pageUrl) pages.add(norm(row.pageUrl))
  const members = row.evidenceValues?.memberUrls
  if (Array.isArray(members)) for (const m of members) if (typeof m === 'string') pages.add(norm(m))
  return evidence.filter(
    (e) =>
      (!row.lastSeenRunId || e.runId === row.lastSeenRunId) &&
      !!e.pageUrl &&
      pages.has(norm(e.pageUrl)),
  )
}

/** Titles that have to name what was found, not only the kind of problem. */
function ownTitle(row: PersistedFindingRow): string | null {
  const type = row.evidenceValues?.typeName
  if (row.kind === 'structured-data/deprecated-types' && typeof type === 'string' && type) {
    return `${type} structured data: Google no longer shows this type`
  }
  return null
}

export function persistedToUiFinding(
  row: PersistedFindingRow,
  evidence: PersistedEvidenceRow[] = [],
  opts?: {
    fixFlow?: { prUrl: string | null; prNumber: number | null } | null
    /** When true, (topic, verdict) is circuit-breaker paused. */
    fixTypePaused?: boolean
    /** Site connection + platform (detail page) for the per-case reason. */
    fixContext?: FixContext | null
    /** Detail page: only evidence from this finding's latest run and pages. */
    scopeEvidenceToFinding?: boolean
  },
): UiFinding {
  const surfaceClass = row.surfaceClass as FindingSurfaceClass
  const fixTypePaused = opts?.fixTypePaused === true
  const dossierSlug = dossierSlugForTopic(row.topicId)
  const primarySourceId = primarySourceIdForTopic(row.topicId)
  const stored = (row.sourceRows as SourceCitation[]) ?? []
  const sources =
    stored.length > 0
      ? (() => {
          const primary = sourceById(primarySourceId)
          if (!primary) return stored
          if (stored.some((s) => s.sourceId === primary.sourceId)) return stored
          return [primary, ...stored]
        })()
      : sourcesForTopic(row.topicId, dossierSlug, primarySourceId)

  const regression =
    row.status === 'regressed'
      ? buildRegressionReport(row, { fixFlow: opts?.fixFlow })
      : null

  const copy = findingCopy({ kind: row.kind, verdict: row.verdict, topicId: row.topicId })
  const legacyWhy = whyFindingNotAutoFixed({
    autoFixable: row.autoFixable,
    reportOnly: row.reportOnly,
    surfaceClass,
    verdict: row.verdict,
    sourceUnresolvedReason: row.sourceUnresolvedReason,
    sourceUnresolvedWhy:
      typeof row.evidenceValues?.sourceUnresolvedWhy === 'string'
        ? row.evidenceValues.sourceUnresolvedWhy
        : null,
    fixTypePaused,
  })
  const guidance = findingGuidance(
    {
      topicId: row.topicId,
      kind: row.kind,
      verdict: row.verdict,
      bucket: row.bucket,
      autoFixable: row.autoFixable,
      pageUrl: row.pageUrl,
      affectedUrlCount: row.affectedUrlCount,
      proposedDiff: (row.proposedDiff as FindingProposed) ?? null,
      evidenceValues: (row.evidenceValues as Record<string, unknown> | null) ?? null,
    },
    opts?.fixContext ?? null,
    { fallbackWhy: legacyWhy, fallbackSources: sources },
  )
  const liveRecheck =
    row.evidenceValues && typeof row.evidenceValues.liveRecheck === 'object'
      ? (row.evidenceValues.liveRecheck as UiFinding['liveRecheck'])
      : null
  return {
    id: row.id,
    siteId: row.siteId,
    title: ownTitle(row) ?? copy?.title ?? ownerPlainEnglish(row.verdict) ?? 'Site check',
    whyItMatters: copy?.why ?? null,
    findingClass: classifyFinding({ kind: row.kind, verdict: row.verdict, topicId: row.topicId }),
    classSource: copy?.source ?? null,
    topicId: row.topicId,
    kind: row.kind,
    verdict: row.verdict,
    severity: row.severity,
    detail: row.detail,
    pageUrl: row.pageUrl,
    declarationSite: row.declarationSite,
    affectedUrlCount: row.affectedUrlCount,
    rolledUp: row.affectedUrlCount > 1 && Boolean(row.declarationSite),
    bucket: row.bucket as FindingBucket,
    surfaceClass,
    autoFixable: row.autoFixable,
    reportOnly: row.reportOnly,
    proposedDiff: normalizeProposedDiff(row.proposedDiff),
    evidenceValues:
      (row.evidenceValues as UiFinding['evidenceValues']) ?? null,
    // Only the sources mapped to this finding's code (a noindex finding never
    // cites 404/410 sources).
    sources: guidance.sources,
    internalEvidence: mapInternalEvidence(
      opts?.scopeEvidenceToFinding ? evidenceAboutThisFinding(row, evidence) : evidence,
    ),
    dossierSlug,
    ownerPlainEnglish: ownerPlainEnglish(row.verdict),
    sourceTier: sourceTierForTopic(row.topicId),
    primarySourceId: guidance.sources[0]?.sourceId ?? primarySourceId,
    // Paused fix types and the jurisdiction case keep their specific copy.
    whyNotAutoFixed:
      fixTypePaused || row.verdict === 'human-review-jurisdiction-not-set'
        ? legacyWhy
        : guidance.whyNotFixed,
    plainChange: guidance.change,
    whatToDo: guidance.whatToDo,
    liveRecheck,
    fixTypePaused,
    status: row.status,
    resolvedAt: row.resolvedAt,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    fixedAt: row.fixedAt,
    verificationAt: row.verificationAt,
    postFixStatus: row.postFixStatus,
    regressionObservedAt: row.regressionObservedAt,
    acceptedAt: row.acceptedAt,
    acceptedBy: row.acceptedBy,
    regressionReport: regression
      ? {
          headline: regression.headline,
          detail: regression.detail,
          fixPrUrl: regression.fixPr?.prUrl ?? null,
          fixPrNumber: regression.fixPr?.prNumber ?? null,
        }
      : null,
  }
}

/** Roll up internal evidence across findings for the left-alone view. */
export function aggregateLeftAlone(
  findings: Array<Pick<UiFinding, 'topicId' | 'internalEvidence'>>,
): LeftAloneItem[] {
  const byVerdict = new Map<
    string,
    { whyNotFixed: string; count: number; topicIds: Set<string> }
  >()
  for (const f of findings) {
    for (const e of f.internalEvidence) {
      const why = e.whyNotFixed ?? whyNotFixedOrFallback(e.verdict)
      const cur = byVerdict.get(e.verdict)
      if (cur) {
        cur.count += 1
        cur.topicIds.add(f.topicId)
      } else {
        byVerdict.set(e.verdict, {
          whyNotFixed: why,
          count: 1,
          topicIds: new Set([f.topicId]),
        })
      }
    }
  }
  return Array.from(byVerdict.entries())
    .map(([verdict, v]) => ({
      verdict,
      whyNotFixed: v.whyNotFixed,
      count: v.count,
      topicIds: Array.from(v.topicIds).sort(),
    }))
    .sort((a, b) => b.count - a.count || a.verdict.localeCompare(b.verdict))
}
