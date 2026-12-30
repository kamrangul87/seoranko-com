/**
 * Run shipped HTML-level detectors on crawled pages.
 * Detectors themselves are unchanged — this only calls them.
 *
 * PER-PAGE detectors run per chunk. WHOLE-SITE detectors run once when the
 * frontier is exhausted via runWholeSiteDetectorsOnCrawl (same fix class as
 * topic 43 — chunk graphs invent false findings).
 */

import type { PageDigest } from './page-digest'
import {
  extractStructuredData,
  extractCanonicalDeclarations,
  inspectDocumentHead,
  buildInternalLinkGraph,
  rollupFindingsByDeclarationSite,
  selectRepresentativePageUrl,
  sortMemberUrls,
  inspectSiteSitemaps,
  hasNoindexDirective,
  extractHtmlCanonical,
  normalizeFixStrategyUrl,
  isSitemapXmlDocument,
  classifyDeclarationSite,
  isCollapsibleDeclarationSite,
  type HopRecordingDeps,
  type RollupFindingInput,
} from '@/lib/fix-strategies/shared'
import { neverThrowFetch } from '@/lib/fix-strategies/shared/safe-secondary-fetch'
import { detectBrokenInternalLinks } from '@/lib/fix-strategies/topic-1'
import { detectPotentialSoft404 } from '@/lib/fix-strategies/topic-2b'
import {
  detect5xxResponses,
  type FetchAttemptRecord,
} from '@/lib/fix-strategies/topic-3'
import { detectRedirectTopics } from '@/lib/fix-strategies/topic-4'
import {
  detectTrailingSlashDuplicates,
  detectIndexHtmlDuplicates,
} from '@/lib/fix-strategies/topic-8'
import { resolveDuplicateUrlArtefactPath } from '@/lib/fix-strategies/duplicate-url'
import { detectHttpHttpsDuplicates } from '@/lib/fix-strategies/topic-9'
import { detectWwwNonWwwDuplicates } from '@/lib/fix-strategies/topic-10'
import { detectPathCaseDuplicates } from '@/lib/fix-strategies/topic-11'
import { detectQueryParamDuplicates } from '@/lib/fix-strategies/topic-12'
import { detectCanonicalAbsent } from '@/lib/fix-strategies/topic-13'
import { detectCanonicalTargetNot200 } from '@/lib/fix-strategies/topic-14'
import { detectCanonicalPointsToNoindexed } from '@/lib/fix-strategies/topic-15'
import { detectHtmlHeaderCanonicalDisagree } from '@/lib/fix-strategies/topic-16'
import { detectMultipleCanonicals } from '@/lib/fix-strategies/topic-17'
import { detectNoindexShouldIndex } from '@/lib/fix-strategies/topic-19'
import { detectMetaHeaderDisagree } from '@/lib/fix-strategies/topic-20'
import { detectBlockedRenderResources } from '@/lib/fix-strategies/topic-21'
import { detectRobotsTxtIssues } from '@/lib/fix-strategies/topic-22'
import { detectSitemapMissingOrUnreachable } from '@/lib/fix-strategies/topic-24'
import { detectSitemapXmlInvalid } from '@/lib/fix-strategies/topic-25'
import { detectSitemapNotIndexable } from '@/lib/fix-strategies/topic-26'
import { detectIndexableUrlsAbsent } from '@/lib/fix-strategies/topic-27'
import { linkCrossTopicRootCauses } from './link-cross-topic-root-causes'
import { detectSitemapNotReferencedInRobots } from '@/lib/fix-strategies/topic-28'
import { detectTagsOutsideHead } from '@/lib/fix-strategies/topic-29'
import { detectTitleMissingOrMalformed } from '@/lib/fix-strategies/topic-30'
import { detectMetaDescriptionIssues } from '@/lib/fix-strategies/topic-31'
import { detectDuplicateTitlesDescriptions } from '@/lib/fix-strategies/topic-33'
import { detectLangDeclaration, crossHostRedirectLocation } from '@/lib/fix-strategies/topic-34'
import { detectRequiredPropertiesAbsent } from '@/lib/fix-strategies/topic-35'
import { detectSchemaUrlsDontResolve } from '@/lib/fix-strategies/topic-36'
import { detectInvalidOrMismatchedType } from '@/lib/fix-strategies/topic-37'
import { detectStructuredDataContradictsVisible } from '@/lib/fix-strategies/topic-38'
import { detectDeprecatedTypes } from '@/lib/fix-strategies/topic-39'
import { detectLinksThroughRedirects } from '@/lib/fix-strategies/topic-42'
import { detectOrphanPages } from '@/lib/fix-strategies/topic-43'
import { detectCrawlDepth } from '@/lib/fix-strategies/topic-45'
import { detectMissingReturnLinks } from '@/lib/fix-strategies/topic-46'
import { detectInvalidLanguageRegionCodes } from '@/lib/fix-strategies/topic-47'
import { detectAlternateTargetNotIndexable } from '@/lib/fix-strategies/topic-48'
import { detectImgMissingDimensions } from '@/lib/fix-strategies/topic-49'
import { detectGoogleChosenCanonicalMismatch } from '@/lib/fix-strategies/topic-55'
import { detectDiscoveredNotIndexed } from '@/lib/fix-strategies/topic-56'
import { detectCrawledNotIndexed } from '@/lib/fix-strategies/topic-57'
import { detectIndexedVsCrawlMismatch } from '@/lib/fix-strategies/topic-58'
import { detectImpressionsNoInternalLinks } from '@/lib/fix-strategies/topic-59'
import { detectPaginationSeriesIssues } from '@/lib/fix-strategies/topic-71'
import { detectPrivacyConsentIssues } from '@/lib/fix-strategies/topic-72'
import { detectZeroRawCrawlableAnchors } from '@/lib/fix-strategies/topic-73'
import { detectOriginPrefixedExternalHrefs } from '@/lib/fix-strategies/topic-74'
import { loadPrivacySiteSettings } from '@/lib/compliance/load-privacy-settings'
import {
  isCrawledNotIndexed,
  isDiscoveredNotIndexed,
  loadGscDetectContext,
} from '@/lib/fix-strategies/shared/gsc-detect-context'
import { normalizeCanonicalForGscMatch } from '@/lib/fix-strategies/shared/canonical-normalize'
import { buildIndexDiagnosis } from '@/lib/fix-strategies/shared/index-diagnosis'
import { FIX_STRATEGY_PRODUCT_DECISIONS } from '@/lib/fix-strategies/product-decisions'
import {
  isPaginatedUrl,
  paginationPatternUrlsFromCrawl,
} from '@/lib/fix-strategies/shared/pagination'
import {
  assertAllShippedTopicsWired,
  assertChunkLoopTopics,
  assertPostCrawlTopics,
  CHUNK_LOOP_TOPIC_IDS,
  POST_CRAWL_TOPIC_IDS,
} from '@/lib/fix-strategies/detector-scope'
import {
  classifyFindingBucket, classifySurfaceClass, logUnrecognisedVerdicts } from '../buckets'
import { toolLimitationNotes } from './not-measured'
import { isTransformRegistered } from '../fix-run/apply-registry'
import { sourcesForDossier } from '../sources'
import { IMAGE_SIZE_EVIDENCE_VERSION } from '../stored-finding-rules'
import { dossierSlugForTopic } from '../topic-registry'
import type { CrawledPage } from './fetch-page'
import { htmlForTopic } from '@/lib/crawl-render'
import {
  renderUnavailableEmit,
  RENDER_DEPENDENT_CHUNK_TOPIC_IDS,
} from '@/lib/crawl-render/render-fail-policy'
import { CRAWL_INTER_REQUEST_GAP_MS, type CoverageNote } from './constants'
import type {
  EvidenceResult,
  FetchDeps,
  FetchOutcome,
} from '@/lib/fix-strategies/fetch/types'
import { acquireHostFetchSlot } from './rate-limit'
import { TRANSPORT_FAILURE_STATUS } from '@/lib/fix-strategies/shared/safe-secondary-fetch'
import { isDisallowedByRobots, type RobotsRules } from './crawler-identity'
import {
  CRAWL_IMAGE_PROBES_PER_PAGE,
  CRAWL_URL_VARIANT_PROBE_PAGES_PER_BATCH,
} from './constants'
import { noteDetectorRequest, timedDetector, type DetectorStats } from './detector-stats'

