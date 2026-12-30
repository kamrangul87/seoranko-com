import type { SiteSkipReason } from '@/lib/placeholder-sites'
/**
 * Findings UI model — normalizes detector buckets for presentation.
 * Detectors are unchanged; this layer only reads their shapes.
 */

export type FindingBucket = 'actionable' | 'informational' | 'internal'

export type FindingSurfaceClass =
  | 'auto-fixable'
  | 'human-review'
  | 'finding'
  | 'informational'
  | 'report-only'
  | 'internal'

export type ProposedDiff = {
  summary: string
  /** Unified-ish preview of the proposed edit when known. */
  before?: string | null
  after?: string | null
  targetPath?: string | null
}

export type SourceCitation = {
  sourceId: number
  url: string | null
  section: string
  requirement: string
  verifiedOn: string
}

export type InternalEvidenceItem = {
  verdict: string
  detail: string
  pageUrl?: string | null
  /** Plain-English reason this suppress/route/skip/ok was left alone. */
  whyNotFixed?: string | null
}

/** Aggregated “checked and left alone” row for the findings list view. */
export type LeftAloneItem = {
  verdict: string
  whyNotFixed: string
  count: number
  topicIds: string[]
}

/**
 * One user-facing (or internal) finding row after optional rollup.
 */
export type UiFinding = {
  id: string
  siteId?: string | null
  /** Plain-English title for customers (docs/FINDINGS-CLASSIFICATION.md). */
  title?: string
  /** One sentence on why it matters for indexing (or why it doesn't block it). */
  whyItMatters?: string | null
  /** BLOCKS_INDEXING | QUALITY | ENHANCEMENT | TOOL_LIMITATION */
  findingClass?: string
  /** Primary source (Google Search Central) for the classification. */
  classSource?: { title: string; url: string } | null
  /** Concrete before → after in plain words; null = no proposed-change box. */
  plainChange?: { label: string; before: string; after: string } | null
  /** The concrete next step for the owner. */
  whatToDo?: string | null
  /** Latest live re-check of the affected URL (display only). */
  liveRecheck?: {
    checkedAt: string
    url: string
    status: number | null
    conditionGone: boolean | null
    observed: string
  } | null
  topicId: string
  kind: string
  verdict: string
  severity: string | null
  detail: string
  pageUrl: string | null
  /** Rolled-up: component / generator / layout name. */
  declarationSite: string | null
  affectedUrlCount: number
  rolledUp: boolean
  bucket: FindingBucket
  surfaceClass: FindingSurfaceClass
  autoFixable: boolean
  /** True when no mechanical fix exists — list/detail must not offer Fix. */
  reportOnly: boolean
  proposedDiff: ProposedDiff | null
  /** Values shown for human-review contradictions (e.g. entity url vs page). */
  evidenceValues: {
    left?: string
    right?: string
    leftLabel?: string
    rightLabel?: string
    /** Shared root-cause links: symptoms attached to a primary finding. */
    relatedFindings?: Array<{
      topicId: string
      verdict: string
      detail: string
      pageUrl?: string | null
      relationship?: string
      rootCause?: string
    }>
    rootCause?: string
    memberUrls?: string[]
    [key: string]: unknown
  } | null
  sources: SourceCitation[]
  /** Suppress / ok / route rows related to this finding — never in the list. */
  internalEvidence: InternalEvidenceItem[]
  dossierSlug: string | null
  /** Fixed owner-facing sentence for this verdict (not model-generated). */
  ownerPlainEnglish: string | null
  /** Source-rule tier for the topic. */
  sourceTier: SourceTier
  /** Preferred _sources.md row id for this topic. */
  primarySourceId: number | null
  /** Why SEORANKO did not auto-apply this listable finding (null if auto-fixable). */
  whyNotAutoFixed: string | null
  /** Circuit breaker: (topic, verdict) auto-fix paused after repeated failures. */
  fixTypePaused?: boolean
  /** open / resolved (absent from a later complete crawl) / regressed (a resolved finding reappeared) / superseded (duplicate group row retired). */
  status: 'open' | 'resolved' | 'regressed' | 'superseded'
  /** Set once status has ever been resolved; preserved across a later regression. */
  resolvedAt: string | null
  firstSeenAt?: string
  lastSeenAt?: string
  /** SEORANKO customer-PR merge time. */
  fixedAt: string | null
  verificationAt: string | null
  postFixStatus: 'verified' | 'verify_failed' | 'regressed' | null
  regressionObservedAt: string | null
  /** Human Mark as OK — leaves Needs you until fingerprint drifts. */
  acceptedAt: string | null
  acceptedBy: string | null
  /** Present when status === 'regressed' — owner-facing copy from buildRegressionReport. */
  regressionReport?: {
    headline: string
    detail: string
    fixPrUrl: string | null
    fixPrNumber: number | null
  } | null
}

export type SourceTier =
  | 'STANDARD'
  | 'VENDOR-DOCUMENTED'
  | 'SEORANKO PRODUCT DECISION'
  | 'OBSERVED'

/** Change Monitoring 3.4 — delta since previous terminal crawl. */
export type WhatChangedGroupUi = {
  key: string
  verdict: string
  title: string
  count: number
  representativeId: string
  pageUrls: string[]
  ids: string[]
}

