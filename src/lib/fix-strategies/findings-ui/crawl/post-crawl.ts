/**
 * Resumable post-crawl phase machine.
 *
 * After the URL frontier drains:
 * 1. Persist inspectSiteSitemaps + buildInternalLinkGraph once per run
 * 2. Cursor phases: 22, 24, 25, 28, 26 (by loc), 15, 19, 21, 55–59, 71, 72
 * 3. Full-snapshot tick (never partial graph): 43, 45, 8, 33, 27, 46–48
 * 4. Rollup + upsert — only then may the run become complete/partial
 *
 * A run stays `running` while post_crawl_phase is not `done`.
 */

import {
  buildInternalLinkGraph,
  inspectSiteSitemaps,
  hasNoindexDirective,
  extractHtmlCanonical,
  extractCanonicalDeclarations,
  inspectDocumentHead,
  normalizeFixStrategyUrl,
  isSitemapXmlDocument,
  type SitemapInspection,
  type InternalLinkGraph,
} from '@/lib/fix-strategies/shared'
import { detectTrailingSlashDuplicates, detectIndexHtmlDuplicates } from '@/lib/fix-strategies/topic-8'
import { createCrawlEvidenceSource } from './crawl-evidence-source'
import { compactInternalEmits } from './emit-compaction'
import { classifyFindingBucket } from '../buckets'
import { runJsContentPhase, type JsContentDeps } from './js-content-phase'
import { detectorStatsTable, type DetectorStats } from './detector-stats'
import type { RobotsRules } from './crawler-identity'
import { resolveDuplicateUrlArtefactPath } from '@/lib/fix-strategies/duplicate-url'
import { detectCanonicalPointsToNoindexed } from '@/lib/fix-strategies/topic-15'
import { detectNoindexShouldIndex } from '@/lib/fix-strategies/topic-19'
import { detectBlockedRenderResources } from '@/lib/fix-strategies/topic-21'
import { detectRobotsTxtIssues } from '@/lib/fix-strategies/topic-22'
import { detectSitemapMissingOrUnreachable } from '@/lib/fix-strategies/topic-24'
import { detectSitemapXmlInvalid } from '@/lib/fix-strategies/topic-25'
import { detectSitemapNotIndexableLocs } from '@/lib/fix-strategies/topic-26'
import { detectIndexableUrlsAbsent } from '@/lib/fix-strategies/topic-27'
import { detectSitemapNotReferencedInRobots } from '@/lib/fix-strategies/topic-28'
import { detectDuplicateTitlesDescriptions } from '@/lib/fix-strategies/topic-33'
import { detectOrphanPages } from '@/lib/fix-strategies/topic-43'
import { detectCrawlDepth } from '@/lib/fix-strategies/topic-45'
import { detectMissingReturnLinks } from '@/lib/fix-strategies/topic-46'
import { detectInvalidLanguageRegionCodes } from '@/lib/fix-strategies/topic-47'
import { detectAlternateTargetNotIndexable } from '@/lib/fix-strategies/topic-48'
import { detectGoogleChosenCanonicalMismatch } from '@/lib/fix-strategies/topic-55'
import { detectDiscoveredNotIndexed } from '@/lib/fix-strategies/topic-56'
import { detectCrawledNotIndexed } from '@/lib/fix-strategies/topic-57'
import { detectZeroRawCrawlableAnchors } from '@/lib/fix-strategies/topic-73'
import { buildIndexDiagnosis } from '@/lib/fix-strategies/shared/index-diagnosis'
import { FIX_STRATEGY_PRODUCT_DECISIONS } from '@/lib/fix-strategies/product-decisions'
import { detectIndexedVsCrawlMismatch } from '@/lib/fix-strategies/topic-58'
import { detectImpressionsNoInternalLinks } from '@/lib/fix-strategies/topic-59'
import { detectPaginationSeriesIssues } from '@/lib/fix-strategies/topic-71'
import { findPrivacyPage } from '@/lib/compliance/policy-diff'
import { detectPrivacyConsentIssues } from '@/lib/fix-strategies/topic-72'
import { loadPrivacySiteSettings } from '@/lib/compliance/load-privacy-settings'
import {
  isCrawledNotIndexed,
  isDiscoveredNotIndexed,
  loadGscDetectContext,
} from '@/lib/fix-strategies/shared/gsc-detect-context'
import { normalizeCanonicalForGscMatch } from '@/lib/fix-strategies/shared/canonical-normalize'
import {
  isPaginatedUrl,
  paginationPatternUrlsFromCrawl,
} from '@/lib/fix-strategies/shared/pagination'
import { POST_CRAWL_TOPIC_IDS } from '@/lib/fix-strategies/detector-scope'
import {
  CRAWL_POST_CRAWL_DEADLINE_MS,
  CRAWL_LINK_STATUS_MAX_PROBES_PER_RUN,
  CRAWL_TOPIC26_LOC_CHUNK,
  POST_CRAWL_PHASE_IDS,
  type CoverageNote,
  type CrawlJobSummary,
  type CrawlRunRecord,
  type CrawlUrlJob,
  type PostCrawlCursor,
  type PostCrawlPhase,
  type PostCrawlPhaseId,
} from './constants'
import {
  deserializeLinkGraph,
  deserializeSitemapInspection,
  serializeLinkGraph,
  serializeSitemapInspection,
} from './post-crawl-serialize'
import {
  hopDepsFromFetch,
  makeGapFetchDeps,
  rollupAndClassify,
  runLinkStatusDetectorsTopic1,
  runLinkStatusDetectorsTopic42,
  takeBuckets,
  type DetectorEmit,
  type WholeSitePageInput,
  type WholeSiteDetectorOptions,
} from './run-detectors'
import type { FindingsStore } from './store'

export function nextPostCrawlPhase(
  current: PostCrawlPhase | null,
): PostCrawlPhase {
  if (current == null || current === 'done') return 'done'
  const idx = POST_CRAWL_PHASE_IDS.indexOf(current as PostCrawlPhaseId)
  if (idx < 0) return 'done'
  if (idx >= POST_CRAWL_PHASE_IDS.length - 1) return 'done'
  return POST_CRAWL_PHASE_IDS[idx + 1]!
}

/**
 * Post-crawl phases that read page HTML. Only these load bodies; the
 * robots/sitemap phases (22, 24, 25, 28, 26) never do. Before 24 Dec every
 * tick loaded all 54 MB of a 167-page shop's HTML first, whatever the phase.
 */
export const POST_CRAWL_PHASES_NEEDING_PAGES: ReadonlySet<string> = new Set([
  'persist_graph',
  'link_status',
  // Sitemap URLs the crawl already fetched are judged from that fetch.
  'topic_26',
  'topic_15',
  'topic_19',
  'topic_21',
  'topic_55_59',
  'topic_71',
  'topic_72',
  'js_content',
  'full_snapshot',
])

/** Phases that read the stored sitemap inspection / link graph. */
export function postCrawlPhaseNeedsLargeJson(phase: PostCrawlPhase | null): boolean {
  return phase != null && phase !== 'done' && phase !== 'rollup' && phase !== 'resolve_sources'
}