/** HTML body for a detector per its declared representation (raw / rendered / both). */
function pageBodyForTopic(topicId: string, p: CrawledPage): string {
  return htmlForTopic(
    topicId,
    p.rawHtml || p.html,
    p.renderMode === 'rendered' ? p.html : null,
  )
}

export type DetectorEmit = {
  topicId: string
  kind: string
  verdict: string
  severity: string | null
  detail: string
  pageUrl: string
  declarationSite: string | null
  autoFixable: boolean
  proposedDiff: Record<string, unknown> | null
  evidenceValues: Record<string, unknown> | null
  bucket: 'actionable' | 'informational' | 'internal'
}

// Guard at module load: chunk-wired ids must stay PER-PAGE; post-crawl WHOLE-SITE;
// every shipped DETECTOR_SCOPE topic must be wired.
assertChunkLoopTopics(CHUNK_LOOP_TOPIC_IDS)
assertPostCrawlTopics(POST_CRAWL_TOPIC_IDS)
assertAllShippedTopicsWired()

export function makeGapFetchDeps(opts?: {
  /** Aborted when the batch's detector budget is spent — no zombie probes. */
  signal?: AbortSignal
  /** Never probe robots-disallowed URLs (e.g. WooCommerce `?add-to-cart=`). */
  robotsRules?: RobotsRules
}): FetchDeps {
  let lastAt = 0
  const baseFetch = globalThis.fetch.bind(globalThis)
  // Never throw on TLS/DNS/timeout — secondary probes must not kill a tick.
  const safeFetch = neverThrowFetch(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    if (opts?.signal?.aborted) throw new Error('detector_budget_spent')
    if (opts?.robotsRules && isDisallowedByRobots(url, opts.robotsRules)) {
      throw new Error('robots_disallowed_not_probed')
    }
    // Every request to the crawled host — page fetch or detector probe —
    // shares one per-host politeness slot (rate-limit.ts).
    const release = await acquireHostFetchSlot(url, { kind: 'probe' })
    try {
      if (opts?.signal?.aborted) throw new Error('detector_budget_spent')
      noteDetectorRequest(url)
      const timeout = AbortSignal.timeout(8_000)
      const signals = [timeout, init?.signal, opts?.signal].filter(
        (x): x is AbortSignal => x != null,
      )
      const signal = AbortSignal.any(signals)
      return await baseFetch(input, { ...init, signal })
    } finally {
      release()
    }
  })
  return {
    fetch: safeFetch,
    now: () => Date.now(),
    sleep: async (ms: number) => {
      const since = Date.now() - lastAt
      const wait = Math.max(ms, CRAWL_INTER_REQUEST_GAP_MS - since, 0)
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))
      lastAt = Date.now()
    },
  }
}

/**
 * Answer GET/HEAD probes for this batch's own pages from their crawl
 * responses (topics 4–7 / 14 re-requested the page under test), and repeat
 * probes of the same URL from the first response. Only < 400 responses are
 * reused, so topic 68's confirming re-fetch of a 4xx still hits the network.
 */
export function withBatchResponseMemo(
  deps: FetchDeps,
  pages: Array<Pick<CrawledPage, 'requestedUrl' | 'finalUrl' | 'status' | 'rawHtml' | 'headers'>>,
): FetchDeps {
  type Memo = { status: number; headers: [string, string][]; body: string | ArrayBuffer }
  const memo = new Map<string, Memo>()
  const key = (u: string) => u.split('#')[0]!
  for (const p of pages) {
    if (p.status == null || p.status < 200 || p.status >= 300 || !p.headers) continue
    const m: Memo = { status: p.status, headers: [...p.headers.entries()], body: p.rawHtml ?? '' }
    memo.set(key(p.requestedUrl), m)
    if (p.finalUrl) memo.set(key(p.finalUrl), m)
  }
  const replay = (m: Memo, method: string) =>
    new Response(method === 'HEAD' || m.status === 204 || m.status === 304 ? null : m.body, {
      status: m.status,
      headers: m.headers,
    })
  const fetchMemo: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') return deps.fetch(input, init)
    const hit = memo.get(key(url))
    if (hit) {
      noteDetectorRequest(url, { cacheHit: true })
      return replay(hit, method)
    }
    const res = await deps.fetch(input, init)
    if (res.status < 400 && res.status !== TRANSPORT_FAILURE_STATUS && method === 'GET') {
      // Bytes, never text(): decoding an image as UTF-8 replaces its bytes, and the
      // replayed copy of a 300×300 file then reads as 12032×15807.
      const body = await res.clone().arrayBuffer().catch(() => null)
      if (!body) return res
      memo.set(key(url), { status: res.status, headers: [...res.headers.entries()], body })
    }
    return res
  }
  return { ...deps, fetch: fetchMemo }
}

export function hopDepsFromFetch(deps: FetchDeps): HopRecordingDeps {
  return { fetch: deps.fetch }
}

function mapFetchAttempt(outcome: FetchOutcome): FetchAttemptRecord {
  if (outcome.kind === 'http') {
    return {
      status: outcome.status,
      kind: 'http',
      headers: outcome.headers,
      observedAtMs: outcome.observedAtMs,
    }
  }
  if (outcome.kind === 'network-error') {
    return { status: null, kind: 'network', observedAtMs: outcome.observedAtMs }
  }
  return { status: null, kind: outcome.kind, observedAtMs: outcome.observedAtMs }
}