export type WhatChangedDigestUi = {
  runId: string
  previousRunId: string | null
  generatedAt: string
  summaryLine: string
  stillOpenCount: number
  /** Open findings whose evidence this run could not read again. */
  notRecheckedCount?: number
  newFindingGroups?: WhatChangedGroupUi[]
  newInformationalGroups?: WhatChangedGroupUi[]
  newFindings: Array<{
    id: string
    topicId: string
    verdict: string
    pageUrl: string | null
    status: string
  }>
  resolvedFindings: Array<{
    id: string
    topicId: string
    verdict: string
    pageUrl: string | null
    status: string
  }>
  regressedFindings: Array<{
    id: string
    topicId: string
    verdict: string
    pageUrl: string | null
    status: string
    regressionDetail?: string | null
    fixPrUrl?: string | null
    fixPrNumber?: number | null
  }>
}

export type FindingsListResponse = {
  origin: string
  crawledAt: string | null
  /** When the scheduler crawls this site next (crawl_schedule). Null = no date. */
  nextCrawlAt?: string | null
  /** Why there is no scheduled crawl. */
  crawlSkipReason?: SiteSkipReason | null
  demo: boolean
  siteId: string | null
  /**
   * Master account only — one-run "Fix my site" batch. Non-masters keep
   * per-finding fix flow; run routes return 403.
   */
  canRunFixAgent?: boolean
  crawl: {
    runId: string | null
    status: string | null
    isPartial: boolean
    coverageNotes: Array<{ code: string; detail: string; url?: string }>
    /** Same-host locs found before any cap. */
    urlsFound: number
    /** Locs enqueued (≤ urlsFound). */
    urlsDiscovered: number
    urlsCrawled: number
    urlsFailed?: number
    urlsClientOnly?: number
    /** Cap applied at enqueue, if any. */
    urlCap: number | null
    chunkSize: number
    pagesRendered?: number
    pagesRenderFailed?: number
    /** Cumulative headless render wall-clock ms. */
    totalRenderTimeMs?: number
    /** Last tick/progress write — used for stall detection. */
    updatedAt?: string | null
    /** Crawl wall-clock start (ISO). */
    startedAt?: string | null
    /** Crawl wall-clock end when terminal (ISO); null while running. */
    finishedAt?: string | null
    /** Terminal failure detail — used to detect 15m watchdog stalls. */
    errorDetail?: string | null
    /** Phase 4 progress: discovering / crawling / post_crawl / finishing / terminal. */
    progressPhase?: string | null
    /** URLs still waiting (queued or claimed). */
    urlsQueued?: number
    /** Why a finished crawl stopped before attempting every URL (partial only). */
    partialReason?: string | null
    /** Last time a tick made progress (ISO). */
    lastProgressAt?: string | null
    /** Set when crawled + failed > discovered was observed. */
    invariantViolation?: string | null
    /** Pages whose body needed NUL / surrogate stripping before storage. */
    pagesSanitised?: number
    /** Fetched but not fully checked (checks timed out / failed). Subset of urlsFailed. */
    urlsDetectorFailed?: number
    cancelledAt?: string | null
    /** Current post-crawl step id (persist_graph, link_status, topic_22, …). */
    postCrawlPhase?: string | null
    /** Post-crawl checks that did not run ("Complete with errors"). */
    postCrawlErrors?: Array<{ phase: string; reason: string }>
    /** Platform seen in the site's HTML on this crawl (e.g. 'wordpress'). */
    detectedPlatform?: string | null
  } | null
  /** Present when the latest run is terminal — CM Stage 4. */
  whatChanged?: WhatChangedDigestUi | null
  counts: {
    actionable: number
    informational: number
    /** Omitted / zero for non-master customers. */
    internal: number
  }
  findings: UiFinding[]
  /**
   * Suppress / route / skip / ok reasons attached to listed findings.
   * Internal-bucket rows stay out of `findings`; this is the audit trail view.
   */
  leftAlone: LeftAloneItem[]
}

export type FixFlowStep = 'idle' | 'approved' | 'committed' | 'verified' | 'failed'

export type FixFlowState = {
  findingId: string
  step: FixFlowStep
  approvedAt: string | null
  committedAt: string | null
  /** Always false for real commits; retained for older rows. */
  commitStub: boolean
  commitDetail: string | null
  commitSha?: string | null
  branchName?: string | null
  prUrl?: string | null
  prNumber?: number | null
  previewUrl?: string | null
  verifiedAt: string | null
  verifyOk: boolean | null
  verifyDetail: string | null
  /** True when product merged under auto_merge_enabled gates. */
  autoMerged?: boolean | null
  mergedAt?: string | null
  mergeSha?: string | null
  productionVerifyOk?: boolean | null
  productionVerifyDetail?: string | null
  revertPrUrl?: string | null
  revertPrNumber?: number | null
  needsHumanAttention?: boolean
  flagDetail?: string | null
  /** Why auto-merge did not run (setting off or a gate failed). */
  autoMergeBlockedReason?: string | null
  /** Terminal failure detail from approve/commit/verify. */
  errorDetail?: string | null
}