/** Write post-crawl progress at most this often within one long phase. */
export const POST_CRAWL_CHECKPOINT_MAX_MS = 20_000
/**
 * Phases that finish within this of the last checkpoint share the next one
 * (28 Dec: the fixture ran ~17 short phases in one tick = 17 checkpoints,
 * 11 s of writes). Work at risk if a tick is killed stays under ~5 s.
 */
export const POST_CRAWL_CHECKPOINT_MIN_MS = 5_000

export function postCrawlPhaseNeedsPages(phase: PostCrawlPhase | null): boolean {
  return phase != null && POST_CRAWL_PHASES_NEEDING_PAGES.has(phase)
}

export function isPostCrawlComplete(phase: PostCrawlPhase | null): boolean {
  return phase === 'done'
}

/** Build whole-site page inputs from terminal crawl jobs. */
export function wholeSitePagesFromJobs(
  jobs: CrawlUrlJob[],
): WholeSitePageInput[] {
  const sitemapUrls = new Set(jobs.map((j) => j.url.replace(/\/$/, '')))
  return jobs
    .filter(
      (j) =>
        (j.status === 'crawled' || j.status === 'client_only') &&
        (j.html != null || j.digest != null || j.clientOnly),
    )
    .map((j) => ({
      url: j.finalUrl || j.url,
      html: j.digest?.html ?? j.html ?? '',
      ...(j.digest ? { digest: { words: j.digest.words, privacy: j.digest.privacy } } : {}),
      status: j.httpStatus,
      clientOnly: j.clientOnly,
      inSitemap: sitemapUrls.has((j.finalUrl || j.url).replace(/\/$/, '')),
    }))
}

/** Full HTML by page URL, for the two checks that need more than the digest. */
export type LoadBodies = (urls: string[]) => Promise<Map<string, string>>

async function withBodies(pages: WholeSitePageInput[], loadBodies: LoadBodies | undefined): Promise<WholeSitePageInput[]> {
  const digests = pages.filter((p) => p.digest)
  if (digests.length === 0) return pages
  const bodies = await loadBodies?.(digests.map((p) => p.url))
  return pages.map((p) => {
    if (!p.digest) return p
    const html = bodies?.get(p.url)
    if (!html) throw new Error(`the saved HTML of ${p.url} could not be read`)
    return { ...p, html, digest: undefined }
  })
}

function usableHtmlPages(pages: WholeSitePageInput[]): WholeSitePageInput[] {
  return pages.filter(
    (p) =>
      !p.clientOnly &&
      p.html &&
      !isSitemapXmlDocument(p.html) &&
      p.status != null &&
      p.status >= 200 &&
      p.status < 400,
  )
}

function flattenTopic26Locs(
  inspection: SitemapInspection,
  origin: string,
): Array<{ loc: string; artefactPath: string }> {
  const out: Array<{ loc: string; artefactPath: string }> = []
  for (const doc of inspection.documents) {
    if (!doc.body || !doc.parsed || doc.parsed.kind !== 'urlset') continue
    for (const loc of doc.parsed.locs) {
      out.push({
        loc: normalizeFixStrategyUrl(loc, origin) ?? loc,
        artefactPath: doc.url,
      })
    }
  }
  return out
}

type PhaseCtx = {
  origin: string
  pages: WholeSitePageInput[]
  usableHtml: WholeSitePageInput[]
  siteId?: string | null
  inspection: SitemapInspection | null
  graph: InternalLinkGraph | null
  fetchDeps: ReturnType<typeof makeGapFetchDeps>
  deadlineAt: number
  cursor: PostCrawlCursor
  /** Lazy: only the GSC phase needs the run's prior emits (was read every tick). */
  loadPriorEmits: () => Promise<DetectorEmit[]>
  jobs: CrawlJobSummary[]
  robotsRules: RobotsRules
  loadBodies?: LoadBodies
  jsContent?: JsContentDeps
}

export type PostCrawlAdvanceResult = {
  phase: PostCrawlPhase
  cursor: PostCrawlCursor | null
  sitemapInspection: unknown | null
  linkGraph: unknown | null
  /** True when every phase including rollup finished this tick or earlier. */
  complete: boolean
  /** Yield before running full_snapshot when other work already ran this tick. */
  notes: CoverageNote[]
  /** Emits produced this tick (topic phases) — caller persists via replace/append. */
  topicEmits: Array<{ topicId: string; emits: DetectorEmit[]; mode: 'replace' | 'append' }>
  /** When true, caller should rollup+upsert all emits and may terminalise. */
  didRollup: boolean
  rolledFindings?: ReturnType<typeof rollupAndClassify>
}

/**
 * Advance one or more post-crawl phases within the soft deadline.
 * Caller persists phase/cursor/artifacts and topic emits.
 */