function ingestArray(
  topicId: string,
  kindDefault: string,
  items: unknown[],
  out: DetectorEmit[],
  opts?: {
    defaultVerdict?: string
    /** Forced bucket for internal audit-trail arrays (suppressed/ok/…). */
    forceBucket?: DetectorEmit['bucket']
  },
): void {
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const verdict = String(
      item.verdict ?? item.reason ?? opts?.defaultVerdict ?? '',
    ).trim()
    // Skip malformed rows (e.g. ok[] entries that only have pageUrl/detail
    // were previously defaulting to "unknown" and polluting actionable).
    if (!verdict) continue
    const memberUrls = sortMemberUrls(
      (Array.isArray(item.memberUrls)
        ? (item.memberUrls as unknown[]).filter((u) => typeof u === 'string')
        : Array.isArray(item.observedOn)
          ? // Topic 42: pages sharing one redirect-target rule
            (item.observedOn as unknown[]).filter((u) => typeof u === 'string')
          : []) as string[],
    )
    const pageUrl = String(
      item.pageUrl ??
        item.sourceUrl ??
        item.url ??
        item.urlA ??
        item.loc ??
        selectRepresentativePageUrl(memberUrls) ??
        '',
    )
    const declarationSite =
      typeof item.declarationSite === 'string'
        ? item.declarationSite
        : typeof (item.declaration as { file?: string } | undefined)?.file ===
            'string'
          ? (item.declaration as { file: string }).file
          : null
    const autoFixable =
      item.autoFixable === true || /^auto[-_]/.test(verdict)

    // Topic 49: richer proposedDiff + evidence for UI (human-review shows
    // proposal but is never auto-applied).
    let proposedDiff: Record<string, unknown> | null = null
    let evidenceValues: Record<string, unknown> | null = null

    if (topicId === '49') {
      const proposed =
        item.proposed && typeof item.proposed === 'object'
          ? (item.proposed as { width?: number; height?: number })
          : null
      const srcAttr =
        typeof item.srcAttr === 'string'
          ? item.srcAttr
          : typeof item.src === 'string'
            ? item.src
            : ''
      const declared =
        item.declared && typeof item.declared === 'object'
          ? (item.declared as { width?: number | null; height?: number | null })
          : { width: null, height: null }
      const intrinsic =
        item.intrinsic && typeof item.intrinsic === 'object'
          ? (item.intrinsic as { width?: number; height?: number })
          : null

      const before = `<img${
        declared.width != null ? ` width="${declared.width}"` : ''
      }${declared.height != null ? ` height="${declared.height}"` : ''} src="${srcAttr}">`
      const after =
        proposed?.width != null && proposed?.height != null
          ? `<img width="${proposed.width}" height="${proposed.height}" src="${srcAttr}">`
          : null

      proposedDiff = {
        summary:
          proposed?.width != null && proposed?.height != null
            ? `Set width=${proposed.width} height=${proposed.height} from image header`
            : verdict.startsWith('human-review')
              ? 'Human review — dimensions proposal shown; not auto-applied'
              : 'Proposed dimension change',
        before,
        after,
        targetPath: declarationSite,
        srcAttr,
        proposed,
      }
      evidenceValues = {
        left:
          declared.width != null || declared.height != null
            ? `${declared.width ?? '—'}×${declared.height ?? '—'}`
            : 'missing',
        right: intrinsic
          ? `${intrinsic.width}×${intrinsic.height}`
          : 'unreadable',
        leftLabel: 'Declared',
        rightLabel: 'Intrinsic (file header)',
        sizeEvidence: IMAGE_SIZE_EVIDENCE_VERSION,
        srcAttr,
        ...(item.values && typeof item.values === 'object'
          ? (item.values as Record<string, unknown>)
          : {}),
      }
    } else {
      proposedDiff =
        item.proposed && typeof item.proposed === 'object'
          ? { proposed: item.proposed }
          : item.proposedFromHeading
            ? { proposedFromHeading: item.proposedFromHeading }
            : null
      evidenceValues =
        item.values && typeof item.values === 'object'
          ? (item.values as Record<string, unknown>)
          : item.depth != null || item.shortestPath != null
            ? {
                depth: item.depth ?? null,
                shortestPath: item.shortestPath ?? null,
                renderRequired: item.renderRequired ?? false,
              }
            : null

      // Persist deterministic apply parameters for Fix Agent transforms.
      // Detectors (topic 74, 42, 1) often store href/rewriteHref on
      // `evidenceValues` as well as top-level — merge both so resolve_sources
      // still has a needle after rollup demotes auto-* to finding.
      const nestedEvidence =
        item.evidenceValues && typeof item.evidenceValues === 'object'
          ? (item.evidenceValues as Record<string, unknown>)
          : null
      const applyEv: Record<string, unknown> = {
        ...(nestedEvidence ?? {}),
        ...(evidenceValues ?? {}),
      }
      if (typeof item.href === 'string') applyEv.href = item.href
      if (typeof item.rewriteHref === 'string') applyEv.rewriteHref = item.rewriteHref
      // Topic 42 — both ends of the redirect, as full URLs.
      if (topicId === '42' && typeof item.finalUrl === 'string') {
        applyEv.fromUrl = item.targetUrl
        applyEv.toUrl = item.finalUrl
      }
      // Topic 39 — which type, and since when Google stopped showing it.
      if (topicId === '39' && typeof item.typeName === 'string') {
        applyEv.typeName = item.typeName.replace(/^https?:\/\/schema\.org\//i, '')
        applyEv.withdrawn = item.withdrawn
      }
      if (typeof item.loc === 'string') applyEv.loc = item.loc
      if (typeof item.replaceWith === 'string') applyEv.replaceWith = item.replaceWith
      if (typeof item.preferredForm === 'string') applyEv.preferredForm = item.preferredForm
      if (typeof item.collapseTo === 'string') applyEv.collapseTo = item.collapseTo
      if (typeof item.selfCanonical === 'string') applyEv.selfCanonical = item.selfCanonical
      // Topic 14 — broken canonical href currently in the file (resolution needle).
      if (typeof item.canonicalUrl === 'string') applyEv.canonicalUrl = item.canonicalUrl
      // Topic 43 / related-articles approval fixes
      if (typeof item.anchorText === 'string') applyEv.anchorText = item.anchorText
      if (Array.isArray(item.relatedTargets)) applyEv.relatedTargets = item.relatedTargets
      if (item.requiresApproval === true) applyEv.requiresApproval = true
      // Topic 22 — crawl-delay raw lines for resolveSourceFile.
      const inspection = item.inspection as
        | { crawlDelayLines?: Array<{ raw?: string } | string> }
        | undefined
      if (inspection?.crawlDelayLines && Array.isArray(inspection.crawlDelayLines)) {
        applyEv.crawlDelayLines = inspection.crawlDelayLines.map((line) =>
          typeof line === 'string' ? line : String(line?.raw ?? ''),
        ).filter(Boolean)
      }
      // Topic 17 — body canonical href when collapseTo is absent; declaration
      // count for collapse evidence (expected match count ≠ 1).
      const extraction = item.extraction as
        | {
            head?: Array<{ href?: string; normalized?: string }>
            body?: Array<{ href?: string; normalized?: string }>
          }
        | undefined
      if (extraction) {
        const head = Array.isArray(extraction.head) ? extraction.head : []
        const body = Array.isArray(extraction.body) ? extraction.body : []
        const decls = [...head, ...body]
        if (decls.length > 0) {
          applyEv.declarationCount = decls.length
        }
        if (
          typeof applyEv.collapseTo === 'string' &&
          applyEv.collapseTo &&
          decls.length >= 2
        ) {
          const target = applyEv.collapseTo
          const matching = decls.filter(
            (d) => d.normalized === target || d.href === target,
          ).length
          applyEv.evidenceExpectedCount =
            matching >= 2 ? matching : decls.length
        }
        if (
          !applyEv.collapseTo &&
          body[0]
        ) {
          const bodyHref = body[0].href ?? body[0].normalized
          if (typeof bodyHref === 'string' && bodyHref) {
            applyEv.bodyCanonicalHref = bodyHref
          }
        }
      }
      // Topic 49 — img src for resolution needle.
      if (typeof item.srcAttr === 'string') applyEv.srcAttr = item.srcAttr
      if (
        topicId === '14' &&
        !applyEv.selfCanonical &&
        typeof pageUrl === 'string' &&
        pageUrl
      ) {
        applyEv.selfCanonical = pageUrl
      }
      if (
        topicId === '26' &&
        !applyEv.loc &&
        typeof pageUrl === 'string' &&
        pageUrl
      ) {
        applyEv.loc = pageUrl
      }
      if (
        topicId === '1' &&
        !applyEv.href &&
        typeof item.targetUrl === 'string'
      ) {
        applyEv.href = item.targetUrl
      }
      if (Object.keys(applyEv).length > 0) evidenceValues = applyEv

      // Human-review / finding rows: always surface a decision summary even
      // when there is no mechanical patch.
      if (
        !proposedDiff &&
        (verdict.startsWith('human-review') ||
          verdict.startsWith('finding-') ||
          verdict.startsWith('moderate-'))
      ) {
        proposedDiff = {
          summary: `Review required: ${verdict}`,
          after: typeof item.detail === 'string' ? item.detail : verdict,
        }
      }
    }

    out.push({
      topicId,
      kind: String(item.kind ?? kindDefault),
      verdict,
      severity:
        typeof item.severity === 'string' || item.severity === null
          ? (item.severity as string | null)
          : null,
      detail: typeof item.detail === 'string' ? item.detail : '',
      pageUrl,
      declarationSite,
      autoFixable,
      proposedDiff,
      evidenceValues,
      bucket:
        opts?.forceBucket ??
        classifyFindingBucket({ verdict, kind: String(item.kind ?? kindDefault), topicId }),
    })
  }
}

export function takeBuckets(
  topicId: string,
  kind: string,
  result: unknown,
  out: DetectorEmit[],
  pageUrlFallback?: string,
): void {
  if (!result || typeof result !== 'object') return
  const r = result as Record<string, unknown>
  const inject = (items: unknown[]): unknown[] => {
    if (!pageUrlFallback) return items
    return items.map((raw) => {
      if (!raw || typeof raw !== 'object') return raw
      const item = raw as Record<string, unknown>
      if (item.pageUrl || item.sourceUrl || item.url || item.urlA) return raw
      return { ...item, pageUrl: pageUrlFallback }
    })
  }
  // Surface buckets (metrics = topic 45 architecture reporting)
  for (const key of ['findings', 'informational', 'metrics'] as const) {
    const arr = r[key]
    if (Array.isArray(arr)) ingestArray(topicId, kind, inject(arr), out)
  }
  // Internal audit trail — never surface as actionable (topic 1/42 use
  // bare `reason` strings like scheme-filter / status-200).
  for (const key of [
    'observations',
    'suppressed',
    'routed',
    'routedCauses',
    'ok',
  ] as const) {
    const arr = r[key]
    if (!Array.isArray(arr)) continue
    ingestArray(topicId, kind, inject(arr), out, {
      defaultVerdict: key === 'ok' ? 'ok' : undefined,
      forceBucket: 'internal',
    })
  }
}

/**
 * PER-PAGE detectors across a chunk of crawled pages (same origin).
 * WHOLE-SITE detectors are deliberately excluded — see runWholeSiteDetectorsOnCrawl.
 */
export type PriorFiveXXObservation = { status: number | null; observedAtMs: number }

export async function runDetectorsOnPages(
  origin: string,
  pages: CrawledPage[],
  priorFiveXXByUrl?: Map<string, PriorFiveXXObservation>,
  opts?: {
    /** Per-detector wall time + outbound requests (detector-stats.ts). */
    stats?: DetectorStats
    /** Aborts every probe when the batch's detector budget is spent. */
    signal?: AbortSignal
    robotsRules?: RobotsRules
  },
): Promise<DetectorEmit[]> {
  const out: DetectorEmit[] = []
  const stats = opts?.stats

  // urlset/sitemapindex bodies are sitemap detector INPUT (24–28), not HTML
  // pages — exclude from every HTML per-page detector (2b, 30, 34, …).
  // Content detectors inspect document HTML — only confirmed 200 responses.
  // 3xx pages (e.g. /old-blog → 308) must not raise missing-lang / head / etc.
  const usable = pages.filter(
    (p) =>
      p.streamComplete &&
      !p.clientOnly &&
      !p.crawlerCausedBackoff &&
      p.html &&
      !isSitemapXmlDocument(p.html) &&
      p.status === 200,
  )
  // Redirect topics need 3xx seeds as well as 200 pages.
  const redirectSeeds = pages.filter(
    (p) =>
      p.streamComplete &&
      !p.clientOnly &&
      !p.crawlerCausedBackoff &&
      p.status != null &&
      p.status >= 200 &&
      p.status < 400 &&
      !isSitemapXmlDocument(p.html || ''),
  )

  // Do NOT invent shared generator:site-* declaration sites. Hand-authored
  // HTML (e.g. autodun blog pages) is page-local — each URL is its own
  // declaration site. Faking a site-wide generator collapses all pages that
  // share a verdict into one finding and hides actionable per-page work.
  const fetchDeps = withBatchResponseMemo(
    makeGapFetchDeps({ signal: opts?.signal, robotsRules: opts?.robotsRules }),
    pages,
  )
  const hopDeps = hopDepsFromFetch(fetchDeps)
  const dupPages = usable.map((p) => ({ url: p.finalUrl, body: p.html }))
  // Topics 9/10: http:// and www. variant redirects are host-wide config —
  // a sample of pages per batch answers them (CRAWL_URL_VARIANT_PROBE_PAGES_PER_BATCH).
  const variantPages = dupPages.slice(0, CRAWL_URL_VARIANT_PROBE_PAGES_PER_BATCH)

  // Batch-style PER-PAGE detectors — each page is independent;
  // running on a chunk does not invent cross-URL false positives.
  if (redirectSeeds.length > 0) {
    // Topics 4–7: one redirect walk, four topic emits
    {
      const { findings } = await timedDetector(stats, '4-7 redirects', () =>
        detectRedirectTopics(
          redirectSeeds.map((p) => ({ url: p.finalUrl || p.requestedUrl })),
          { deps: hopDeps },
        ),
      )
      for (const f of findings) {
        for (const [id, kind, part] of [
          ['4', 'redirect/chain', f.topic4],
          ['5', 'redirect/loop', f.topic5],
          ['6', 'redirect/temporary-where-permanent', f.topic6],
          ['7', 'redirect/target-not-200', f.topic7],
        ] as const) {
          takeBuckets(
            id,
            kind,
            { findings: [{ ...part, pageUrl: f.originUrl }] },
            out,
          )
        }
      }
    }
  }

  if (usable.length > 0) {
    // Topics 9–12: duplicate URL forms (per-page; peer probe). Topic 8
    // (trailing-slash + index-html) runs post-crawl with a full discovery set.
    takeBuckets(
      '9',
      'duplicate-url/http-https',
      await timedDetector(stats, '9 HttpHttpsDuplicates', () =>
        detectHttpHttpsDuplicates(variantPages, { deps: hopDeps }),
      ),
      out,
    )
    takeBuckets(
      '10',
      'duplicate-url/www-non-www',
      await timedDetector(stats, '10 WwwNonWwwDuplicates', () =>
        detectWwwNonWwwDuplicates(variantPages, { deps: hopDeps }),
      ),
      out,
    )
    takeBuckets(
      '11',
      'duplicate-url/path-case',
      await timedDetector(stats, '11 PathCaseDuplicates', () =>
        detectPathCaseDuplicates(dupPages, { deps: hopDeps }),
      ),
      out,
    )
    takeBuckets(
      '12',
      'duplicate-url/query-params',
      await timedDetector(stats, '12 QueryParamDuplicates', () =>
        detectQueryParamDuplicates(dupPages, { deps: hopDeps }),
      ),
      out,
    )

    takeBuckets(
      '13',
      'canonical/tag-absent',
      detectCanonicalAbsent(
        usable.map((p) => ({
          url: p.finalUrl,
          body: p.html,
          headers: p.headers,
          duplicatesProven: false,
        })),
      ),
      out,
    )
    takeBuckets(
      '14',
      'canonical/target-not-200',
      await timedDetector(stats, '14 CanonicalTargetNot200', () =>
        detectCanonicalTargetNot200(
          usable.map((p) => ({
            url: p.finalUrl,
            body: p.html,
            headers: p.headers,
            pageReturns200: p.status === 200,
          })),
          { deps: hopDeps },
        ),
      ),
      out,
    )
    takeBuckets(
      '16',
      'canonical/html-header-disagree',
      detectHtmlHeaderCanonicalDisagree(
        usable.map((p) => ({
          url: p.finalUrl,
          body: p.html,
          headers: p.headers,
        })),
      ),
      out,
    )
    takeBuckets(
      '17',
      'canonical/multiple-tags',
      detectMultipleCanonicals(
        usable.map((p) => ({
          url: p.finalUrl,
          body: p.html,
          headers: p.headers,
        })),
      ),
      out,
    )
    takeBuckets(
      '20',
      'indexability/meta-header-disagree',
      detectMetaHeaderDisagree(
        usable.map((p) => ({
          url: p.finalUrl,
          body: pageBodyForTopic('20', p),
          headers: p.headers,
        })),
      ),
      out,
    )
    // Topics 1 + 42 (link-target status) run once per crawl in the
    // post-crawl link_status pass — see runLinkStatusDetectors.
  }

  // Topic 73/74: include client-only SPA shells (raw HTML is the signal).
  const rawJudgePages = pages.filter(
    (p) =>
      p.streamComplete &&
      !p.crawlerCausedBackoff &&
      p.status === 200 &&
      (p.rawHtml || p.html) &&
      !isSitemapXmlDocument(p.rawHtml || p.html || ''),
  )
  // Topic 32 — client-rendered shell served thin/missing core content (raw)
  for (const p of rawJudgePages) {
    const { detectClientRenderedThinOrMissingHeadings } = await import(
      '@/lib/fix-strategies/topic-32/detect'
    )
    takeBuckets(
      '32',
      'content/client-rendered-shell',
      detectClientRenderedThinOrMissingHeadings({
        html: pageBodyForTopic('32', p),
        pageUrl: p.finalUrl,
      }),
      out,
      p.finalUrl,
    )
  }
  takeBuckets(
    '73',
    'crawlability/zero-raw-crawlable-anchors',
    detectZeroRawCrawlableAnchors({
      origin,
      pages: rawJudgePages.map((p) => ({
        pageUrl: p.finalUrl,
        rawHtml: p.rawHtml || '',
        renderedHtml:
          p.renderMode === 'rendered' && p.html !== p.rawHtml ? p.html : null,
      })),
    }),
    out,
  )
  for (const p of rawJudgePages) {
    takeBuckets(
      '74',
      'internal-links/origin-prefixed-external-href',
      detectOriginPrefixedExternalHrefs(p.rawHtml || p.html || '', p.finalUrl),
      out,
      p.finalUrl,
    )
  }

  for (const p of usable) {
    const pageUrl = p.finalUrl
    const renderFailed = p.renderMode === 'render_failed'

    // Topic 2b: potential soft 404 — raw. A shell whose render failed has no
    // judgeable content: no soft-404 verdict on a blank shell.
    if (!(renderFailed && p.renderEvidence?.renderNeeded)) {
      takeBuckets(
        '2b',
        'indexability/potential-soft-404',
        detectPotentialSoft404({
          pageUrl,
          status: p.status,
          html: pageBodyForTopic('2b', p),
          contentClientOnly: p.clientOnly,
        }),
        out,
        pageUrl,
      )
    }

    // Topic 3: 5xx — only with ≥2 fetch attempts — raw
    if (p.evidence.attempts.length >= 2) {
      takeBuckets(
        '3',
        'availability/5xx',
        detect5xxResponses({
          pageUrl,
          attempts: p.evidence.attempts.map(mapFetchAttempt),
          liveStatus: p.status,
          priorObservation: priorFiveXXByUrl?.get(pageUrl) ?? null,
        }),
        out,
        pageUrl,
      )
    }

    // Render-dependent checks: mark unavailable; do not judge the empty shell.
    if (renderFailed) {
      out.push(
        renderUnavailableEmit({
          pageUrl,
          renderError: p.renderEvidence?.renderError ?? p.errorDetail,
          skippedTopicIds: [...RENDER_DEPENDENT_CHUNK_TOPIC_IDS],
        }),
      )
      continue
    }

    const contentHtml = pageBodyForTopic('35', p)
    const extraction = extractStructuredData(contentHtml, pageUrl)
    const head = inspectDocumentHead(contentHtml)
    void extractCanonicalDeclarations

    takeBuckets(
      '29',
      'head/tags-outside-head',
      detectTagsOutsideHead({ inspection: head }),
      out,
      pageUrl,
    )
    takeBuckets(
      '30',
      'head/missing-or-malformed-title',
      detectTitleMissingOrMalformed({
        page: {
          inspection: head,
          status200: p.status === 200,
          headers: p.headers,
          body: pageBodyForTopic('30', p),
        },
      }),
      out,
      pageUrl,
    )
    takeBuckets(
      '31',
      'head/missing-meta-description',
      detectMetaDescriptionIssues({
        page: {
          inspection: head,
          status200: p.status === 200,
          headers: p.headers,
          body: pageBodyForTopic('31', p),
        },
      }),
      out,
      pageUrl,
    )
    takeBuckets(
      '34',
      'head/missing-or-wrong-lang',
      detectLangDeclaration({
        inspection: head,
        crossHostRedirectLocation: crossHostRedirectLocation(
          p.requestedUrl || p.finalUrl,
          p.status,
          p.headers.get('location') ?? p.headers.get('Location'),
        ),
      }),
      out,
      pageUrl,
    )
    takeBuckets(
      '35',
      'structured-data/required-properties-absent',
      detectRequiredPropertiesAbsent({
        html: contentHtml,
        pageUrl,
        extraction,
      }),
      out,
      pageUrl,
    )
    // Topic 36: probes omitted (partial OK). Findings use `url` for the
    // schema property value — map pageUrl explicitly so ingestArray does
    // not treat that property URL as the crawl page.
    {
      const t36 = detectSchemaUrlsDontResolve({
        html: contentHtml,
        pageUrl,
        extraction,
      })
      takeBuckets(
        '36',
        'structured-data/urls-dont-resolve',
        {
          ...t36,
          findings: t36.findings.map((f) => ({ ...f, pageUrl })),
        },
        out,
        pageUrl,
      )
    }
    takeBuckets(
      '37',
      'structured-data/invalid-or-mismatched-type',
      detectInvalidOrMismatchedType({
        html: contentHtml,
        pageUrl,
        extraction,
      }),
      out,
      pageUrl,
    )
    takeBuckets(
      '38',
      'structured-data/contradicts-visible-page',
      detectStructuredDataContradictsVisible({
        html: contentHtml,
        pageUrl,
        extraction,
        // Page-local markup unless a real shared generator path is known.
        declarationSite: pageUrl,
      }),
      out,
      pageUrl,
    )
    takeBuckets(
      '39',
      'structured-data/deprecated-types',
      detectDeprecatedTypes({
        html: contentHtml,
        pageUrl,
        extraction,
      }),
      out,
      pageUrl,
    )
    // Topics 40/41 — presence checks: add minimal JSON-LD for Article/FAQ
    {
      const { detectArticleSchemaMissing } = await import(
        '@/lib/fix-strategies/topic-40/detect'
      )
      takeBuckets(
        '40',
        'structured-data/missing-article',
        detectArticleSchemaMissing({
          html: contentHtml,
          pageUrl,
          extraction,
        }),
        out,
        pageUrl,
      )
    }
    // Topic 41 (FAQ markup) is not run: Google limits FAQ rich results to
    // well-known government and health sites (Aug 2023), so it is never
    // suggested. See topic-41/detect.ts.

    const img = await timedDetector(stats, '49 ImgMissingDimensions', () => detectImgMissingDimensions(
      pageBodyForTopic('49', p),
      pageUrl,
      {
      fetch: fetchDeps.fetch,
      maxImageProbes: CRAWL_IMAGE_PROBES_PER_PAGE,
      // Page-local HTML file / route — not a shared image generator.
      declarationSite: pageUrl,
    }))
    takeBuckets('49', 'performance/img-missing-dimensions', img, out, pageUrl)
  }

  return out
}