export async function advancePostCrawlPhases(
  input: {
    origin: string
    pages: WholeSitePageInput[]
    siteId?: string | null
    phase: PostCrawlPhase | null
    cursor: PostCrawlCursor | null
    sitemapInspection: unknown | null
    linkGraph: unknown | null
    /** Soft deadline epoch ms. */
    deadlineAt?: number
    /**
     * When true, this tick already did URL work — start cursor topics only if
     * time remains; never start full_snapshot mid-tick after other work.
     */
    sharedTickWithUrlWork?: boolean
    /** Prior run emits (for topic 57 independent-findings linkage). */
    priorEmits?: DetectorEmit[] | (() => Promise<DetectorEmit[]>)
    /** Every job of the run (no bodies) — link_status evidence source. */
    jobs?: CrawlJobSummary[]
    /** Never probe robots-disallowed link targets. */
    robotsRules?: RobotsRules
    /**
     * False when this tick did not load page HTML: the loop stops before any
     * phase that needs it (never runs a page check on an empty page list)
     * unless `loadPages` is given.
     */
    pagesLoaded?: boolean
    /**
     * Loads page HTML + job summaries the first time a phase needs them —
     * at most once per tick (cached for every later phase of the tick).
     */
    loadPages?: () => Promise<{ pages: WholeSitePageInput[]; jobs: CrawlJobSummary[] }>
    loadBodies?: LoadBodies
    jsContent?: JsContentDeps
    /**
     * Called after every phase / batch with the state so far, so progress is
     * persisted per batch (a tick killed mid-way keeps its finished phases).
     * Topic emits passed here are drained (not returned again).
     */
    onCheckpoint?: (state: {
      phase: PostCrawlPhase
      cursor: PostCrawlCursor | null
      sitemapInspection: unknown | null
      linkGraph: unknown | null
      topicEmits: PostCrawlAdvanceResult['topicEmits']
      notes: CoverageNote[]
    }) => Promise<void>
  },
): Promise<PostCrawlAdvanceResult> {
  const deadlineAt =
    input.deadlineAt ?? Date.now() + CRAWL_POST_CRAWL_DEADLINE_MS
  let phase: PostCrawlPhase =
    input.phase == null ? 'persist_inspection' : input.phase
  let cursor: PostCrawlCursor = { ...(input.cursor ?? {}) }
  let inspection = deserializeSitemapInspection(input.sitemapInspection)
  let graph = deserializeLinkGraph(input.linkGraph)
  let serializedInspection = input.sitemapInspection
  let serializedGraph = input.linkGraph
  const notes: CoverageNote[] = []
  const topicEmits: PostCrawlAdvanceResult['topicEmits'] = []
  let didWork = Boolean(input.sharedTickWithUrlWork)
  let didRollup = false
  let rolledFindings: ReturnType<typeof rollupAndClassify> | undefined

  if (phase === 'done') {
    return {
      phase: 'done',
      cursor: null,
      sitemapInspection: serializedInspection,
      linkGraph: serializedGraph,
      complete: true,
      notes,
      topicEmits,
      didRollup: false,
    }
  }

  let priorEmitsMemo: Promise<DetectorEmit[]> | null = null
  const loadPriorEmits = () => {
    const p = input.priorEmits
    priorEmitsMemo ??= typeof p === 'function' ? p() : Promise.resolve(p ?? [])
    return priorEmitsMemo
  }
  let pages = input.pages
  let jobs = input.jobs ?? []
  let usableHtml = usableHtmlPages(pages)
  let pagesReady = input.pagesLoaded !== false
  const fetchDeps = makeGapFetchDeps({ robotsRules: input.robotsRules })

  const ctxBase = (): PhaseCtx => ({
    origin: input.origin,
    pages,
    usableHtml,
    siteId: input.siteId,
    inspection,
    graph,
    fetchDeps,
    deadlineAt,
    cursor,
    loadPriorEmits,
    jobs,
    robotsRules: input.robotsRules ?? { disallows: [], allows: [] },
    loadBodies: input.loadBodies,
    jsContent: input.jsContent,
  })

  // Checkpoints: once per phase, or every POST_CRAWL_CHECKPOINT_MAX_MS within
  // a long phase (24 Dec: one write per batch cost 2.5–3.1 s a tick).
  let lastCheckpointPhase: PostCrawlPhase = phase
  let lastCheckpointAt = Date.now()
  let firstIteration = true
  while (phase !== 'done' && Date.now() < deadlineAt) {
    const sinceCheckpoint = Date.now() - lastCheckpointAt
    const checkpointDue =
      (phase !== lastCheckpointPhase && sinceCheckpoint >= POST_CRAWL_CHECKPOINT_MIN_MS) ||
      sinceCheckpoint >= POST_CRAWL_CHECKPOINT_MAX_MS
    if (!firstIteration && input.onCheckpoint && checkpointDue) {
      lastCheckpointPhase = phase
      lastCheckpointAt = Date.now()
      await input.onCheckpoint({
        phase,
        cursor: Object.keys(cursor).length ? cursor : null,
        sitemapInspection: serializedInspection,
        linkGraph: serializedGraph,
        topicEmits: topicEmits.splice(0, topicEmits.length),
        notes: [...notes],
      })
    }
    firstIteration = false
    if (!pagesReady && postCrawlPhaseNeedsPages(phase)) {
      if (!input.loadPages) break // next tick loads the pages this phase needs
      const loaded = await input.loadPages()
      pages = loaded.pages
      jobs = loaded.jobs
      usableHtml = usableHtmlPages(pages)
      pagesReady = true
    }
    // Full-snapshot must run on its own tick after graph is persisted —
    // never share a tick with URL work or cursor phases (chunked graphs
    // invented orphans once already).
    if (phase === 'full_snapshot' && didWork) {
      break
    }

    try {
      if (phase === 'persist_inspection') {
        inspection = await inspectSiteSitemaps({
          originUrl: input.origin,
          deps: fetchDeps,
          discoveredSitemapUrls: [
            `${input.origin.replace(/\/$/, '')}/sitemap.xml`,
          ],
        })
        serializedInspection = serializeSitemapInspection(inspection)
        phase = nextPostCrawlPhase(phase)
        cursor = {}
        didWork = true
        continue
      }

      if (phase === 'persist_graph') {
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
        graph = buildInternalLinkGraph({
          originUrl: input.origin,
          pages: graphPages,
        })
        serializedGraph = serializeLinkGraph(graph)
        phase = nextPostCrawlPhase(phase)
        cursor = {}
        didWork = true
        // Yield so cursor topics start cleanly on a fresh budget when
        // inspection+graph already consumed significant wall time.
        if (Date.now() >= deadlineAt - 5_000) break
        continue
      }

      if (phase === 'rollup') {
        // Stay on rollup until the caller finishes list+rollup+upsert.
        // Advancing to resolve_sources here made the UI look stuck on
        // resolve_sources while upsert still ran for minutes (batched now).
        didRollup = true
        cursor = {}
        didWork = true
        break
      }

      if (phase === 'resolve_sources') {
        // Caller runs resolveFindingSourcesForSite after upsert, then marks done.
        didWork = true
        break
      }

      const result = await runDetectorPhase(phase, ctxBase())
      for (const te of result.topicEmits) topicEmits.push(te)
      cursor = result.cursor
      if (result.phaseComplete) {
        phase = nextPostCrawlPhase(phase)
        cursor = {}
      } else if (phase === 'js_content') {
        didWork = true
        break // out of time for a render: the next tick goes on
      }
      didWork = true

      // After finishing the last cursor phase, yield so full_snapshot is alone.
      if (phase === 'full_snapshot') break
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      notes.push({
        code: 'fetch_failure',
        detail: `post-crawl phase ${phase} failed: ${detail}`,
      })
      // Skip failed phase so the run can still reach rollup (honest partial).
      phase = nextPostCrawlPhase(phase)
      cursor = {}
      didWork = true
    }
  }

  return {
    phase,
    cursor: phase === 'done' ? null : Object.keys(cursor).length ? cursor : null,
    sitemapInspection: serializedInspection,
    linkGraph: serializedGraph,
    complete: phase === 'done',
    notes,
    topicEmits,
    didRollup,
    rolledFindings,
  }
}

type DetectorPhaseResult = {
  topicEmits: PostCrawlAdvanceResult['topicEmits']
  cursor: PostCrawlCursor
  phaseComplete: boolean
}