/**
 * Topics 1 + 42 — link-target status, run once per crawl over crawled pages
 * (post-crawl link_status phase). Target status comes from `evidenceFor`
 * (crawl-evidence-source.ts): the crawl's own fetches first, then at most one
 * capped probe per uncrawled URL; robots-disallowed targets are never probed.
 */
export async function runLinkStatusDetectorsTopic1(input: {
  page: { url: string; html: string }
  evidenceFor: (url: string) => Promise<EvidenceResult>
  deps: FetchDeps
  stats?: DetectorStats
}): Promise<DetectorEmit[]> {
  const out: DetectorEmit[] = []
  takeBuckets(
    '1',
    'internal-links/broken',
    await timedDetector(input.stats, '1 BrokenInternalLinks', () =>
      detectBrokenInternalLinks(input.page.html, input.page.url, {
        deps: input.deps,
        evidenceFor: input.evidenceFor,
      }),
    ),
    out,
    input.page.url,
  )
  return out
}

export async function runLinkStatusDetectorsTopic42(input: {
  pages: Array<{ url: string; html: string }>
  evidenceFor: (url: string) => Promise<EvidenceResult>
  deps: FetchDeps
  stats?: DetectorStats
}): Promise<DetectorEmit[]> {
  const out: DetectorEmit[] = []
  if (input.pages.length === 0) return out
  takeBuckets(
    '42',
    'internal-links/through-redirects',
    await timedDetector(input.stats, '42 LinksThroughRedirects', () =>
      detectLinksThroughRedirects(input.pages, {
        deps: input.deps,
        evidenceFor: input.evidenceFor,
      }),
    ),
    out,
  )
  return out
}

export type WholeSitePageInput = {
  url: string
  html: string
  status: number | null
  clientOnly: boolean
  inSitemap?: boolean
  headers?: Headers
  /** Set when `html` is the page digest, not the page (see page-digest.ts). */
  digest?: Pick<PageDigest, 'words' | 'privacy'>
}

/**
 * WHOLE-SITE detectors — run once when the frontier is drained.
 * Covers sitemap set (24/25/26/27/28), robots (19/21/22), cross-URL head (33),
 * link graph (43/45), canonical→noindex (15), and hreflang (46/47/48).
 */
export type WholeSiteDetectorOptions = {
  /** When set and GSC is active, topics 55–59 run against stored Inspection/metrics. */
  siteId?: string | null
}

export async function runWholeSiteDetectorsOnCrawl(
  origin: string,
  pages: WholeSitePageInput[],
  options?: WholeSiteDetectorOptions,
): Promise<DetectorEmit[]> {
  const out: DetectorEmit[] = []
  if (pages.length === 0) return out

  // Sitemap XML documents stay out of HTML whole-site checks (27-as-page,
  // 19/21/33/43/45/46–48, …). Topics 24–28 still run via inspectSiteSitemaps.
  // Whole-site HTML detectors also require status 200 (skip 3xx redirect bodies).
  const usableHtml = pages.filter(
    (p) =>
      !p.clientOnly &&
      p.html &&
      !isSitemapXmlDocument(p.html) &&
      p.status === 200,
  )

  const fetchDeps = makeGapFetchDeps()

  // Build crawl map for topic 15 target resolution
  const crawlByNorm = new Map<string, WholeSitePageInput>()
  for (const p of pages) {
    const norm = normalizeFixStrategyUrl(p.url) ?? p.url.replace(/\/$/, '')
    crawlByNorm.set(norm, p)
    crawlByNorm.set(p.url, p)
    crawlByNorm.set(p.url.replace(/\/$/, ''), p)
  }

  // --- Sitemap / robots site artefacts (22, 24, 25, 26, 27, 28) ---
  let inspection: Awaited<ReturnType<typeof inspectSiteSitemaps>> | null = null
  try {
    // Always probe the conventional /sitemap.xml path. Many sites (including
    // the SEORANKO fixture) omit Sitemap: from robots.txt; without this,
    // topics 26–28 never see locs and emit nothing / false omissions.
    inspection = await inspectSiteSitemaps({
      originUrl: origin,
      deps: fetchDeps,
      discoveredSitemapUrls: [`${origin.replace(/\/$/, '')}/sitemap.xml`],
    })
    takeBuckets(
      '24',
      'sitemap/missing-or-unreachable',
      detectSitemapMissingOrUnreachable({ inspection }),
      out,
      `${origin}/sitemap.xml`,
    )
    takeBuckets(
      '25',
      'sitemap/xml-invalid',
      detectSitemapXmlInvalid({ inspection }),
      out,
      `${origin}/sitemap.xml`,
    )
    takeBuckets(
      '28',
      'sitemap/not-referenced-in-robots',
      detectSitemapNotReferencedInRobots({ inspection }),
      out,
      `${origin}/robots.txt`,
    )

    // Topic 22: reuse robots inspection from sitemap inspect when available
    takeBuckets(
      '22',
      'robots/invalid-or-unreachable',
      await detectRobotsTxtIssues({
        originUrl: origin,
        deps: hopDepsFromFetch(fetchDeps),
        inspection: inspection.robots,
      }),
      out,
      `${origin}/robots.txt`,
    )

    // Topic 26: each urlset document with a body
    for (const doc of inspection.documents) {
      if (!doc.body || !doc.parsed || doc.parsed.kind !== 'urlset') continue
      const detected = await detectSitemapNotIndexable(
        doc.body,
        {
          artefactPath: doc.url,
          isGenerated: true,
          generatorPath: null,
          appDir: 'app',
          siteOrigin: origin,
        },
        fetchDeps,
      )
      takeBuckets(
        '26',
        'sitemap/not-indexable',
        {
          findings: detected.findings.map((f) => ({
            ...f,
            pageUrl: f.loc,
          })),
          ok: detected.ok.map((loc) => ({ pageUrl: loc, verdict: 'ok' })),
        },
        out,
        doc.url,
      )
    }
  } catch {
    // Site-level sitemap inspect failure is recorded as coverage elsewhere;
    // still try topic 22 without a shared inspection.
    try {
      takeBuckets(
        '22',
        'robots/invalid-or-unreachable',
        await detectRobotsTxtIssues({
          originUrl: origin,
          deps: hopDepsFromFetch(fetchDeps),
        }),
        out,
        `${origin}/robots.txt`,
      )
    } catch {
      // do not abort other whole-site detectors
    }
  }

  // Topic 21: blocked render resources (needs robots inspection)
  if (usableHtml.length > 0) {
    takeBuckets(
      '21',
      'robots/blocked-render-resources',
      detectBlockedRenderResources(
        usableHtml.map((p) => ({
          url: p.url,
          html: p.html,
          headers: p.headers,
          indexable:
            (p.status ?? 0) === 200 &&
            !hasNoindexDirective(
              p.headers ?? new Headers(),
              p.html,
              'text/html',
            ),
        })),
        inspection?.robots ?? null,
      ),
      out,
    )
  }

  // Link graph once for 27 (internallyLinked), 43, 45 — never treat
  // urlset/sitemapindex URLs as HTML graph nodes (topic 43 orphan FPs).
  const hasClientOnlyPages = pages.some((p) => p.clientOnly)
  const graphPages = pages
    .filter(
      (p) =>
        (p.html || p.clientOnly) &&
        !(p.html && isSitemapXmlDocument(p.html)),
    )
    .map((p) => ({
      url: p.url,
      html: p.clientOnly ? '' : p.html,
      status: p.status,
      inSitemap: p.inSitemap === true,
    }))
  const graph = buildInternalLinkGraph({
    originUrl: origin,
    pages: graphPages,
  })
  const inboundLinked = new Set(
    graph.edges.filter((e) => e.crawlable).map((e) => e.toNormalized),
  )
  // Homepage is reachable by definition
  if (graph.homepageNormalized) inboundLinked.add(graph.homepageNormalized)

  // Discovery set for topic 8: crawl URLs + sitemap locs + internal link targets
  const discoveredNormalized = new Set<string>()
  const addDiscovered = (u: string | null | undefined) => {
    if (!u) return
    const n = normalizeFixStrategyUrl(u)
    if (n) discoveredNormalized.add(n)
  }
  for (const p of pages) addDiscovered(p.url)
  if (inspection) {
    for (const loc of inspection.allLocsNormalized) discoveredNormalized.add(loc)
  }
  for (const e of graph.edges) {
    addDiscovered(e.fromNormalized)
    addDiscovered(e.toNormalized)
  }

  // Topic 8: trailing-slash + index.html (needs full discovery set)
  if (usableHtml.length > 0) {
    const hopDeps = hopDepsFromFetch(fetchDeps)
    const dupPages = usableHtml.map((p) => ({ url: p.url, body: p.html }))
    const sitemapUrls = inspection
      ? Array.from(inspection.allLocsNormalized)
      : []
    const internalLinkUrls = Array.from(inboundLinked)
    const signals = {
      sitemapUrls,
      internalLinkUrls,
    }
    const htmlSamples = usableHtml.map((p) => p.html).slice(0, 5)
    const artefactPath = resolveDuplicateUrlArtefactPath({ htmlSamples })
    takeBuckets(
      '8',
      'duplicate-url/trailing-slash',
      await detectTrailingSlashDuplicates(dupPages, {
        deps: hopDeps,
        discoveredNormalized,
        signals,
        artefactPath,
        htmlSamples,
      }),
      out,
    )
    takeBuckets(
      '8',
      'duplicate-url/index-html',
      await detectIndexHtmlDuplicates(dupPages, {
        deps: hopDeps,
        discoveredNormalized,
        signals,
        artefactPath,
        htmlSamples,
      }),
      out,
    )
  }

  if (inspection) {
    takeBuckets(
      '27',
      'sitemap/indexable-urls-absent',
      detectIndexableUrlsAbsent({
        inspection,
        pages: usableHtml.map((p) => {
          const norm =
            normalizeFixStrategyUrl(p.url) ?? p.url.replace(/\/$/, '')
          return {
            url: p.url,
            status200: (p.status ?? 0) === 200,
            body: p.html,
            headers: p.headers,
            internallyLinked:
              inboundLinked.has(norm) ||
              inboundLinked.has(p.url.replace(/\/$/, '')),
            // Topic 27 guard: paginated page-N may be deliberately omitted from sitemap.
            parameterised: isPaginatedUrl(p.url),
          }
        }),
      }),
      out,
      `${origin}/sitemap.xml`,
    )
  }

  // --- Topic 15: canonical points to noindexed (resolve target from crawl) ---
  for (const p of usableHtml) {
    const headers = p.headers ?? new Headers()
    const extraction = extractCanonicalDeclarations(
      p.html,
      headers,
      p.url,
      'text/html',
    )
    const decl =
      extraction.effectiveHead ??
      (extraction.header.length === 1 ? extraction.header[0]! : null)
    const targetNorm = decl?.normalized ?? null
    let targetPage: WholeSitePageInput | null = null
    if (targetNorm) {
      targetPage =
        crawlByNorm.get(targetNorm) ??
        crawlByNorm.get(targetNorm.replace(/\/$/, '')) ??
        null
    }
    takeBuckets(
      '15',
      'canonical/points-to-noindexed',
      detectCanonicalPointsToNoindexed({
        pageUrl: p.url,
        html: p.html,
        headers,
        target: targetPage
          ? {
              url: targetPage.url,
              status: targetPage.status ?? 0,
              html: targetPage.html,
              headers: targetPage.headers,
              repoNoindex: 'indeterminate',
            }
          : null,
      }),
      out,
      p.url,
    )
  }

  // --- Topic 19: noindex that should index (inSitemap from inspection) ---
  if (usableHtml.length > 0) {
    const sitemapLocs = inspection?.allLocsNormalized ?? new Set<string>()
    takeBuckets(
      '19',
      'indexability/noindex-should-index',
      detectNoindexShouldIndex(
        usableHtml.map((p) => {
          const norm =
            normalizeFixStrategyUrl(p.url) ?? p.url.replace(/\/$/, '')
          return {
            url: p.url,
            body: p.html,
            headers: p.headers,
            inSitemap:
              p.inSitemap === true ||
              sitemapLocs.has(norm) ||
              sitemapLocs.has(p.url) ||
              sitemapLocs.has(p.url.replace(/\/$/, '')),
            repoNoindex: 'indeterminate' as const,
          }
        }),
      ),
      out,
    )
  }

  // --- Topic 33: duplicate titles/descriptions across full crawl set ---
  if (usableHtml.length >= 2) {
    const topic33Pages = usableHtml.map((p) => {
      const head = inspectDocumentHead(p.html)
      const noindex = hasNoindexDirective(
        p.headers ?? new Headers(),
        p.html,
        'text/html',
      )
      const canonical = extractHtmlCanonical(p.html, p.url, 'text/html')
      return {
        url: p.url,
        inspection: head,
        indexable: (p.status ?? 0) === 200 && !noindex,
        canonicalTarget: canonical
          ? normalizeFixStrategyUrl(canonical, p.url)
          : null,
        // Shared titles across a paginated series are often legitimate (P1).
        paginated: isPaginatedUrl(p.url),
      }
    })
    takeBuckets(
      '33',
      'head/duplicate-titles-descriptions',
      detectDuplicateTitlesDescriptions({ pages: topic33Pages }),
      out,
    )
  }

  // --- Topic 43: orphans (full-run graph) ---
  takeBuckets(
    '43',
    'internal-links/orphan-pages',
    detectOrphanPages({ graph, hasClientOnlyPages }),
    out,
  )

  // --- Topic 45: crawl depth (same graph) ---
  takeBuckets(
    '45',
    'internal-links/crawl-depth',
    detectCrawlDepth({
      graph,
      paginationPatternUrls: paginationPatternUrlsFromCrawl(
        pages.map((p) => p.url),
      ),
    }),
    out,
  )

  // --- Topic 71: paginated series misconfiguration ---
  takeBuckets(
    '71',
    'pagination/series-misconfigured',
    detectPaginationSeriesIssues({
      pages: usableHtml.map((p) => ({
        url: p.url,
        html: p.html,
        status: p.status,
      })),
    }),
    out,
  )

  // --- Topic 72: privacy & consent ---
  {
    const privacySettings = await loadPrivacySiteSettings(options?.siteId ?? null)
    takeBuckets(
      '72',
      'privacy/consent',
      detectPrivacyConsentIssues({
        originUrl: origin,
        jurisdiction: privacySettings?.jurisdiction ?? null,
        pages: usableHtml.map((p) => ({
          url: p.url,
          html: p.html,
          headers: p.headers ?? null,
        })),
      }),
      out,
    )
  }

  // --- Topics 46/47/48: hreflang (same collect) ---
  if (usableHtml.length > 0) {
    const hreflangCollect = {
      originUrl: origin,
      pages: usableHtml.map((p) => ({
        url: p.url,
        html: p.html,
        headers: p.headers,
        status: p.status,
      })),
      sitemap: inspection,
    }
    takeBuckets(
      '46',
      'hreflang/missing-return-links',
      detectMissingReturnLinks({ collect: hreflangCollect }),
      out,
    )
    takeBuckets(
      '47',
      'hreflang/invalid-language-region-codes',
      detectInvalidLanguageRegionCodes({ collect: hreflangCollect }),
      out,
    )
    takeBuckets(
      '48',
      'hreflang/alternate-target-not-indexable',
      detectAlternateTargetNotIndexable({ collect: hreflangCollect }),
      out,
    )
  }

  // --- Topics 55–59: GSC-dependent (silent without active connection) ---
  const gsc = await loadGscDetectContext(options?.siteId ?? null)
  if (gsc) {
    const orphanNormalized = new Set<string>()
    for (const n of graph.nodes) {
      if (n.urlNormalized === graph.homepageNormalized) continue
      const inbound = graph.edges.filter(
        (e) => e.crawlable && e.toNormalized === n.urlNormalized,
      )
      if (inbound.length === 0) orphanNormalized.add(n.urlNormalized)
    }

    const crawledNormalized = new Set<string>()
    const declaredCanonicalByUrl = new Map<string, string | null>()
    for (const p of pages) {
      const norm =
        normalizeCanonicalForGscMatch(p.url) ||
        normalizeFixStrategyUrl(p.url) ||
        p.url
      const sitemapDoc = Boolean(p.html && isSitemapXmlDocument(p.html))
      if (
        p.status != null &&
        p.status >= 200 &&
        p.status < 400 &&
        !p.clientOnly &&
        !sitemapDoc
      ) {
        crawledNormalized.add(norm)
      }
      if (p.html && !sitemapDoc) {
        const canon = extractHtmlCanonical(p.html, p.url, 'text/html')
        declaredCanonicalByUrl.set(
          norm,
          canon ? normalizeCanonicalForGscMatch(canon) : null,
        )
      }
    }

    const onlyNoncrawlableNormalized = new Set<string>()
    for (const e of graph.edges) {
      if (!e.crawlable && e.toNormalized) {
        const hasCrawlable = graph.edges.some(
          (x) => x.crawlable && x.toNormalized === e.toNormalized,
        )
        if (!hasCrawlable) onlyNoncrawlableNormalized.add(e.toNormalized)
      }
    }

    takeBuckets(
      '55',
      'gsc/google-chosen-canonical-mismatch',
      detectGoogleChosenCanonicalMismatch({
        gsc,
        declaredCanonicalByUrl,
      }),
      out,
    )

    // Topic 73 again for high-impression URLs (impressions from GSC).
    const floor = FIX_STRATEGY_PRODUCT_DECISIONS.impressionsFloor
    const highImpressionNormalized = new Set<string>()
    if (typeof floor === 'number') {
      for (const m of gsc.metrics) {
        if (m.impressions >= floor) highImpressionNormalized.add(m.urlNormalized)
      }
    }
    if (highImpressionNormalized.size > 0) {
      takeBuckets(
        '73',
        'crawlability/zero-raw-crawlable-anchors',
        detectZeroRawCrawlableAnchors({
          origin,
          highImpressionNormalized,
          pages: usableHtml.map((p) => ({
            pageUrl: p.url,
            // Post-crawl store may only keep detector HTML; treat as raw for
            // high-impression re-check (chunk pass already judged true raw).
            rawHtml: p.html || '',
            renderedHtml: null,
          })),
          normalizeUrl: (u) =>
            normalizeCanonicalForGscMatch(u) ||
            normalizeFixStrategyUrl(u) ||
            u,
        }),
        out,
      )
    }

    // Index Diagnosis inputs (raw-ish HTML from crawl store).
    const sitePagesRaw = usableHtml.map((p) => ({
      pageUrl: p.url,
      rawHtml: p.html || '',
    }))
    const pageByNorm = new Map(
      usableHtml.map((p) => {
        const n =
          normalizeCanonicalForGscMatch(p.url) ||
          normalizeFixStrategyUrl(p.url) ||
          p.url
        return [n, p] as const
      }),
    )

    // Topic 57: list independent findings already raised on the same URL
    // (never as cause — B12). Built from emits so far in this post-crawl pass
    // plus any prior per-chunk emits already in `out` when callers merge.
    const independentFindingsByUrl = new Map<string, string[]>()
    for (const e of out) {
      if (e.bucket === 'internal') continue
      if (!e.pageUrl || !e.verdict) continue
      const norm =
        normalizeCanonicalForGscMatch(e.pageUrl) ||
        normalizeFixStrategyUrl(e.pageUrl) ||
        e.pageUrl
      const label = `topic-${e.topicId}: ${e.verdict}`
      const prev = independentFindingsByUrl.get(norm) || []
      if (!prev.includes(label)) prev.push(label)
      independentFindingsByUrl.set(norm, prev)
    }

    const diagnosisByUrl = new Map<
      string,
      ReturnType<typeof buildIndexDiagnosis>
    >()
    for (const row of gsc.inspections) {
      if (
        !isDiscoveredNotIndexed(row.coverageState) &&
        !isCrawledNotIndexed(row.coverageState)
      ) {
        continue
      }
      const norm = row.urlNormalized || normalizeCanonicalForGscMatch(row.url)
      const page = pageByNorm.get(norm) || null
      diagnosisByUrl.set(
        norm,
        buildIndexDiagnosis({
          pageUrl: row.url,
          coverageState: row.coverageState,
          page: page
            ? {
                pageUrl: page.url,
                rawHtml: page.html || '',
                headers: page.headers ?? null,
                httpStatus: page.status,
              }
            : null,
          sitePagesRaw,
          independentFindings: independentFindingsByUrl.get(norm) || [],
          disallowedByRobots: false,
        }),
      )
    }

    takeBuckets(
      '56',
      'gsc/discovered-not-indexed',
      detectDiscoveredNotIndexed({
        gsc,
        orphanNormalized,
        diagnosisByUrl,
      }),
      out,
    )
    takeBuckets(
      '57',
      'gsc/crawled-not-indexed',
      detectCrawledNotIndexed({
        gsc,
        independentFindingsByUrl,
        diagnosisByUrl,
      }),
      out,
    )
    takeBuckets(
      '58',
      'gsc/indexed-vs-crawl-mismatch',
      detectIndexedVsCrawlMismatch({
        gsc,
        crawledNormalized,
        orphanNormalized,
      }),
      out,
    )
    takeBuckets(
      '59',
      'gsc/impressions-no-internal-links',
      detectImpressionsNoInternalLinks({
        gsc,
        orphanNormalized,
        onlyNoncrawlableNormalized,
      }),
      out,
    )
  }

  return out
}