async function runDetectorPhase(
  phase: PostCrawlPhase,
  ctx: PhaseCtx,
): Promise<DetectorPhaseResult> {
  const topicEmits: PostCrawlAdvanceResult['topicEmits'] = []
  const empty = (): DetectorPhaseResult => ({
    topicEmits,
    cursor: ctx.cursor,
    phaseComplete: true,
  })

  if (phase === 'topic_22') {
    const out: DetectorEmit[] = []
    takeBuckets(
      '22',
      'robots/invalid-or-unreachable',
      await detectRobotsTxtIssues({
        originUrl: ctx.origin,
        deps: hopDepsFromFetch(ctx.fetchDeps),
        inspection: ctx.inspection?.robots,
      }),
      out,
      `${ctx.origin}/robots.txt`,
    )
    topicEmits.push({ topicId: '22', emits: out, mode: 'replace' })
    return { topicEmits, cursor: {}, phaseComplete: true }
  }

  if (phase === 'topic_24') {
    const out: DetectorEmit[] = []
    if (ctx.inspection) {
      takeBuckets(
        '24',
        'sitemap/missing-or-unreachable',
        detectSitemapMissingOrUnreachable({ inspection: ctx.inspection }),
        out,
        `${ctx.origin}/sitemap.xml`,
      )
    }
    topicEmits.push({ topicId: '24', emits: out, mode: 'replace' })
    return { topicEmits, cursor: {}, phaseComplete: true }
  }

  if (phase === 'topic_25') {
    const out: DetectorEmit[] = []
    if (ctx.inspection) {
      takeBuckets(
        '25',
        'sitemap/xml-invalid',
        detectSitemapXmlInvalid({ inspection: ctx.inspection }),
        out,
        `${ctx.origin}/sitemap.xml`,
      )
    }
    topicEmits.push({ topicId: '25', emits: out, mode: 'replace' })
    return { topicEmits, cursor: {}, phaseComplete: true }
  }

  if (phase === 'topic_28') {
    const out: DetectorEmit[] = []
    if (ctx.inspection) {
      takeBuckets(
        '28',
        'sitemap/not-referenced-in-robots',
        detectSitemapNotReferencedInRobots({ inspection: ctx.inspection }),
        out,
        `${ctx.origin}/robots.txt`,
      )
    }
    topicEmits.push({ topicId: '28', emits: out, mode: 'replace' })
    return { topicEmits, cursor: {}, phaseComplete: true }
  }

  if (phase === 'topic_26') {
    return runTopic26Chunk(ctx)
  }

  if (phase === 'topic_15') {
    return runTopic15Chunk(ctx)
  }

  if (phase === 'link_status') {
    return runLinkStatusChunk(ctx)
  }

  if (phase === 'topic_19') {
    const out: DetectorEmit[] = []
    if (ctx.usableHtml.length > 0) {
      const sitemapLocs = ctx.inspection?.allLocsNormalized ?? new Set<string>()
      takeBuckets(
        '19',
        'indexability/noindex-should-index',
        detectNoindexShouldIndex(
          ctx.usableHtml.map((p) => {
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
    topicEmits.push({ topicId: '19', emits: out, mode: 'replace' })
    return { topicEmits, cursor: {}, phaseComplete: true }
  }

  if (phase === 'topic_21') {
    const out: DetectorEmit[] = []
    if (ctx.usableHtml.length > 0) {
      takeBuckets(
        '21',
        'robots/blocked-render-resources',
        detectBlockedRenderResources(
          ctx.usableHtml.map((p) => ({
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
          ctx.inspection?.robots ?? null,
        ),
        out,
      )
    }
    topicEmits.push({ topicId: '21', emits: out, mode: 'replace' })
    return { topicEmits, cursor: {}, phaseComplete: true }
  }

  if (phase === 'topic_55_59') {
    const out = await runGscTopics(ctx)
    for (const id of ['55', '56', '57', '58', '59'] as const) {
      topicEmits.push({
        topicId: id,
        emits: out.filter((e) => e.topicId === id),
        mode: 'replace',
      })
    }
    return { topicEmits, cursor: {}, phaseComplete: true }
  }

  if (phase === 'topic_71') {
    const out: DetectorEmit[] = []
    takeBuckets(
      '71',
      'pagination/series-misconfigured',
      detectPaginationSeriesIssues({
        pages: ctx.usableHtml.map((p) => ({
          url: p.url,
          html: p.html,
          status: p.status,
        })),
      }),
      out,
    )
    topicEmits.push({ topicId: '71', emits: out, mode: 'replace' })
    return { topicEmits, cursor: {}, phaseComplete: true }
  }

  if (phase === 'topic_72') {
    const out: DetectorEmit[] = []
    // The policy itself is read in full; the other pages from their digest.
    const policyUrl = findPrivacyPage(ctx.usableHtml)?.pageUrl
    const policy = ctx.usableHtml.filter((p) => p.url === policyUrl)
    const full = new Map((await withBodies(policy, ctx.loadBodies)).map((p) => [p.url, p.html]))
    const privacySettings = await loadPrivacySiteSettings(ctx.siteId ?? null)
    takeBuckets(
      '72',
      'privacy/consent',
      detectPrivacyConsentIssues({
        originUrl: ctx.origin,
        jurisdiction: privacySettings?.jurisdiction ?? null,
        pages: ctx.usableHtml.map((p) => ({
          url: p.url,
          html: full.get(p.url) ?? p.html,
          headers: p.headers ?? null,
          scan: p.digest?.privacy,
        })),
      }),
      out,
    )
    topicEmits.push({ topicId: '72', emits: out, mode: 'replace' })
    return { topicEmits, cursor: {}, phaseComplete: true }
  }

  if (phase === 'js_content') {
    const { done, findings } = await runJsContentPhase({
      jobs: ctx.jobs,
      htmlByUrl: new Map(ctx.usableHtml.map((p) => [p.url, p.html])),
      deadlineAt: ctx.deadlineAt,
      deps: ctx.jsContent,
      yields: ctx.cursor.renderYields,
    })
    if (!done) {
      return { topicEmits, cursor: { renderYields: (ctx.cursor.renderYields ?? 0) + 1 }, phaseComplete: false }
    }
    const emits = findings.map((f): DetectorEmit => ({
      topicId: '75',
      kind: f.kind,
      bucket: classifyFindingBucket({ topicId: '75', kind: f.kind, verdict: f.verdict }),
      verdict: f.verdict,
      severity: f.severity,
      detail: f.detail,
      pageUrl: f.pageUrl,
      declarationSite: f.declarationSite,
      autoFixable: false,
      proposedDiff: null,
      evidenceValues: f.evidence as unknown as Record<string, unknown>,
    }))
    topicEmits.push({ topicId: '75', emits, mode: 'replace' })
    return { topicEmits, cursor: {}, phaseComplete: true }
  }

  if (phase === 'full_snapshot') {
    return runFullSnapshotPhase(ctx)
  }

  return empty()
}

/**
 * A fetch that answers from the crawl's own result for same-host pages it
 * fetched with a 2xx (no request), and goes to the network otherwise.
 */
export function crawlFetchCache(
  pages: WholeSitePageInput[],
  opts?: {
    /**
     * Match the URL exactly (only the #fragment is ignored). Required where
     * `/x` and `/x/` are different questions — the duplicate-URL check.
     */
    exact?: boolean
  },
) {
  const keyOf = opts?.exact ? exactCacheKey : cacheKey
  const byUrl = new Map<string, WholeSitePageInput>()
  for (const p of pages) {
    if (p.clientOnly || p.status == null || p.status < 200 || p.status >= 300 || !p.html) continue
    byUrl.set(keyOf(p.url), p)
  }
  const stats = { reused: 0, fetched: 0 }
  const wrap =
    (real: typeof fetch): typeof fetch =>
    async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase()
      const hit = method === 'GET' || method === 'HEAD' ? byUrl.get(keyOf(url)) : undefined
      if (hit) {
        stats.reused++
        const headers = new Headers(hit.headers ?? undefined)
        if (!headers.has('content-type')) headers.set('content-type', 'text/html; charset=utf-8')
        return new Response(method === 'HEAD' ? null : hit.html, { status: hit.status!, headers })
      }
      stats.fetched++
      return real(input, init)
    }
  return { wrap, stats, size: byUrl.size }
}

function exactCacheKey(u: string): string {
  try {
    const x = new URL(u)
    x.hash = ''
    return x.href
  } catch {
    return u
  }
}

/**
 * Trailing-slash and /index.html handling is one server or framework rule,
 * not a per-page property, so a few pages per path template prove it.
 * Probing every page at crawl politeness (2 strategies × 2–3 requests × 167
 * pages, sequential) ran the whole-site tick past Vercel's 300 s limit.
 */
export const DUPLICATE_URL_PROBE_SAMPLE = 12

/** Up to `max` pages, taken round-robin across first path segments. */
export function sampleDuplicateUrlPages<T extends { url: string }>(
  pages: T[],
  max = DUPLICATE_URL_PROBE_SAMPLE,
): T[] {
  const groups = new Map<string, T[]>()
  for (const p of pages) {
    let seg = ''
    try {
      seg = new URL(p.url).pathname.split('/').filter(Boolean)[0] ?? ''
    } catch {
      /* keep '' */
    }
    const g = groups.get(seg)
    if (g) g.push(p)
    else groups.set(seg, [p])
  }
  const lists = Array.from(groups.values())
  const out: T[] = []
  for (let i = 0; out.length < max; i++) {
    let took = false
    for (const g of lists) {
      if (i < g.length && out.length < max) {
        out.push(g[i]!)
        took = true
      }
    }
    if (!took) break
  }
  return out
}

function cacheKey(u: string): string {
  try {
    const x = new URL(u)
    x.hash = ''
    return x.href.replace(/\/$/, '')
  } catch {
    return u.replace(/\/$/, '')
  }
}

async function runTopic26Chunk(ctx: PhaseCtx): Promise<DetectorPhaseResult> {
  const topicEmits: PostCrawlAdvanceResult['topicEmits'] = []
  const out: DetectorEmit[] = []
  if (!ctx.inspection) {
    topicEmits.push({ topicId: '26', emits: out, mode: 'replace' })
    return { topicEmits, cursor: {}, phaseComplete: true }
  }

  const locs = flattenTopic26Locs(ctx.inspection, ctx.origin)
  let locIndex = ctx.cursor.locIndex ?? 0
  if (locIndex === 0) {
    // First chunk — clear prior topic-26 emits via replace of empty then append.
    topicEmits.push({ topicId: '26', emits: [], mode: 'replace' })
  }

  // Sitemap URLs the crawl already fetched (2xx, same URL) are judged from
  // that fetch: status, headers (content-type, X-Robots-Tag) and stored HTML
  // (meta robots + canonical are kept by compactStoredHtml). Only URLs the
  // crawl never fetched — or that redirected / failed — are requested again.
  const reuse = crawlFetchCache(ctx.pages)
  const deps = { ...ctx.fetchDeps, fetch: reuse.wrap(ctx.fetchDeps.fetch) }
  const start = locIndex
  let processed = 0
  while (locIndex < locs.length && Date.now() < ctx.deadlineAt) {
    // Soft floor: process a small batch even near deadline; stop when budget gone.
    if (processed >= CRAWL_TOPIC26_LOC_CHUNK && Date.now() >= ctx.deadlineAt - 2_000) {
      break
    }
    const batchEnd = Math.min(locIndex + 1, locs.length)
    const item = locs[locIndex]!
    const detected = await detectSitemapNotIndexableLocs(
      [item.loc],
      {
        artefactPath: item.artefactPath,
        isGenerated: true,
        generatorPath: null,
        appDir: 'app',
        siteOrigin: ctx.origin,
      },
      deps,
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
      item.artefactPath,
    )
    locIndex = batchEnd
    processed++
    void start
  }

  topicEmits.push({ topicId: '26', emits: out, mode: 'append' })
  const phaseComplete = locIndex >= locs.length
  console.info('[post-crawl] topic_26 requests', {
    locsChecked: locIndex - start,
    locsTotal: locs.length,
    reusedFromCrawl: reuse.stats.reused,
    fetched: reuse.stats.fetched,
  })
  return {
    topicEmits,
    cursor: phaseComplete ? {} : { locIndex },
    phaseComplete,
  }
}

/**
 * Topics 1 + 42 once per crawl. Topic 1 per page (cursor pageIndex), then
 * topic 42 over all pages (it groups shared-nav targets site-wide). Target
 * status comes from the crawl's own fetches; uncrawled targets are probed
 * once each within CRAWL_LINK_STATUS_MAX_PROBES_PER_RUN (count persisted in
 * the cursor); robots-disallowed targets are never probed.
 */
async function runLinkStatusChunk(ctx: PhaseCtx): Promise<DetectorPhaseResult> {
  const topicEmits: PostCrawlAdvanceResult['topicEmits'] = []
  const source = createCrawlEvidenceSource({
    pages: ctx.pages.filter((p) => !p.clientOnly),
    jobs: ctx.jobs,
    robotsRules: ctx.robotsRules,
    deps: ctx.fetchDeps,
    maxProbes: CRAWL_LINK_STATUS_MAX_PROBES_PER_RUN,
    probesUsedBefore: ctx.cursor.linkProbesUsed ?? 0,
  })
  const stats: DetectorStats = new Map()
  let pageIndex = ctx.cursor.pageIndex ?? 0
  if (pageIndex === 0) topicEmits.push({ topicId: '1', emits: [], mode: 'replace' })
  const out1: DetectorEmit[] = []
  while (pageIndex < ctx.usableHtml.length && Date.now() < ctx.deadlineAt) {
    const p = ctx.usableHtml[pageIndex]!
    out1.push(
      ...(await runLinkStatusDetectorsTopic1({
        page: { url: p.url, html: p.html },
        evidenceFor: source.evidenceFor,
        deps: ctx.fetchDeps,
        stats,
      })),
    )
    pageIndex++
  }
  topicEmits.push({ topicId: '1', emits: out1, mode: 'append' })
  let notChecked = (ctx.cursor.linkTargetsNotChecked ?? 0) + source.notChecked()
  let phaseComplete = false
  if (pageIndex >= ctx.usableHtml.length && Date.now() < ctx.deadlineAt) {
    const before = source.notChecked()
    const out42 = await runLinkStatusDetectorsTopic42({
      pages: ctx.usableHtml.map((p) => ({ url: p.url, html: p.html })),
      evidenceFor: source.evidenceFor,
      deps: ctx.fetchDeps,
      stats,
    })
    notChecked += source.notChecked() - before
    topicEmits.push({ topicId: '42', emits: out42, mode: 'replace' })
    phaseComplete = true
  }
  console.info('[detector-stats] link_status', {
    pagesDone: pageIndex,
    pages: ctx.usableHtml.length,
    probesUsed: source.probesUsed(),
    targetsNotChecked: notChecked,
    table: detectorStatsTable(stats),
  })
  return {
    topicEmits,
    cursor: phaseComplete
      ? { linkProbesUsed: source.probesUsed(), linkTargetsNotChecked: notChecked }
      : { pageIndex, linkProbesUsed: source.probesUsed(), linkTargetsNotChecked: notChecked },
    phaseComplete,
  }
}

async function runTopic15Chunk(ctx: PhaseCtx): Promise<DetectorPhaseResult> {
  const topicEmits: PostCrawlAdvanceResult['topicEmits'] = []
  const out: DetectorEmit[] = []
  const crawlByNorm = new Map<string, WholeSitePageInput>()
  for (const p of ctx.pages) {
    const norm = normalizeFixStrategyUrl(p.url) ?? p.url.replace(/\/$/, '')
    crawlByNorm.set(norm, p)
    crawlByNorm.set(p.url, p)
    crawlByNorm.set(p.url.replace(/\/$/, ''), p)
  }

  let pageIndex = ctx.cursor.pageIndex ?? 0
  if (pageIndex === 0) {
    topicEmits.push({ topicId: '15', emits: [], mode: 'replace' })
  }

  while (pageIndex < ctx.usableHtml.length && Date.now() < ctx.deadlineAt) {
    const p = ctx.usableHtml[pageIndex]!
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
    pageIndex++
  }

  topicEmits.push({ topicId: '15', emits: out, mode: 'append' })
  const phaseComplete = pageIndex >= ctx.usableHtml.length
  return {
    topicEmits,
    cursor: phaseComplete ? {} : { pageIndex },
    phaseComplete,
  }
}

async function runGscTopics(ctx: PhaseCtx): Promise<DetectorEmit[]> {
  const out: DetectorEmit[] = []
  if (!ctx.graph) return out
  const gsc = await loadGscDetectContext(ctx.siteId ?? null)
  if (!gsc) return out

  const orphanNormalized = new Set<string>()
  for (const n of ctx.graph.nodes) {
    if (n.urlNormalized === ctx.graph.homepageNormalized) continue
    const inbound = ctx.graph.edges.filter(
      (e) => e.crawlable && e.toNormalized === n.urlNormalized,
    )
    if (inbound.length === 0) orphanNormalized.add(n.urlNormalized)
  }

  const crawledNormalized = new Set<string>()
  const declaredCanonicalByUrl = new Map<string, string | null>()
  for (const p of ctx.pages) {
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
  for (const e of ctx.graph.edges) {
    if (!e.crawlable && e.toNormalized) {
      const hasCrawlable = ctx.graph.edges.some(
        (x) => x.crawlable && x.toNormalized === e.toNormalized,
      )
      if (!hasCrawlable) onlyNoncrawlableNormalized.add(e.toNormalized)
    }
  }

  takeBuckets(
    '55',
    'gsc/google-chosen-canonical-mismatch',
    detectGoogleChosenCanonicalMismatch({ gsc, declaredCanonicalByUrl }),
    out,
  )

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
        origin: ctx.origin,
        highImpressionNormalized,
        pages: ctx.usableHtml.map((p) => ({
          pageUrl: p.url,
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

  const independentFindingsByUrl = new Map<string, string[]>()
  for (const e of [...(await ctx.loadPriorEmits()), ...out]) {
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

  const sitePagesRaw = ctx.usableHtml.map((p) => ({
    pageUrl: p.url,
    rawHtml: p.html || '',
  }))
  const pageByNorm = new Map(
    ctx.usableHtml.map((p) => {
      const n =
        normalizeCanonicalForGscMatch(p.url) ||
        normalizeFixStrategyUrl(p.url) ||
        p.url
      return [n, p] as const
    }),
  )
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
              words: page.digest?.words,
            }
          : null,
        sitePagesRaw,
        independentFindings: independentFindingsByUrl.get(norm) || [],
      }),
    )
  }

  takeBuckets(
    '56',
    'gsc/discovered-not-indexed',
    detectDiscoveredNotIndexed({ gsc, orphanNormalized, diagnosisByUrl }),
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

  // Google's view — PROBLEM not-indexed rows also land in the findings list
  try {
    const {
      buildGooglesView,
      collectLiveEvidenceForInspections,
      googlesViewProblemFindings,
      isExplainedNotIndexedReason,
    } = await import('@/lib/gsc/googles-view')
    const inspections = gsc.inspections
      .filter((r) => isExplainedNotIndexedReason(r.coverageState))
      .map((r) => ({
        url: r.url,
        coverageState: r.coverageState,
        googleCanonical: r.googleCanonical,
        userCanonical: r.userCanonical,
      }))
    if (inspections.length > 0) {
      const liveByUrl = await collectLiveEvidenceForInspections(inspections, {
        fetch,
      })
      const sitemapUrls = new Set<string>()
      for (const loc of ctx.inspection?.allLocsNormalized ?? []) {
        sitemapUrls.add(loc)
      }
      const linkedInternallyUrls = new Set<string>()
      for (const e of ctx.graph.edges) {
        if (e.crawlable) linkedInternallyUrls.add(e.toNormalized)
      }
      const table = buildGooglesView({
        siteId: gsc.siteId,
        inspections,
        liveByUrl,
        sitemapUrls,
        linkedInternallyUrls,
      })
      takeBuckets(
        'gsc-view',
        'gsc/googles-view-problem',
        { findings: googlesViewProblemFindings(table) },
        out,
      )
    }
  } catch (err) {
    console.warn(
      '[post-crawl] googles-view findings skipped',
      err instanceof Error ? err.message : err,
    )
  }

  return out
}

/** Normalized URLs this run attempted (jobs + loaded pages). */
function attemptedUrlSet(ctx: PhaseCtx): ReadonlySet<string> | undefined {
  const out = new Set<string>()
  const add = (u: string | null | undefined) => {
    const n = u ? normalizeFixStrategyUrl(u) : null
    if (n) out.add(n)
  }
  for (const j of ctx.jobs) {
    add(j.url)
    add(j.finalUrl)
  }
  for (const p of ctx.pages) add(p.url)
  return out.size > 0 ? out : undefined
}

async function runFullSnapshotPhase(
  ctx: PhaseCtx,
): Promise<DetectorPhaseResult> {
  const topicEmits: PostCrawlAdvanceResult['topicEmits'] = []
  const graph = ctx.graph
  const inspection = ctx.inspection
  if (!graph) {
    // Graph must be persisted before this phase — treat as empty snapshot.
    for (const id of ['43', '45', '8', '33', '27', '46', '47', '48']) {
      topicEmits.push({ topicId: id, emits: [], mode: 'replace' })
    }
    return { topicEmits, cursor: {}, phaseComplete: true }
  }

  const inboundLinked = new Set(
    graph.edges.filter((e) => e.crawlable).map((e) => e.toNormalized),
  )
  if (graph.homepageNormalized) inboundLinked.add(graph.homepageNormalized)

  const discoveredNormalized = new Set<string>()
  const addDiscovered = (u: string | null | undefined) => {
    if (!u) return
    const n = normalizeFixStrategyUrl(u)
    if (n) discoveredNormalized.add(n)
  }
  for (const p of ctx.pages) addDiscovered(p.url)
  if (inspection) {
    for (const loc of inspection.allLocsNormalized) discoveredNormalized.add(loc)
  }
  for (const e of graph.edges) {
    addDiscovered(e.fromNormalized)
    addDiscovered(e.toNormalized)
  }

  // Topic 8
  {
    const out: DetectorEmit[] = []
    if (ctx.usableHtml.length > 0) {
      // The crawled URL itself is answered from the crawl (exact URL); only
      // the opposite variant goes to the network, for a template sample,
      // and never past the phase deadline.
      // Their other spelling (with or without the slash), when the crawl has it too.
      const spelling = (u: string) => cacheKey(u).replace(/\/index\.html?$/i, '')
      const samples = sampleDuplicateUrlPages(ctx.usableHtml)
      const wanted = new Set(samples.map((p) => spelling(p.url)))
      const pool = await withBodies(ctx.usableHtml.filter((p) => wanted.has(spelling(p.url))), ctx.loadBodies)
      const sampled = samples.map((s) => pool.find((p) => p.url === s.url) ?? s)
      const bodyByUrl = new Map(pool.map((p) => [p.url, p]))
      const reuse = crawlFetchCache(
        ctx.pages.flatMap((p) => bodyByUrl.get(p.url) ?? (p.digest ? [] : p)),
        { exact: true },
      )
      const deadlineAt = ctx.deadlineAt - 5_000
      const realFetch = reuse.wrap(ctx.fetchDeps.fetch)
      let skippedAtDeadline = 0
      const hopDeps = hopDepsFromFetch({
        ...ctx.fetchDeps,
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          if (Date.now() >= deadlineAt) {
            skippedAtDeadline++
            throw new Error('phase_deadline_not_probed')
          }
          return realFetch(input, init)
        }) as typeof fetch,
      })
      const dupPages = sampled.map((p) => ({ url: p.url, body: p.html }))
      const sitemapUrls = inspection
        ? Array.from(inspection.allLocsNormalized)
        : []
      const internalLinkUrls = Array.from(inboundLinked)
      const signals = { sitemapUrls, internalLinkUrls }
      const htmlSamples = ctx.usableHtml.map((p) => p.html).slice(0, 5)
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
      console.info('[post-crawl] topic_8 requests', {
        pages: ctx.usableHtml.length,
        sampled: sampled.length,
        reusedFromCrawl: reuse.stats.reused,
        fetched: reuse.stats.fetched,
        skippedAtDeadline,
      })
    }
    topicEmits.push({ topicId: '8', emits: out, mode: 'replace' })
  }

  // Topic 27
  {
    const out: DetectorEmit[] = []
    if (inspection) {
      takeBuckets(
        '27',
        'sitemap/indexable-urls-absent',
        detectIndexableUrlsAbsent({
          inspection,
          pages: ctx.usableHtml.map((p) => {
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
              parameterised: isPaginatedUrl(p.url),
            }
          }),
        }),
        out,
        `${ctx.origin}/sitemap.xml`,
      )
    }
    topicEmits.push({ topicId: '27', emits: out, mode: 'replace' })
  }

  // Topic 33
  {
    const out: DetectorEmit[] = []
    if (ctx.usableHtml.length >= 2) {
      const topic33Pages = ctx.usableHtml.map((p) => {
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
    topicEmits.push({ topicId: '33', emits: out, mode: 'replace' })
  }

  // Topic 43
  {
    const out: DetectorEmit[] = []
    const hasClientOnlyPages = ctx.pages.some((p) => p.clientOnly)
    takeBuckets(
      '43',
      'internal-links/orphan-pages',
      detectOrphanPages({ graph, hasClientOnlyPages }),
      out,
    )
    topicEmits.push({ topicId: '43', emits: out, mode: 'replace' })
  }

  // Related articles — blog pages with zero outbound internal content links
  {
    const out: DetectorEmit[] = []
    const { detectMissingOutboundInternalLinks } = await import(
      '@/lib/fix-strategies/related-articles/detect'
    )
    takeBuckets(
      'related',
      'internal-links/no-outbound-content-links',
      detectMissingOutboundInternalLinks({
        pages: ctx.usableHtml.map((p) => {
          const html = p.html || ''
          const title =
            html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
              ?.replace(/<[^>]+>/g, '')
              .replace(/\s+/g, ' ')
              .trim() || null
          const h1 =
            html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]
              ?.replace(/<[^>]+>/g, '')
              .replace(/\s+/g, ' ')
              .trim() || null
          return { url: p.url, html, title, h1 }
        }),
      }),
      out,
    )
    topicEmits.push({ topicId: 'related', emits: out, mode: 'replace' })
  }

  // Topic 45
  {
    const out: DetectorEmit[] = []
    takeBuckets(
      '45',
      'internal-links/crawl-depth',
      detectCrawlDepth({
        graph,
        paginationPatternUrls: paginationPatternUrlsFromCrawl(
          ctx.pages.map((p) => p.url),
        ),
        measuredUrls: attemptedUrlSet(ctx),
      }),
      out,
    )
    topicEmits.push({ topicId: '45', emits: out, mode: 'replace' })
  }

  // Topics 46/47/48
  {
    const out46: DetectorEmit[] = []
    const out47: DetectorEmit[] = []
    const out48: DetectorEmit[] = []
    if (ctx.usableHtml.length > 0) {
      const hreflangCollect = {
        originUrl: ctx.origin,
        pages: ctx.usableHtml.map((p) => ({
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
        out46,
      )
      takeBuckets(
        '47',
        'hreflang/invalid-language-region-codes',
        detectInvalidLanguageRegionCodes({ collect: hreflangCollect }),
        out47,
      )
      takeBuckets(
        '48',
        'hreflang/alternate-target-not-indexable',
        detectAlternateTargetNotIndexable({ collect: hreflangCollect }),
        out48,
      )
    }
    topicEmits.push({ topicId: '46', emits: out46, mode: 'replace' })
    topicEmits.push({ topicId: '47', emits: out47, mode: 'replace' })
    topicEmits.push({ topicId: '48', emits: out48, mode: 'replace' })
  }

  return { topicEmits, cursor: {}, phaseComplete: true }
}

/**
 * Single-shot compat for tests / callers that still expect all whole-site
 * emits in one invocation. Prefer advancePostCrawlPhases in the orchestrator.
 */
export async function collectAllPostCrawlEmits(
  origin: string,
  pages: WholeSitePageInput[],
  options?: WholeSiteDetectorOptions & { loadBodies?: LoadBodies },
): Promise<DetectorEmit[]> {
  if (pages.length === 0) return []

  let phase: PostCrawlPhase | null = null
  let cursor: PostCrawlCursor | null = null
  let sitemapInspection: unknown | null = null
  let linkGraph: unknown | null = null
  const byTopic = new Map<string, DetectorEmit[]>()

  // Generous deadline — single-shot callers (tests) are not under Vercel.
  const deadlineAt = Date.now() + 30 * 60_000
  let guard = 0
  while (guard++ < 500) {
    const adv = await advancePostCrawlPhases({
      origin,
      pages,
      siteId: options?.siteId,
      phase,
      cursor,
      sitemapInspection,
      linkGraph,
      deadlineAt,
      loadBodies: options?.loadBodies,
    })
    for (const te of adv.topicEmits) {
      if (te.mode === 'replace') {
        byTopic.set(te.topicId, [...te.emits])
      } else {
        const prev = byTopic.get(te.topicId) ?? []
        byTopic.set(te.topicId, [...prev, ...te.emits])
      }
    }
    phase = adv.phase
    cursor = adv.cursor
    sitemapInspection = adv.sitemapInspection
    linkGraph = adv.linkGraph
    if (
      adv.complete ||
      adv.didRollup ||
      phase === 'done' ||
      phase === 'rollup' ||
      phase === 'resolve_sources'
    ) {
      // Drain rollup/resolve signal without needing a store — detector phases done.
      if (phase === 'rollup' || phase === 'resolve_sources') {
        phase = 'done'
      }
      break
    }
  }

  const out: DetectorEmit[] = []
  for (const id of POST_CRAWL_TOPIC_IDS) {
    const emits = byTopic.get(id)
    if (emits) out.push(...emits)
  }
  // Include any unexpected topic ids
  for (const [id, emits] of byTopic) {
    if (!(POST_CRAWL_TOPIC_IDS as readonly string[]).includes(id)) {
      out.push(...emits)
    }
  }
  return out
}

/**
 * Persist topic emits from a post-crawl advance onto the run.
 */
export async function persistPostCrawlTopicEmits(
  store: FindingsStore,
  runId: string,
  topicEmits: PostCrawlAdvanceResult['topicEmits'],
): Promise<void> {
  for (const te of topicEmits) {
    const emits = compactInternalEmits(te.emits)
    if (te.mode === 'replace') {
      await store.replaceRunEmitsForTopic(runId, te.topicId, emits)
    } else if (emits.length > 0) {
      await store.appendRunEmits(runId, emits)
    }
  }
}

export type ApplyPostCrawlTickInput = {
  store: FindingsStore
  run: CrawlRunRecord
  pages: WholeSitePageInput[]
  sharedTickWithUrlWork?: boolean
  deadlineAt?: number
  /** Every job of the run (no bodies) — link_status evidence source. */
  jobs?: CrawlJobSummary[]
  robotsRules?: RobotsRules
  /** False when page HTML was not loaded this tick (see advancePostCrawlPhases). */
  pagesLoaded?: boolean
  /** Loads page HTML + jobs once, when the first page phase is reached. */
  loadPages?: () => Promise<{ pages: WholeSitePageInput[]; jobs: CrawlJobSummary[] }>
  loadBodies?: LoadBodies
  jsContent?: JsContentDeps
  /**
   * Stored sitemap inspection + link graph (getRunLargeJson). Omitted →
   * taken from `run` (memory store / tests).
   */
  largeJson?: { sitemapInspection: unknown | null; linkGraph: unknown | null }
}

export type ApplyPostCrawlTickResult = PostCrawlAdvanceResult & {
  /** Time spent writing checkpoints (emits + run patch), not checking. */
  persistMs: number
}

/**
 * Run post-crawl advance + persist phase state and topic emits.
 * Does NOT mark the run complete — caller decides status after `complete`.
 * When `didRollup`, caller must rollup+upsert before terminalising.
 */
export async function applyPostCrawlTick(
  input: ApplyPostCrawlTickInput,
): Promise<ApplyPostCrawlTickResult> {
  const { store, run, pages } = input
  const priorEmits = () => store.listRunEmits(run.id)
  const stored = input.largeJson ?? {
    sitemapInspection: run.sitemapInspection ?? null,
    linkGraph: run.linkGraph ?? null,
  }
  let lastInspection = stored.sitemapInspection
  let lastGraph = stored.linkGraph
  let persistMs = 0
  const persist = async (state: {
    phase: PostCrawlPhase
    cursor: PostCrawlCursor | null
    sitemapInspection: unknown | null
    linkGraph: unknown | null
    topicEmits: PostCrawlAdvanceResult['topicEmits']
  }) => {
    const persistStarted = Date.now()
    await persistPostCrawlTopicEmits(store, run.id, state.topicEmits)
    const patch: Partial<CrawlRunRecord> = {
      postCrawlPhase: state.phase,
      postCrawlCursor: state.cursor,
      lastProgressAt: new Date().toISOString(),
    }
    // Large JSON (link graph ~2.6 MB on a 167-page shop) only when it changed.
    if (state.sitemapInspection !== lastInspection) {
      patch.sitemapInspection = state.sitemapInspection
      lastInspection = state.sitemapInspection
    }
    if (state.linkGraph !== lastGraph) {
      patch.linkGraph = state.linkGraph
      lastGraph = state.linkGraph
    }
    const ok = await store.updateActiveRun(run.id, patch)
    persistMs += Date.now() - persistStarted
    if (!ok) throw new Error('run no longer active')
  }
  const adv = await advancePostCrawlPhases({
    origin: run.origin,
    pages,
    siteId: run.siteId,
    phase: run.postCrawlPhase,
    cursor: run.postCrawlCursor,
    sitemapInspection: stored.sitemapInspection,
    linkGraph: stored.linkGraph,
    deadlineAt: input.deadlineAt,
    pagesLoaded: input.pagesLoaded,
    loadPages: input.loadPages,
    loadBodies: input.loadBodies,
    jsContent: input.jsContent,
    sharedTickWithUrlWork: input.sharedTickWithUrlWork,
    priorEmits,
    jobs: input.jobs,
    robotsRules: input.robotsRules,
    onCheckpoint: persist,
  })
  await persist(adv)

  // A phase that threw was skipped by advancePostCrawlPhases — record it as a
  // post-crawl check that did not run (listed in "Complete with errors").
  const failedPhases = adv.notes
    .map((n) => n.detail.match(/^post-crawl phase (\S+) failed: (.*)$/))
    .filter((m): m is RegExpMatchArray => m != null)
  if (failedPhases.length > 0) {
    const fresh = (await store.getRun(run.id)) ?? run
    const errors = [...(fresh.postCrawlErrors ?? [])]
    for (const m of failedPhases) {
      if (!errors.some((e) => e.phase === m[1])) {
        errors.push({ phase: m[1]!, reason: m[2]!.slice(0, 300), at: new Date().toISOString() })
      }
    }
    await store.updateActiveRun(run.id, { postCrawlErrors: errors })
  }

  return { ...adv, persistMs }
}