/**
 * @deprecated Prefer runWholeSiteDetectorsOnCrawl — kept for call-site clarity
 * in tests that only assert topic 43.
 */
export async function runTopic43OnCrawl(
  origin: string,
  pages: WholeSitePageInput[],
): Promise<DetectorEmit[]> {
  const all = await runWholeSiteDetectorsOnCrawl(origin, pages)
  return all.filter((e) => e.topicId === '43')
}

export type RolledPersistCandidate = {
  topicId: string
  kind: string
  verdict: string
  severity: string | null
  detail: string
  pageUrl: string | null
  declarationSite: string | null
  rollupKey: string
  affectedUrlCount: number
  rolledUp: boolean
  bucket: 'actionable' | 'informational' | 'internal'
  autoFixable: boolean
  reportOnly: boolean
  surfaceClass: string
  proposedDiff: Record<string, unknown> | null
  evidenceValues: Record<string, unknown> | null
  sourceRows: unknown[]
}

/**
 * Non-blocking findings with the same cause on many pages (same code,
 * verdict and detail — i.e. the same template or markup) become ONE finding
 * that "affects N pages", instead of N findings. Blocking findings keep
 * their own identity (their fix flow and evidence are per declaration site).
 */
export function causeSignature(e: Pick<DetectorEmit, 'topicId' | 'kind' | 'verdict' | 'detail'>): string {
  const detail = String(e.detail ?? '')
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/\s+/g, ' ')
    .trim()
  const key = `${e.topicId}|${e.kind}|${e.verdict}|${detail}`
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `template:${e.topicId}:${h.toString(16)}`
}

function groupByCause(e: DetectorEmit): DetectorEmit {
  // Broken internal links (report-only, no per-page fix): the cause is the
  // target page, so every page linking to it is one finding.
  if (e.topicId === '1' && e.verdict === 'human-review' && !e.declarationSite) {
    const href = (e.evidenceValues as { href?: unknown } | null)?.href
    if (typeof href === 'string' && href) {
      let target = href
      try {
        target = new URL(href, e.pageUrl || undefined).href
      } catch {
        /* keep raw href */
      }
      return { ...e, declarationSite: `link-target:${target}` }
    }
  }
  if (e.bucket !== 'informational') return e
  const kind = classifyDeclarationSite(e.declarationSite)
  if (e.declarationSite && kind !== 'page' && kind !== 'unknown') return e
  return { ...e, declarationSite: causeSignature(e) }
}

export function rollupAndClassify(
  emits: DetectorEmit[],
  opts?: { runId?: string | null },
): {
  findings: RolledPersistCandidate[]
  internalEvidence: DetectorEmit[]
  coverageNotes: CoverageNote[]
} {
  // One warning per (run, kind, verdict) that no bucket rule recognises.
  logUnrecognisedVerdicts(emits, opts?.runId)
  const internalEvidence = emits.filter((e) => e.bucket === 'internal')
  const surface = emits.filter((e) => e.bucket !== 'internal').map(groupByCause)

  const rollupInputs: RollupFindingInput[] = surface.map((e) => ({
    topicId: e.topicId,
    verdict: e.verdict,
    pageUrl: e.pageUrl || 'unknown',
    declarationSite: e.declarationSite,
    severity: e.severity,
    detail: e.detail,
    payload: {
      kind: e.kind,
      autoFixable: e.autoFixable,
      proposedDiff: e.proposedDiff,
      evidenceValues: e.evidenceValues,
      bucket: e.bucket,
    },
  }))

  const rolled = rollupFindingsByDeclarationSite(rollupInputs)
  const findings: RolledPersistCandidate[] = rolled.map((r) => {
    const payload = (r.payload ?? {}) as Record<string, unknown>
    const bucket =
      (payload.bucket as RolledPersistCandidate['bucket']) ??
      classifyFindingBucket({ verdict: r.verdict, kind: payload.kind as string | undefined, topicId: r.topicId })
    // Only indexing blockers are offered as fixes (Ready to fix / Needs you).
    const autoFixable =
      bucket === 'actionable' &&
      (payload.autoFixable === true || /^auto[-_]/.test(r.verdict))
    let surfaceClass = classifySurfaceClass(r.verdict, {
      bucket,
      autoFixable,
      reportOnly:
        bucket === 'informational' ||
        (r.verdict === 'human-review' && !autoFixable),
    })
    const reportOnly =
      bucket === 'informational' ||
      surfaceClass === 'informational' ||
      surfaceClass === 'report-only'
    // Auto-fixable only after resolveSourceFile stores path + blob SHA.
    // Rollup always demotes; resolve_sources promotes registered+resolved rows.
    let effectiveAutoFixable = autoFixable
    if (surfaceClass === 'auto-fixable') {
      if (!isTransformRegistered(r.topicId, r.verdict)) {
        surfaceClass = 'finding'
        effectiveAutoFixable = false
      } else {
        // Registered but not yet resolved — hold as finding until path+SHA exist.
        surfaceClass = 'finding'
        effectiveAutoFixable = false
      }
    }
    const declarationSite = r.declarationSite
    const memberUrls = sortMemberUrls(r.memberUrls)
    const isGroup = r.rolledUp || memberUrls.length > 1
    const pageUrl = isGroup
      ? selectRepresentativePageUrl(memberUrls) ?? r.pageUrl
      : r.pageUrl
    // Identity must not depend on representative pageUrl. Collapsible
    // declaration sites already key on topic|verdict|site; multi-member
    // groups without a collapsible site key on sorted members.
    const declKind =
      r.declarationKind ?? classifyDeclarationSite(declarationSite)
    const rollupKey =
      declarationSite && isCollapsibleDeclarationSite(declKind)
        ? [r.topicId, r.verdict, declarationSite].join('|')
        : isGroup
          ? [r.topicId, r.verdict, `members:${memberUrls.join(',')}`].join('|')
          : [r.topicId, r.verdict, declarationSite ?? pageUrl ?? ''].join('|')
    const dossier = dossierSlugForTopic(r.topicId)
    const evidenceValues: Record<string, unknown> | null = (() => {
      const base =
        (payload.evidenceValues as Record<string, unknown> | null) ?? null
      const extra: Record<string, unknown> = {}
      if (memberUrls.length > 1) extra.memberUrls = memberUrls
      // Topic 49: image count when several imgs on one page share a verdict.
      if (r.topicId === '49' && r.memberFindingCount > 1) {
        extra.imageCount = r.memberFindingCount
      }
      if (Object.keys(extra).length === 0) return base
      return { ...(base ?? {}), ...extra }
    })()
    return {
      topicId: r.topicId,
      kind: String(payload.kind ?? `topic/${r.topicId}`),
      verdict: r.verdict,
      severity: r.severity ?? null,
      detail: r.detail ?? '',
      pageUrl,
      declarationSite,
      rollupKey,
      affectedUrlCount: r.affectedUrlCount,
      rolledUp: r.rolledUp,
      bucket,
      autoFixable: effectiveAutoFixable,
      reportOnly,
      surfaceClass,
      proposedDiff:
        (payload.proposedDiff as Record<string, unknown> | null) ?? null,
      evidenceValues,
      sourceRows: sourcesForDossier(dossier),
    }
  })

  linkCrossTopicRootCauses(findings)

  return { findings, internalEvidence, coverageNotes: toolLimitationNotes(internalEvidence) }
}
