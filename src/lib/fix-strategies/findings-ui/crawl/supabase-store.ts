/**
 * Supabase-backed FindingsStore. Used when SERVICE_ROLE is configured.
 * Writes bypass RLS; reads are still scoped by siteId/userId in callers.
 */

import { createServiceRoleClient } from '@/lib/supabase/service-role'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  CRAWL_MAX_JOB_ATTEMPTS,
  CRAWL_UPSERT_CONCURRENCY,
  CRAWL_URL_CHUNK_SIZE,
} from './constants'
import type {
  CoverageNote,
  CrawlRunRecord,
  CrawlUrlJob,
  CrawlUrlJobStatus,
  PersistedEvidenceRow,
  PersistedFindingRow,
} from './constants'
import { AUDIT_TERMINAL_RUNS, RUN_LIST_LIMIT, statusesByKey, type FindingsStore, type RunScope } from './store'
import type { DetectorEmit } from './run-detectors'
import type { UrlObservationRecord } from './observation-timeline'
import { idsToSupersedeAsPresentDuplicates } from './dedupe-present-findings'
import {
  KEYSET_PAGE_SIZE_WITH_BODIES,
  chunked,
  flagPossiblyTruncatedRead,
  selectAllKeyset,
} from '@/lib/supabase/keyset-paging'
import { pgJson, pgText } from './pg-text'
import { decideFindingResolution, linkTargetForResolution } from './resolution'
import type { CrawlJobSummary } from './constants'
import type { PageDigest } from './page-digest'

/** Columns of a url job without its body. */
/**
 * Every crawl-run column except the large JSON (link_graph ~2.6 MB and
 * sitemap_inspection ~250 KB on a 167-page shop). Reading those on every
 * getRun / PATCH … select=* took 3–11 s under load (24 Dec, run b2b55687).
 */
export const RUN_LIGHT_COLUMNS =
  'id, site_id, user_id, origin, status, chunk_size, urls_discovered, urls_crawled, urls_failed, urls_client_only, urls_skipped_off_host, coverage_notes, is_partial, error_detail, started_at, finished_at, created_at, updated_at, urls_found, url_cap, discovery_seeds, detect_only, detect_origin, pages_rendered, pages_render_failed, total_render_time_ms, trigger, post_crawl_phase, post_crawl_cursor, tick_lease_until, last_progress_at, urls_queued, progress_phase, partial_reason, invariant_violation, pages_sanitised, tick_count, cancelled_at, cancelled_by, urls_detector_failed, no_progress_ticks, next_tick_not_before, post_crawl_errors, pending_discovery, post_crawl_phase_ms, page_findings_published_at, detected_platform'

/** Page HTML per request when post-crawl loads bodies (≈8 × 330 KB). */
export const JOB_BODY_BATCH = 8
// 4. Tried 8 (28 Dec, #312): no faster (1.9 / 11.7 / 2.7 s vs 1.4–2.1 s at
// 4) and the bigger read bursts stalled the free-plan DB — an Audit GET
// took 11.7 s in the same second as the 11.7 s body load.
export const JOB_BODY_CONCURRENCY = 4
/** Page digests per request (≈40 × 25 KB). */
export const JOB_DIGEST_BATCH = 40

const JOB_SUMMARY_COLUMNS =
  'id, run_id, url, status, http_status, final_url, stream_complete, client_only, crawler_caused_backoff, error_detail, render_mode, raw_html_hash, rendered_html_hash, processed_at, created_at, raw_body_sha256, body_sanitised, body_sanitised_chars, verdict_source, x_robots_tag, page_summary'

/** Run `fn` over items with at most `limit` in flight. */
async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      await fn(items[i]!)
    }
  })
  await Promise.all(workers)
}

/** `.in()` filter chunk — keeps request URLs well under proxy limits. */
const IN_FILTER_CHUNK = 200

/** Delete finding_evidence rows for crawls older than the last `keep` per site. */
async function pruneEvidenceOlderThanLastNCrawls(
  db: () => SupabaseClient,
  input: {
    siteId: string | null
    userId: string
    detectOrigin: string | null
    keep: number
  },
): Promise<void> {
  try {
    let runsQ = db()
      .from('fix_strategies_crawl_runs')
      .select('id, finished_at, started_at, created_at')
      .order('created_at', { ascending: false })
      .limit(50)
    if (input.siteId) {
      runsQ = runsQ.eq('site_id', input.siteId)
    } else {
      runsQ = runsQ
        .is('site_id', null)
        .eq('user_id', input.userId)
        .eq('detect_origin', input.detectOrigin)
    }
    const { data: runs } = await runsQ
    flagPossiblyTruncatedRead((runs ?? []).length, 1000, 'pruneEvidenceOlderThanLastNCrawls.runs')
    const keepIds = new Set(
      (runs ?? []).slice(0, Math.max(1, input.keep)).map((r) => String(r.id)),
    )
    const stale = (runs ?? [])
      .map((r) => String(r.id))
      .filter((id) => !keepIds.has(id))
    if (stale.length === 0) return
    await db()
      .from('fix_strategies_finding_evidence')
      .delete()
      .in('run_id', stale)
  } catch (err) {
    console.warn(
      '[findings] prune old evidence failed',
      err instanceof Error ? err.message : err,
    )
  }
}

async function supersedePresentFindingDuplicates(
  db: () => SupabaseClient,
  input: {
    siteId: string | null
    userId: string
    detectOrigin: string | null
  },
): Promise<void> {
  const data = await selectAllKeyset<Record<string, unknown>>({
    label: 'supersedePresentFindingDuplicates',
    build: () => {
      let q = db()
        .from('fix_strategies_findings')
        .select('id, topic_id, verdict, page_url, status, first_seen_at, rollup_key')
        .in('status', ['open', 'regressed'])
      if (input.siteId) {
        q = q.eq('site_id', input.siteId)
      } else {
        q = q
          .is('site_id', null)
          .eq('user_id', input.userId)
          .eq('detect_origin', input.detectOrigin)
      }
      return q
    },
  })
  const ids = idsToSupersedeAsPresentDuplicates(
    data.map((row) => ({
      id: String(row.id),
      topicId: String(row.topic_id),
      verdict: String(row.verdict),
      pageUrl: (row.page_url as string | null) ?? null,
      status: String(row.status),
      firstSeenAt: String(row.first_seen_at),
      rollupKey: String(row.rollup_key),
    })),
  )
  if (ids.length === 0) return
  for (const part of chunked(ids, IN_FILTER_CHUNK)) {
    const { error: updErr } = await db()
      .from('fix_strategies_findings')
      .update({ status: 'superseded', updated_at: new Date().toISOString() })
      .in('id', part)
    if (updErr) throw new Error(updErr.message)
  }
}

/** Runs in one scope (light columns); callers add filters, order and limit. */
function scopedRuns(client: ReturnType<typeof createServiceRoleClient>, scope: RunScope) {
  const q = client.from('fix_strategies_crawl_runs').select(RUN_LIGHT_COLUMNS)
  return 'siteId' in scope
    ? q.eq('site_id', scope.siteId)
    : q
        .eq('user_id', scope.userId)
        .eq('detect_only', true)
        .eq('detect_origin', scope.detectOrigin.replace(/\/$/, ''))
}

function mapRun(row: Record<string, unknown>): CrawlRunRecord {
  return {
    id: String(row.id),
    siteId: row.site_id == null ? null : String(row.site_id),
    detectOnly: Boolean(row.detect_only),
    detectOrigin: (row.detect_origin as string | null) ?? null,
    userId: String(row.user_id),
    origin: String(row.origin),
    trigger:
      row.trigger === 'scheduled'
        ? 'scheduled'
        : ('manual' as CrawlRunRecord['trigger']),
    status: row.status as CrawlRunRecord['status'],
    chunkSize: Number(row.chunk_size ?? CRAWL_URL_CHUNK_SIZE),
    urlsFound: Number(row.urls_found ?? row.urls_discovered ?? 0),
    urlsDiscovered: Number(row.urls_discovered ?? 0),
    urlsCrawled: Number(row.urls_crawled ?? 0),
    urlsFailed: Number(row.urls_failed ?? 0),
    urlsClientOnly: Number(row.urls_client_only ?? 0),
    urlsSkippedOffHost: Number(row.urls_skipped_off_host ?? 0),
    urlCap: row.url_cap == null ? null : Number(row.url_cap),
    pagesRendered: Number(row.pages_rendered ?? 0),
    pagesRenderFailed: Number(row.pages_render_failed ?? 0),
    totalRenderTimeMs: Number(row.total_render_time_ms ?? 0),
    discoverySeeds:
      (row.discovery_seeds as CrawlRunRecord['discoverySeeds']) ?? null,
    coverageNotes: (row.coverage_notes as CoverageNote[]) ?? [],
    isPartial: Boolean(row.is_partial),
    errorDetail: (row.error_detail as string | null) ?? null,
    postCrawlPhase:
      (row.post_crawl_phase as CrawlRunRecord['postCrawlPhase']) ?? null,
    postCrawlCursor:
      (row.post_crawl_cursor as CrawlRunRecord['postCrawlCursor']) ?? null,
    // Absent from light reads: undefined (never null), so a spread of a light
    // run into a patch can't erase the stored JSON.
    sitemapInspection: 'sitemap_inspection' in row ? (row.sitemap_inspection ?? null) : undefined,
    linkGraph: 'link_graph' in row ? (row.link_graph ?? null) : undefined,
    postCrawlPhaseMs: Number(row.post_crawl_phase_ms ?? 0),
    pageFindingsPublishedAt: (row.page_findings_published_at as string | null) ?? null,
    detectedPlatform: (row.detected_platform as string | null) ?? null,
    startedAt: (row.started_at as string | null) ?? null,
    finishedAt: (row.finished_at as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    urlsQueued: Number(row.urls_queued ?? 0),
    progressPhase:
      (row.progress_phase as CrawlRunRecord['progressPhase']) ?? null,
    partialReason: (row.partial_reason as string | null) ?? null,
    invariantViolation: (row.invariant_violation as string | null) ?? null,
    pagesSanitised: Number(row.pages_sanitised ?? 0),
    tickCount: Number(row.tick_count ?? 0),
    lastProgressAt: (row.last_progress_at as string | null) ?? null,
    urlsDetectorFailed: Number(row.urls_detector_failed ?? 0),
    cancelledAt: (row.cancelled_at as string | null) ?? null,
    cancelledBy: (row.cancelled_by as string | null) ?? null,
    noProgressTicks: Number(row.no_progress_ticks ?? 0),
    nextTickNotBefore: (row.next_tick_not_before as string | null) ?? null,
    pendingDiscovery: (row.pending_discovery as CrawlRunRecord['pendingDiscovery']) ?? null,
    postCrawlErrors: (row.post_crawl_errors as CrawlRunRecord['postCrawlErrors']) ?? [],
  }
}

function mapJob(row: Record<string, unknown>): CrawlUrlJob {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    url: String(row.url),
    status: row.status as CrawlUrlJobStatus,
    httpStatus: (row.http_status as number | null) ?? null,
    finalUrl: (row.final_url as string | null) ?? null,
    streamComplete: (row.stream_complete as boolean | null) ?? null,
    clientOnly: Boolean(row.client_only),
    crawlerCausedBackoff: Boolean(row.crawler_caused_backoff),
    errorDetail: (row.error_detail as string | null) ?? null,
    html: (row.body_html as string | null) ?? null,
    renderMode:
      (row.render_mode as CrawlUrlJob['renderMode']) ?? null,
    rawHtmlHash: (row.raw_html_hash as string | null) ?? null,
    renderedHtmlHash: (row.rendered_html_hash as string | null) ?? null,
    processedAt: (row.processed_at as string | null) ?? null,
    rawBodySha256: (row.raw_body_sha256 as string | null) ?? null,
    bodySanitised: Boolean(row.body_sanitised),
    bodySanitisedChars: Number(row.body_sanitised_chars ?? 0),
    verdictSource:
      (row.verdict_source as CrawlUrlJob['verdictSource']) ?? null,
    xRobotsTag: (row.x_robots_tag as string | null) ?? null,
    ...(row.page_digest ? { digest: row.page_digest as PageDigest } : {}),
    pageSummary: (row.page_summary as CrawlUrlJob['pageSummary']) ?? null,
    createdAt: row.created_at == null ? undefined : String(row.created_at),
    attemptCount: Number(row.attempt_count ?? 0),
  }
}

function mapJobSummary(row: Record<string, unknown>): CrawlJobSummary {
  const { html: _html, digest: _digest, ...rest } = mapJob({ ...row, body_html: null })
  void _html
  void _digest
  return rest
}

function mapFinding(row: Record<string, unknown>): PersistedFindingRow {
  return {
    id: String(row.id),
    siteId: row.site_id == null ? null : String(row.site_id),
    detectOrigin: (row.detect_origin as string | null) ?? null,
    userId: String(row.user_id),
    topicId: String(row.topic_id),
    kind: String(row.kind),
    bucket: row.bucket as PersistedFindingRow['bucket'],
    verdict: String(row.verdict),
    severity: (row.severity as string | null) ?? null,
    rollupKey: String(row.rollup_key),
    declarationSite: (row.declaration_site as string | null) ?? null,
    affectedUrlCount: Number(row.affected_url_count ?? 1),
    pageUrl: (row.page_url as string | null) ?? null,
    detail: String(row.detail ?? ''),
    autoFixable: Boolean(row.auto_fixable),
    reportOnly: Boolean(row.report_only),
    surfaceClass: String(row.surface_class ?? 'finding'),
    proposedDiff: (row.proposed_diff as Record<string, unknown> | null) ?? null,
    evidenceValues:
      (row.evidence_values as Record<string, unknown> | null) ?? null,
    sourceRows: (row.source_rows as unknown[]) ?? [],
    sourcePath: (row.source_path as string | null) ?? null,
    sourceBlobSha: (row.source_blob_sha as string | null) ?? null,
    sourceResolvedAt: (row.source_resolved_at as string | null) ?? null,
    sourceUnresolvedReason:
      (row.source_unresolved_reason as string | null) ?? null,
    firstSeenRunId: (row.first_seen_run_id as string | null) ?? null,
    lastSeenRunId: (row.last_seen_run_id as string | null) ?? null,
    firstSeenAt: String(row.first_seen_at),
    lastSeenAt: String(row.last_seen_at),
    status: (row.status as PersistedFindingRow['status']) ?? 'open',
    resolvedAt: (row.resolved_at as string | null) ?? null,
    fixedAt: (row.fixed_at as string | null) ?? null,
    verificationAt: (row.verification_at as string | null) ?? null,
    postFixStatus:
      (row.post_fix_status as PersistedFindingRow['postFixStatus']) ?? null,
    regressionObservedAt:
      (row.regression_observed_at as string | null) ?? null,
    acceptedAt: (row.accepted_at as string | null) ?? null,
    acceptedBy: (row.accepted_by as string | null) ?? null,
    acceptedFingerprint: (row.accepted_fingerprint as string | null) ?? null,
    resolvedByRunId: (row.resolved_by_run_id as string | null) ?? null,
    resolutionEvidence:
      (row.resolution_evidence as Record<string, unknown> | null) ?? null,
    lastRecheckRunId: (row.last_recheck_run_id as string | null) ?? null,
    lastRecheckState:
      (row.last_recheck_state as PersistedFindingRow['lastRecheckState']) ?? null,
  }
}

function mapEvidence(row: Record<string, unknown>): PersistedEvidenceRow {
  return {
    id: String(row.id),
    findingId: (row.finding_id as string | null) ?? null,
    runId: String(row.run_id),
    topicId: String(row.topic_id),
    verdict: String(row.verdict),
    detail: String(row.detail ?? ''),
    pageUrl: (row.page_url as string | null) ?? null,
  }
}

function runPatchRow(patch: Partial<CrawlRunRecord>): Record<string, unknown> {
  const row: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (patch.status != null) row.status = patch.status
  if (patch.chunkSize != null) row.chunk_size = patch.chunkSize
  if (patch.urlsFound != null) row.urls_found = patch.urlsFound
  if (patch.urlsDiscovered != null) row.urls_discovered = patch.urlsDiscovered
  if (patch.urlsCrawled != null) row.urls_crawled = patch.urlsCrawled
  if (patch.urlsFailed != null) row.urls_failed = patch.urlsFailed
  if (patch.urlsClientOnly != null) row.urls_client_only = patch.urlsClientOnly
  if (patch.urlsSkippedOffHost != null)
    row.urls_skipped_off_host = patch.urlsSkippedOffHost
  if (patch.urlCap !== undefined) row.url_cap = patch.urlCap
  if (patch.pagesRendered != null) row.pages_rendered = patch.pagesRendered
  if (patch.pagesRenderFailed != null)
    row.pages_render_failed = patch.pagesRenderFailed
  if (patch.totalRenderTimeMs != null)
    row.total_render_time_ms = patch.totalRenderTimeMs
  if (patch.discoverySeeds !== undefined)
    row.discovery_seeds = patch.discoverySeeds
  if (patch.coverageNotes != null) row.coverage_notes = pgJson(patch.coverageNotes)
  if (patch.isPartial != null) row.is_partial = patch.isPartial
  if (patch.errorDetail !== undefined) row.error_detail = pgText(patch.errorDetail)
  if (patch.urlsQueued != null) row.urls_queued = patch.urlsQueued
  if (patch.progressPhase !== undefined) row.progress_phase = patch.progressPhase
  if (patch.partialReason !== undefined) row.partial_reason = pgText(patch.partialReason)
  if (patch.invariantViolation !== undefined)
    row.invariant_violation = pgText(patch.invariantViolation)
  if (patch.pagesSanitised != null) row.pages_sanitised = patch.pagesSanitised
  if (patch.tickCount != null) row.tick_count = patch.tickCount
  if (patch.lastProgressAt !== undefined) row.last_progress_at = patch.lastProgressAt
  if (patch.urlsDetectorFailed != null) row.urls_detector_failed = patch.urlsDetectorFailed
  if (patch.cancelledAt !== undefined) row.cancelled_at = patch.cancelledAt
  if (patch.cancelledBy !== undefined) row.cancelled_by = patch.cancelledBy
  if (patch.noProgressTicks != null) row.no_progress_ticks = patch.noProgressTicks
  if (patch.postCrawlPhaseMs != null) row.post_crawl_phase_ms = Math.round(patch.postCrawlPhaseMs)
  if (patch.pageFindingsPublishedAt !== undefined) row.page_findings_published_at = patch.pageFindingsPublishedAt
  if (patch.detectedPlatform !== undefined) row.detected_platform = patch.detectedPlatform
  if (patch.nextTickNotBefore !== undefined) row.next_tick_not_before = patch.nextTickNotBefore
  if (patch.pendingDiscovery !== undefined) row.pending_discovery = patch.pendingDiscovery
  if (patch.postCrawlErrors !== undefined) row.post_crawl_errors = pgJson(patch.postCrawlErrors)
  if (patch.postCrawlPhase !== undefined)
    row.post_crawl_phase = patch.postCrawlPhase
  if (patch.postCrawlCursor !== undefined)
    row.post_crawl_cursor = patch.postCrawlCursor
  if (patch.sitemapInspection !== undefined)
    row.sitemap_inspection = pgJson(patch.sitemapInspection)
  if (patch.linkGraph !== undefined) row.link_graph = pgJson(patch.linkGraph)
  if (patch.startedAt !== undefined) row.started_at = patch.startedAt
  if (patch.finishedAt !== undefined) row.finished_at = patch.finishedAt

  return row
}

export function createSupabaseFindingsStore(
  client?: SupabaseClient,
): FindingsStore {
  const db = () => client ?? createServiceRoleClient()

  return {
    backend: 'supabase',
    async createRun({ siteId, userId, origin, detectOnly, trigger, pendingDiscovery }) {
      const originNorm = origin.replace(/\/$/, '')
      const { data, error } = await db()
        .from('fix_strategies_crawl_runs')
        .insert({
          site_id: siteId,
          user_id: userId,
          origin: originNorm,
          status: 'queued',
          chunk_size: CRAWL_URL_CHUNK_SIZE,
          detect_only: detectOnly === true,
          detect_origin: detectOnly ? originNorm : null,
          trigger: trigger === 'scheduled' ? 'scheduled' : 'manual',
          ...(pendingDiscovery ? { pending_discovery: pendingDiscovery, progress_phase: 'discovering' } : {}),
        })
        .select('*')
        .single()
      if (error || !data) throw new Error(error?.message ?? 'createRun failed')
      return mapRun(data as Record<string, unknown>)
    },

    async getRun(runId) {
      const { data, error } = await db()
        .from('fix_strategies_crawl_runs')
        .select(RUN_LIGHT_COLUMNS)
        .eq('id', runId)
        .maybeSingle()
      if (error) throw new Error(error.message)
      return data ? mapRun(data as unknown as Record<string, unknown>) : null
    },

    async getRunLargeJson(runId) {
      const { data, error } = await db()
        .from('fix_strategies_crawl_runs')
        .select('sitemap_inspection, link_graph')
        .eq('id', runId)
        .maybeSingle()
      if (error) throw new Error(error.message)
      const row = (data ?? {}) as Record<string, unknown>
      return { sitemapInspection: row.sitemap_inspection ?? null, linkGraph: row.link_graph ?? null }
    },

    async listRunsForSite(siteId, opts) {
      // Bounded, newest first, light columns (index site_id, created_at DESC).
      const { data, error } = await db()
        .from('fix_strategies_crawl_runs')
        .select(RUN_LIGHT_COLUMNS)
        .eq('site_id', siteId)
        .order('created_at', { ascending: false })
        .limit(opts?.limit ?? RUN_LIST_LIMIT)
      if (error) throw new Error(error.message)
      return ((data ?? []) as unknown as Record<string, unknown>[]).map((r) => mapRun(r))
    },

    async listRunsForDetectOrigin(userId, detectOrigin, opts) {
      const originNorm = detectOrigin.replace(/\/$/, '')
      const { data, error } = await db()
        .from('fix_strategies_crawl_runs')
        .select(RUN_LIGHT_COLUMNS)
        .eq('user_id', userId)
        .eq('detect_only', true)
        .eq('detect_origin', originNorm)
        .order('created_at', { ascending: false })
        .limit(opts?.limit ?? RUN_LIST_LIMIT)
      if (error) throw new Error(error.message)
      return ((data ?? []) as unknown as Record<string, unknown>[]).map((r) => mapRun(r))
    },

    async listRecoverableFailedRuns(limit) {
      const { data, error } = await db()
        .from('fix_strategies_crawl_runs')
        .select(RUN_LIGHT_COLUMNS)
        .eq('status', 'failed')
        .gt('urls_crawled', 0)
        .gte('created_at', new Date(Date.now() - 7 * 86_400_000).toISOString())
        .order('created_at', { ascending: false })
        .limit(limit * 5)
      if (error) throw new Error(error.message)
      return ((data ?? []) as unknown as Record<string, unknown>[])
        .map((r) => mapRun(r))
        .filter((r) => !String(r.partialReason ?? '').startsWith('Complete with errors'))
        .slice(0, limit)
    },

    async replaceInternalRunEmits(runId, emits) {
      const { error } = await db()
        .from('fix_strategies_run_emits')
        .delete()
        .eq('run_id', runId)
        .filter('payload->>bucket', 'eq', 'internal')
      if (error) throw new Error(error.message)
      if (emits.length > 0) await this.appendRunEmits(runId, emits)
    },

    async deleteRunLinkEdges(runId) {
      const { count, error } = await db()
        .from('fix_strategies_crawl_link_edges')
        .delete({ count: 'exact' })
        .eq('run_id', runId)
      if (error) throw new Error(error.message)
      return count ?? 0
    },

    async clearRunBodies(runId) {
      // Batched by id so no statement touches megabytes of HTML at once.
      let cleared = 0
      for (;;) {
        const { data: ids, error: selErr } = await db()
          .from('fix_strategies_crawl_url_jobs')
          .select('id')
          .eq('run_id', runId)
          .or('body_html.not.is.null,page_digest.not.is.null')
          .limit(50)
        if (selErr) throw new Error(selErr.message)
        const batch = ((ids ?? []) as Array<{ id: string }>).map((r) => r.id)
        if (batch.length === 0) return cleared
        const { error } = await db()
          .from('fix_strategies_crawl_url_jobs')
          .update({ body_html: null, page_digest: null })
          .in('id', batch)
        if (error) throw new Error(error.message)
        cleared += batch.length
      }
    },

    async listActiveRuns(scope) {
      const { data, error } = await scopedRuns(db(), scope)
        .in('status', ['queued', 'running'])
        .order('created_at', { ascending: false })
        .limit(RUN_LIST_LIMIT)
      if (error) throw new Error(error.message)
      return ((data ?? []) as unknown as Record<string, unknown>[]).map((r) => mapRun(r))
    },

    async latestRunsForAudit(scope) {
      const [latestRes, terminalRes] = await Promise.all([
        scopedRuns(db(), scope).order('created_at', { ascending: false }).limit(1),
        scopedRuns(db(), scope)
          .in('status', ['complete', 'partial'])
          .order('created_at', { ascending: false })
          .limit(AUDIT_TERMINAL_RUNS),
      ])
      if (latestRes.error) throw new Error(latestRes.error.message)
      if (terminalRes.error) throw new Error(terminalRes.error.message)
      const latestRow = ((latestRes.data ?? []) as unknown as Record<string, unknown>[])[0]
      const latest = latestRow ? mapRun(latestRow) : null
      const recentTerminals = ((terminalRes.data ?? []) as unknown as Record<string, unknown>[]).map((r) => mapRun(r))
      return { latest, recentTerminals }
    },

    async updateRun(runId, patch) {
      const row = runPatchRow(patch)
      const { data, error } = await db()
        .from('fix_strategies_crawl_runs')
        .update(row)
        .eq('id', runId)
        .select(RUN_LIGHT_COLUMNS)
        .single()
      if (error || !data) throw new Error(error?.message ?? 'updateRun failed')
      return mapRun(data as unknown as Record<string, unknown>)
    },

    async updateActiveRun(runId, patch) {
      const { data, error } = await db()
        .from('fix_strategies_crawl_runs')
        .update(runPatchRow(patch))
        .eq('id', runId)
        .in('status', ['queued', 'running'])
        .select(RUN_LIGHT_COLUMNS)
        .maybeSingle()
      if (error) throw new Error(error.message)
      return data ? mapRun(data as unknown as Record<string, unknown>) : null
    },

    async countDetectorFailed(runId) {
      const { count, error } = await db()
        .from('fix_strategies_crawl_url_jobs')
        .select('id', { count: 'exact', head: true })
        .eq('run_id', runId)
        .eq('status', 'failed')
        .like('error_detail', 'detector_failed%')
      if (error) throw new Error(error.message)
      return count ?? 0
    },

    async markJobsCrawled(jobIds) {
      let n = 0
      const now = new Date().toISOString()
      for (const part of chunked(jobIds, IN_FILTER_CHUNK)) {
        const { count, error } = await db()
          .from('fix_strategies_crawl_url_jobs')
          .update({ status: 'crawled', processed_at: now }, { count: 'exact' })
          .in('id', part)
          .eq('status', 'running')
        if (error) throw new Error(error.message)
        n += count ?? 0
      }
      return n
    },

    async enqueueUrls(runId, urls) {
      await this.enqueueUrlsReturningNew(runId, urls)
    },

    async enqueueUrlsReturningNew(runId, urls) {
      // ON CONFLICT DO NOTHING + RETURNING: the response holds only rows that
      // were really inserted. Chunks stay far below max-rows, so the count
      // is exact. (Before Phase 4 this diffed two unpaged status reads, which
      // stopped at 1,000 rows — urls_discovered froze at exactly 1,000.)
      const unique = [...new Set(urls.map((u) => pgText(u)!).filter(Boolean))]
      let added = 0
      for (const part of chunked(unique, 500)) {
        const rows = part.map((url) => ({ run_id: runId, url, status: 'queued' }))
        const { data, error } = await db()
          .from('fix_strategies_crawl_url_jobs')
          .upsert(rows, { onConflict: 'run_id,url', ignoreDuplicates: true })
          .select('id')
        if (error) throw new Error(error.message)
        added += (data ?? []).length
      }
      return added
    },

    async claimUrlChunk(runId, limit) {
      const { data: queued, error } = await db()
        .from('fix_strategies_crawl_url_jobs')
        .select('*')
        .eq('run_id', runId)
        .eq('status', 'queued')
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(limit)
      if (error) throw new Error(error.message)
      const jobs = queued ?? []
      if (jobs.length === 0) return []

      // Claim only rows still queued (compare-and-set): a concurrent tick
      // that slipped past the lease cannot process the same URL twice.
      const ids = jobs.map((j) => j.id as string)
      const { data: claimed, error: updErr } = await db()
        .from('fix_strategies_crawl_url_jobs')
        .update({ status: 'running' })
        .in('id', ids)
        .eq('status', 'queued')
        .select('id')
      if (updErr) throw new Error(updErr.message)
      const claimedIds = new Set((claimed ?? []).map((r) => String(r.id)))
      const mine = jobs.filter((j) => claimedIds.has(String(j.id)))
      // attempt_count += 1 (grouped by current value — usually one group).
      const byCount = new Map<number, string[]>()
      for (const j of mine) {
        const c = Number(j.attempt_count ?? 0)
        byCount.set(c, [...(byCount.get(c) ?? []), String(j.id)])
      }
      for (const [c, idsAtCount] of byCount) {
        const { error: aErr } = await db()
          .from('fix_strategies_crawl_url_jobs')
          .update({ attempt_count: c + 1 })
          .in('id', idsAtCount)
        if (aErr) throw new Error(aErr.message)
      }
      return mine.map((j) =>
        mapJob({
          ...(j as Record<string, unknown>),
          status: 'running',
          attempt_count: Number(j.attempt_count ?? 0) + 1,
        }),
      )
    },

    async requeueOrphanedRunningJobs(runId) {
      // A job already fetched CRAWL_MAX_JOB_ATTEMPTS times whose tick died
      // before its detectors finished is recorded failed — never looped.
      const { error: failErr } = await db()
        .from('fix_strategies_crawl_url_jobs')
        .update({
          status: 'failed',
          body_html: null,
          error_detail: `detector_failed: tick ended before detectors finished (${CRAWL_MAX_JOB_ATTEMPTS} attempts)`,
          processed_at: new Date().toISOString(),
        })
        .eq('run_id', runId)
        .eq('status', 'running')
        .gte('attempt_count', CRAWL_MAX_JOB_ATTEMPTS)
      if (failErr) throw new Error(failErr.message)
      const { count, error } = await db()
        .from('fix_strategies_crawl_url_jobs')
        .update({ status: 'queued' }, { count: 'exact' })
        .eq('run_id', runId)
        .eq('status', 'running')
      if (error) throw new Error(error.message)
      return count ?? 0
    },

    async updateUrlJob(jobId, patch) {
      const row: Record<string, unknown> = {}
      if (patch.status != null) row.status = patch.status
      if (patch.attemptCount != null) row.attempt_count = patch.attemptCount
      if (patch.httpStatus !== undefined) row.http_status = patch.httpStatus
      if (patch.finalUrl !== undefined) row.final_url = patch.finalUrl
      if (patch.streamComplete !== undefined)
        row.stream_complete = patch.streamComplete
      if (patch.clientOnly != null) row.client_only = patch.clientOnly
      if (patch.crawlerCausedBackoff != null)
        row.crawler_caused_backoff = patch.crawlerCausedBackoff
      if (patch.errorDetail !== undefined) row.error_detail = pgText(patch.errorDetail)
      // Callers sanitise bodies (and record body_sanitised); pgText is a last guard.
      if (patch.html !== undefined) row.body_html = pgText(patch.html)
      if (patch.finalUrl !== undefined) row.final_url = pgText(patch.finalUrl)
      if (patch.rawBodySha256 !== undefined) row.raw_body_sha256 = patch.rawBodySha256
      if (patch.bodySanitised !== undefined) row.body_sanitised = patch.bodySanitised
      if (patch.bodySanitisedChars !== undefined)
        row.body_sanitised_chars = patch.bodySanitisedChars
      if (patch.verdictSource !== undefined) row.verdict_source = patch.verdictSource
      if (patch.xRobotsTag !== undefined) row.x_robots_tag = patch.xRobotsTag
      if (patch.digest !== undefined) row.page_digest = pgJson(patch.digest)
      if (patch.pageSummary !== undefined) row.page_summary = pgJson(patch.pageSummary)
      if (patch.renderMode !== undefined) row.render_mode = patch.renderMode
      if (patch.rawHtmlHash !== undefined) row.raw_html_hash = patch.rawHtmlHash
      if (patch.renderedHtmlHash !== undefined)
        row.rendered_html_hash = patch.renderedHtmlHash
      if (patch.status === 'crawled' || patch.status === 'failed' || patch.status === 'client_only') {
        row.processed_at = new Date().toISOString()
      }
      const { error } = await db()
        .from('fix_strategies_crawl_url_jobs')
        .update(row)
        .eq('id', jobId)
      if (error) throw new Error(error.message)
    },

    async listJobsForRun(runId) {
      // Bodies are large: small keyset pages keep each statement fast (the
      // 15 Dec run's unpaged select * hit "canceling statement due to
      // statement timeout" in post-crawl).
      const data = await selectAllKeyset<Record<string, unknown>>({
        label: 'listJobsForRun',
        // Tests/diagnostics only — the tick loads page HTML with listJobBodies
        // (24 Dec: 100-row pages of HTML timed out at 8 s). Small pages here too.
        pageSize: JOB_BODY_BATCH,
        build: () =>
          db().from('fix_strategies_crawl_url_jobs').select('*').eq('run_id', runId),
      })
      return data.map((j) => mapJob(j))
    },

    async listJobBodies(runId, jobIds) {
      const out = new Map<string, string | null>()
      const batches: string[][] = []
      for (let i = 0; i < jobIds.length; i += JOB_BODY_BATCH) batches.push(jobIds.slice(i, i + JOB_BODY_BATCH))
      await runWithConcurrency(batches, JOB_BODY_CONCURRENCY, async (ids) => {
        const { data, error } = await db()
          .from('fix_strategies_crawl_url_jobs')
          .select('id, body_html')
          .eq('run_id', runId)
          .in('id', ids)
        if (error) throw new Error(error.message)
        for (const r of (data ?? []) as Array<{ id: string; body_html: string | null }>) {
          out.set(String(r.id), r.body_html ?? null)
        }
      })
      return out
    },

    async listJobDigests(runId, jobIds) {
      const out = new Map<string, PageDigest>()
      await runWithConcurrency(chunked(jobIds, JOB_DIGEST_BATCH), JOB_BODY_CONCURRENCY, async (ids) => {
        const { data, error } = await db()
          .from('fix_strategies_crawl_url_jobs')
          .select('id, page_digest')
          .eq('run_id', runId)
          .in('id', ids)
        if (error) throw new Error(error.message)
        for (const r of (data ?? []) as Array<{ id: string; page_digest: PageDigest | null }>) {
          if (r.page_digest) out.set(String(r.id), r.page_digest)
        }
      })
      return out
    },

    async listJobSummariesForRun(runId) {
      const data = await selectAllKeyset<Record<string, unknown>>({
        label: 'listJobSummariesForRun',
        // (run_id, id) keyset: index condition, not a filter (see migration 20261223160000).
        build: () =>
          db()
            .from('fix_strategies_crawl_url_jobs')
            .select(JOB_SUMMARY_COLUMNS)
            .eq('run_id', runId),
      })
      return data.map((j) => mapJobSummary(j))
    },

    async pageStatuses(runId, urls) {
      // Stored with or without the trailing slash.
      const variants = Array.from(
        new Set(urls.flatMap((u) => [u, u.replace(/\/$/, ''), `${u.replace(/\/$/, '')}/`])),
      )
      const { chunkArray } = await import('./batch-insert')
      const jobs: Array<{ url: string; finalUrl: string | null; httpStatus: number | null }> = []
      await runWithConcurrency(
        chunkArray(variants, 60).flatMap((chunk) => (['url', 'final_url'] as const).map((col) => ({ chunk, col }))),
        6,
        async ({ chunk, col }) => {
          const { data, error } = await db()
            .from('fix_strategies_crawl_url_jobs')
            .select('url, final_url, http_status')
            .eq('run_id', runId)
            .in(col, chunk)
          if (error) throw new Error(error.message)
          for (const r of (data ?? []) as Array<{ url: string; final_url: string | null; http_status: number | null }>) {
            jobs.push({ url: r.url, finalUrl: r.final_url, httpStatus: r.http_status })
          }
        },
      )
      return statusesByKey(urls, jobs)
    },

    async countJobsByStatus(runId) {
      // Exact head counts per status — never a row read capped at max-rows.
      const statuses: CrawlUrlJobStatus[] = [
        'queued',
        'running',
        'crawled',
        'failed',
        'client_only',
        'skipped',
      ]
      const results = await Promise.all(
        statuses.map(async (status) => {
          const { count, error } = await db()
            .from('fix_strategies_crawl_url_jobs')
            .select('id', { count: 'exact', head: true })
            .eq('run_id', runId)
            .eq('status', status)
          if (error) throw new Error(error.message)
          return [status, count ?? 0] as const
        }),
      )
      return Object.fromEntries(results) as Record<CrawlUrlJobStatus, number>
    },

    async upsertFindings({
      siteId,
      detectOrigin,
      userId,
      runId,
      findings,
      internalEvidence,
    }) {
      const now = new Date().toISOString()
      const originNorm = detectOrigin?.replace(/\/$/, '') ?? null
      // Parallel, bounded: each finding is a few small round trips; serial
      // upserts of thousands of findings outran one function on big sites.
      const upsertOne = async (f: (typeof findings)[number]) => {
        let existingQuery = db()
          .from('fix_strategies_findings')
          .select(
            'id, first_seen_run_id, first_seen_at, status, fixed_at, post_fix_status, regression_observed_at, rollup_key, accepted_at, accepted_by, accepted_fingerprint, resolved_by_run_id',
          )
          .eq('topic_id', f.topicId)
          .eq('rollup_key', f.rollupKey)
        if (siteId) {
          existingQuery = existingQuery.eq('site_id', siteId)
        } else {
          existingQuery = existingQuery
            .is('site_id', null)
            .eq('user_id', userId)
            .eq('detect_origin', originNorm)
        }
        let { data: existing } = await existingQuery.maybeSingle()

        // Rollup-key drift: reuse the logical topic+verdict+page row.
        if (!existing && f.pageUrl) {
          let logicalQuery = db()
            .from('fix_strategies_findings')
            .select(
              'id, first_seen_run_id, first_seen_at, status, fixed_at, post_fix_status, regression_observed_at, rollup_key, accepted_at, accepted_by, accepted_fingerprint, resolved_by_run_id',
            )
            .eq('topic_id', f.topicId)
            .eq('verdict', f.verdict)
            .eq('page_url', f.pageUrl)
            .neq('status', 'superseded')
            .order('first_seen_at', { ascending: true })
            .limit(1)
          if (siteId) {
            logicalQuery = logicalQuery.eq('site_id', siteId)
          } else {
            logicalQuery = logicalQuery
              .is('site_id', null)
              .eq('user_id', userId)
              .eq('detect_origin', originNorm)
          }
          const { data: logicalHit } = await logicalQuery.maybeSingle()
          if (logicalHit) existing = logicalHit
        }

        let findingId: string
        if (existing) {
          findingId = String(existing.id)
          // A finding re-observed after being marked resolved is a
          // regression, not a plain re-detection — flag it, and leave
          // resolved_at as the historical "last considered fixed" date
          // rather than clearing it.
          // Phase 4: regressed needs a VERIFIED resolution (a run that
          // re-fetched the evidence source and did not see it). Resolutions
          // recorded before Phase 4 have no resolved_by_run_id — their
          // re-detection is "open again", not a regression.
          const wasResolved = existing.status === 'resolved'
          const becomingRegressed = wasResolved && existing.resolved_by_run_id != null
          const reappearedAfterVerified =
            existing.post_fix_status === 'verified' ||
            (becomingRegressed && existing.fixed_at != null)
          const patch: Record<string, unknown> = {
            kind: f.kind,
            bucket: f.bucket,
            verdict: f.verdict,
            severity: f.severity,
            declaration_site: pgText(f.declarationSite),
            affected_url_count: f.affectedUrlCount,
            page_url: pgText(f.pageUrl),
            detail: pgText(f.detail),
            auto_fixable: f.autoFixable,
            report_only: f.reportOnly,
            surface_class: f.surfaceClass,
            proposed_diff: pgJson(f.proposedDiff),
            evidence_values: pgJson(f.evidenceValues),
            source_rows: pgJson(f.sourceRows),
            last_recheck_run_id: runId,
            last_recheck_state: 'present',
            rollup_key: f.rollupKey,
            // Clear stale resolution — resolve_sources re-fills after upsert.
            source_path: null,
            source_blob_sha: null,
            source_resolved_at: null,
            source_unresolved_reason: null,
            detect_origin: originNorm,
            last_seen_run_id: runId,
            last_seen_at: now,
            updated_at: now,
          }
          if (becomingRegressed) {
            patch.status = 'regressed'
          } else if (wasResolved) {
            patch.status = 'open'
          }
          if (becomingRegressed || reappearedAfterVerified) {
            patch.regression_observed_at =
              (existing.regression_observed_at as string | null) ?? now
          }
          if (reappearedAfterVerified) {
            patch.post_fix_status = 'regressed'
          }
          // Mark-as-OK: clear acceptance when the observation fingerprint drifts.
          if (existing.accepted_at) {
            const { findingAcceptanceFingerprint } = await import(
              '../acceptance-fingerprint'
            )
            const nextFp = findingAcceptanceFingerprint({
              detail: f.detail,
              pageUrl: f.pageUrl,
              evidenceValues: f.evidenceValues,
            })
            if (
              !existing.accepted_fingerprint ||
              existing.accepted_fingerprint !== nextFp
            ) {
              patch.accepted_at = null
              patch.accepted_by = null
              patch.accepted_fingerprint = null
            }
          }
          const { error } = await db()
            .from('fix_strategies_findings')
            .update(patch)
            .eq('id', findingId)
          if (error) throw new Error(error.message)
        } else {
          const { data: inserted, error } = await db()
            .from('fix_strategies_findings')
            .insert({
              site_id: siteId,
              detect_origin: originNorm,
              user_id: userId,
              topic_id: f.topicId,
              kind: f.kind,
              bucket: f.bucket,
              verdict: f.verdict,
              severity: f.severity,
              rollup_key: f.rollupKey,
              declaration_site: pgText(f.declarationSite),
              affected_url_count: f.affectedUrlCount,
              page_url: pgText(f.pageUrl),
              detail: pgText(f.detail),
              auto_fixable: f.autoFixable,
              report_only: f.reportOnly,
              surface_class: f.surfaceClass,
              proposed_diff: pgJson(f.proposedDiff),
              evidence_values: pgJson(f.evidenceValues),
              source_rows: pgJson(f.sourceRows),
              last_recheck_run_id: runId,
              last_recheck_state: 'present',
              first_seen_run_id: runId,
              last_seen_run_id: runId,
              first_seen_at: now,
              last_seen_at: now,
            })
            .select('id')
            .single()
          if (error || !inserted) throw new Error(error?.message ?? 'insert finding')
          findingId = String(inserted.id)
        }

        await db()
          .from('fix_strategies_finding_observations')
          .upsert(
            { finding_id: findingId, run_id: runId, observed_at: now },
            { onConflict: 'finding_id,run_id' },
          )
      }
      await runWithConcurrency(findings, CRAWL_UPSERT_CONCURRENCY, upsertOne)

      // Collapse present duplicates (topic+verdict+page) for this scope.
      await supersedePresentFindingDuplicates(db, {
        siteId,
        userId,
        detectOrigin: originNorm,
      })

      // Batch internal evidence — 1400+ one-by-one inserts held the crawl
      // lease for ~3–4 minutes while post_crawl_phase already said resolve_sources.
      if ((internalEvidence as DetectorEmit[]).length > 0) {
        const { chunkArray } = await import('./batch-insert')
        const topicRows = await selectAllKeyset<Record<string, unknown>>({
          label: 'upsertFindings.topicRows',
          build: () => {
            let topicQuery = db()
              .from('fix_strategies_findings')
              .select('id, topic_id')
            if (siteId) {
              topicQuery = topicQuery.eq('site_id', siteId)
            } else {
              topicQuery = topicQuery
                .is('site_id', null)
                .eq('user_id', userId)
                .eq('detect_origin', originNorm)
            }
            return topicQuery
          },
        })
        const topicToFindingId = new Map<string, string>()
        for (const row of topicRows) {
          const tid = String((row as { topic_id?: string }).topic_id ?? '')
          const fid = String((row as { id?: string }).id ?? '')
          if (tid && fid && !topicToFindingId.has(tid)) {
            topicToFindingId.set(tid, fid)
          }
        }
        const evidenceRows = (internalEvidence as DetectorEmit[]).map((e) => ({
          finding_id: topicToFindingId.get(e.topicId) ?? null,
          run_id: runId,
          topic_id: e.topicId,
          verdict: e.verdict,
          detail: pgText(e.detail),
          page_url: pgText(e.pageUrl || null),
        }))
        await runWithConcurrency(chunkArray(evidenceRows, 1000), 4, async (chunk) => {
          const { error: evErr } = await db()
            .from('fix_strategies_finding_evidence')
            .insert(chunk)
          if (evErr) throw new Error(evErr.message)
        })
      }

      // Keep evidence for the last 3 crawls only — older rows inflate the
      // master-only "internal" chip (e.g. 10k+ for a 15-page site).
      await pruneEvidenceOlderThanLastNCrawls(db, {
        siteId,
        userId,
        detectOrigin: originNorm,
        keep: 3,
      })
    },

    async resolveAbsentFindings({
      siteId,
      detectOrigin,
      userId,
      runId,
      crawlStatus,
      jobs,
      sitemapInspection,
    }) {
      const originNorm = detectOrigin?.replace(/\/$/, '') ?? null
      const now = new Date().toISOString()

      const candidates = await selectAllKeyset<Record<string, unknown>>({
        label: 'resolveAbsentFindings.candidates',
        build: () => {
          let q = db()
            .from('fix_strategies_findings')
            .select('id, topic_id, kind, page_url, last_seen_run_id, status, bucket, evidence_values')
            .neq('bucket', 'internal')
            .in('status', ['open', 'regressed'])
            .neq('last_seen_run_id', runId)
          q = siteId
            ? q.eq('site_id', siteId)
            : q.is('site_id', null).eq('user_id', userId).eq('detect_origin', originNorm)
          return q
        },
      })

      const resolved: Array<{ id: string; evidence: Record<string, unknown> }> = []
      const notRechecked: string[] = []
      for (const row of candidates) {
        const d = decideFindingResolution({
          finding: {
            id: String(row.id),
            topicId: String(row.topic_id),
            kind: String(row.kind ?? ''),
            pageUrl: (row.page_url as string | null)?.trim() || null,
            targetUrl: linkTargetForResolution(
              String(row.kind ?? ''),
              (row.page_url as string | null)?.trim() || null,
              row.evidence_values as Record<string, unknown> | null,
            ),
          },
          runId,
          crawlStatus,
          jobs,
          sitemapInspection,
        })
        if (d.state === 'resolved') resolved.push({ id: String(row.id), evidence: d.evidence })
        else notRechecked.push(String(row.id))
      }

      for (const r of resolved) {
        const { error: updErr } = await db()
          .from('fix_strategies_findings')
          .update({
            status: 'resolved',
            resolved_at: now,
            resolved_by_run_id: runId,
            resolution_evidence: pgJson(r.evidence),
            last_recheck_run_id: runId,
            last_recheck_state: 'resolved',
            updated_at: now,
          })
          .eq('id', r.id)
        if (updErr) throw new Error(updErr.message)
      }
      for (const part of chunked(notRechecked, IN_FILTER_CHUNK)) {
        const { error: updErr } = await db()
          .from('fix_strategies_findings')
          .update({
            last_recheck_run_id: runId,
            last_recheck_state: 'not_rechecked',
            updated_at: now,
          })
          .in('id', part)
        if (updErr) throw new Error(updErr.message)
      }
      return { resolvedCount: resolved.length, notRecheckedCount: notRechecked.length }
    },

    async recordSeorankoFix({
      findingId,
      fixedAt,
      verificationAt,
      postFixStatus,
    }) {
      const { error } = await db()
        .from('fix_strategies_findings')
        .update({
          fixed_at: fixedAt,
          verification_at: verificationAt,
          post_fix_status: postFixStatus,
          updated_at: new Date().toISOString(),
        })
        .eq('id', findingId)
      if (error) throw new Error(error.message)
    },

    async appendRunEmits(runId, emits) {
      if (emits.length === 0) return
      const rows = emits.map((e) => ({
        run_id: runId,
        payload: pgJson(e),
      }))
      for (const part of chunked(rows, 500)) {
        const { error } = await db().from('fix_strategies_run_emits').insert(part)
        if (error) throw new Error(error.message)
      }
    },

    async replaceRunEmitsForTopic(runId, topicId, emits) {
      const { error: delErr } = await db()
        .from('fix_strategies_run_emits')
        .delete()
        .eq('run_id', runId)
        .filter('payload->>topicId', 'eq', topicId)
      if (delErr) throw new Error(delErr.message)
      await this.appendRunEmits(runId, emits)
    },

    async listRunEmits(runId) {
      // PostgREST caps responses at 1,000 rows — autodun-sized crawls emit
      // 2,000+. Order MUST be total: one batch insert gives every row the
      // same created_at (run f0f217 on 2026-11-09: one tie of 1,876 rows), so
      // keyset on (created_at, id) — offset pages over ties skipped rows and
      // made 13 findings flap resolved → regressed.
      const data = await selectAllKeyset<Record<string, unknown>>({
        label: 'listRunEmits',
        // (run_id, id) keyset: index condition, not a filter (see migration 20261223160000).
        build: () =>
          db()
            .from('fix_strategies_run_emits')
            .select('id, created_at, payload')
            .eq('run_id', runId),
      })
      return data.map((r) => r.payload as DetectorEmit)
    },

    async clearRunEvidence(runId) {
      const { error } = await db()
        .from('fix_strategies_finding_evidence')
        .delete()
        .eq('run_id', runId)
      if (error) throw new Error(error.message)
    },

    async appendUrlObservation(input) {
      const originNorm = input.detectOrigin?.replace(/\/$/, '') ?? null
      const { error } = await db()
        .from('fix_strategies_url_observations')
        .upsert(
          {
            run_id: input.runId,
            site_id: input.siteId,
            detect_origin: originNorm,
            user_id: input.userId,
            url: pgText(input.url),
            final_url: pgText(input.finalUrl),
            http_status: input.httpStatus,
            redirect_hops: input.redirectHops.map((h) => pgText(h) ?? ''),
            retry_after: pgText(input.retryAfter),
            duration_ms: input.durationMs,
            observed_at: input.observedAt ?? new Date().toISOString(),
          },
          { onConflict: 'run_id,url' },
        )
      if (error) throw new Error(error.message)
    },

    async listUrlObservations({ siteId, detectOrigin, userId, url }) {
      if (!siteId && !detectOrigin) return []
      const data = await selectAllKeyset<Record<string, unknown>>({
        label: 'listUrlObservations',
        build: () => {
          let q = db().from('fix_strategies_url_observations').select('*').eq('url', url)
          if (siteId) {
            q = q.eq('site_id', siteId)
          } else {
            q = q
              .is('site_id', null)
              .eq('detect_origin', detectOrigin!.replace(/\/$/, ''))
            if (userId) q = q.eq('user_id', userId)
          }
          return q
        },
      })
      data.sort((a, b) => String(a.observed_at).localeCompare(String(b.observed_at)))
      return data.map(
        (row): UrlObservationRecord => ({
          id: String(row.id),
          runId: String(row.run_id),
          siteId: row.site_id == null ? null : String(row.site_id),
          detectOrigin: (row.detect_origin as string | null) ?? null,
          userId: String(row.user_id),
          url: String(row.url),
          finalUrl: (row.final_url as string | null) ?? null,
          httpStatus: (row.http_status as number | null) ?? null,
          redirectHops: (row.redirect_hops as string[]) ?? [],
          retryAfter: (row.retry_after as string | null) ?? null,
          durationMs: (row.duration_ms as number | null) ?? null,
          observedAt: String(row.observed_at),
        }),
      )
    },

    async listFindings({
      siteId,
      detectOrigin,
      userId,
      includeInformational,
    }) {
      if (!siteId && !detectOrigin) return []
      const data = await selectAllKeyset<Record<string, unknown>>({
        label: 'listFindings',
        pageSize: KEYSET_PAGE_SIZE_WITH_BODIES * 5,
        build: () => {
          let q = db()
            .from('fix_strategies_findings')
            .select('*')
            .neq('bucket', 'internal')
            .neq('status', 'superseded')
          if (siteId) {
            q = q.eq('site_id', siteId)
          } else {
            q = q
              .is('site_id', null)
              .eq('detect_origin', detectOrigin!.replace(/\/$/, ''))
            if (userId) q = q.eq('user_id', userId)
          }
          return includeInformational
            ? q.in('bucket', ['actionable', 'informational'])
            : q.eq('bucket', 'actionable')
        },
      })
      // Newest observation first (was the SQL order); id breaks ties.
      data.sort((a, b) => {
        const c = String(b.last_seen_at).localeCompare(String(a.last_seen_at))
        return c !== 0 ? c : String(a.id).localeCompare(String(b.id))
      })
      return data.map((r) => mapFinding(r))
    },

    async getFinding(id) {
      const { data, error } = await db()
        .from('fix_strategies_findings')
        .select('*')
        .eq('id', id)
        .maybeSingle()
      if (error) throw new Error(error.message)
      return data ? mapFinding(data as Record<string, unknown>) : null
    },

    async updateFindingSourceResolution(input) {
      const patch: Record<string, unknown> = {
        source_path: input.sourcePath,
        source_blob_sha: input.sourceBlobSha,
        source_resolved_at: input.sourceResolvedAt,
        source_unresolved_reason: input.sourceUnresolvedReason,
        updated_at: new Date().toISOString(),
      }
      if (input.autoFixable !== undefined) patch.auto_fixable = input.autoFixable
      if (input.surfaceClass !== undefined) patch.surface_class = input.surfaceClass
      if (input.evidenceValues !== undefined) {
        patch.evidence_values = input.evidenceValues
      }
      if (input.verdict !== undefined) patch.verdict = input.verdict
      const { error } = await db()
        .from('fix_strategies_findings')
        .update(patch)
        .eq('id', input.findingId)
      if (error) throw new Error(error.message)
    },

    async setFindingLiveRecheck(findingId, liveRecheck) {
      const { data, error } = await db()
        .from('fix_strategies_findings')
        .select('evidence_values')
        .eq('id', findingId)
        .maybeSingle()
      if (error) throw new Error(error.message)
      if (!data) return
      const ev = ((data as { evidence_values: Record<string, unknown> | null }).evidence_values ?? {}) as Record<string, unknown>
      const { error: upErr } = await db()
        .from('fix_strategies_findings')
        .update({ evidence_values: { ...ev, liveRecheck } })
        .eq('id', findingId)
      if (upErr) throw new Error(upErr.message)
    },

    async setFindingAccepted(input) {
      const { data: raw, error: readErr } = await db()
        .from('fix_strategies_findings')
        .select('*')
        .eq('id', input.findingId)
        .maybeSingle()
      if (readErr) throw new Error(readErr.message)
      if (!raw) return null
      const current = mapFinding(raw as Record<string, unknown>)
      const now = new Date().toISOString()
      let patch: Record<string, unknown>
      if (!input.accepted) {
        patch = {
          accepted_at: null,
          accepted_by: null,
          accepted_fingerprint: null,
          updated_at: now,
        }
      } else {
        const { findingAcceptanceFingerprint } = await import(
          '../acceptance-fingerprint'
        )
        patch = {
          accepted_at: now,
          accepted_by: input.userId,
          accepted_fingerprint: findingAcceptanceFingerprint({
            detail: current.detail,
            pageUrl: current.pageUrl,
            evidenceValues: current.evidenceValues,
          }),
          updated_at: now,
        }
      }
      const { data: updated, error } = await db()
        .from('fix_strategies_findings')
        .update(patch)
        .eq('id', input.findingId)
        .select('*')
        .maybeSingle()
      if (error) throw new Error(error.message)
      return updated ? mapFinding(updated as Record<string, unknown>) : null
    },

    async listEvidenceForFinding(findingId) {
      const data = await selectAllKeyset<Record<string, unknown>>({
        label: 'listEvidenceForFinding',
        sortColumn: 'created_at',
        build: () =>
          db().from('fix_strategies_finding_evidence').select('*').eq('finding_id', findingId),
      })
      return data.map((r) => mapEvidence(r))
    },

    async listUnattachedEvidence(runId, topicIds) {
      const data = await selectAllKeyset<Record<string, unknown>>({
        label: 'listUnattachedEvidence',
        sortColumn: 'created_at',
        build: () =>
          db()
            .from('fix_strategies_finding_evidence')
            .select('*')
            .eq('run_id', runId)
            .is('finding_id', null)
            .in('topic_id', topicIds),
      })
      return data.map((r) => mapEvidence(r))
    },

    async listEvidenceForFindingIds(findingIds) {
      if (findingIds.length === 0) return []
      const out: ReturnType<typeof mapEvidence>[] = []
      const CHUNK = 100
      for (let i = 0; i < findingIds.length; i += CHUNK) {
        const chunk = findingIds.slice(i, i + CHUNK)
        const data = await selectAllKeyset<Record<string, unknown>>({
          label: 'listEvidenceForFindingIds',
          sortColumn: 'created_at',
          build: () =>
            db().from('fix_strategies_finding_evidence').select('*').in('finding_id', chunk),
        })
        for (const r of data) out.push(mapEvidence(r))
      }
      return out
    },

    async counts({ siteId, detectOrigin, userId }) {
      if (!siteId && !detectOrigin) {
        return { actionable: 0, informational: 0, internal: 0 }
      }
      const data = await selectAllKeyset<Record<string, unknown>>({
        label: 'counts',
        build: () => {
          let q = db().from('fix_strategies_findings').select('id, bucket, status')
          if (siteId) {
            q = q.eq('site_id', siteId)
          } else {
            q = q
              .is('site_id', null)
              .eq('detect_origin', detectOrigin!.replace(/\/$/, ''))
            if (userId) q = q.eq('user_id', userId)
          }
          return q
        },
      })
      let actionable = 0
      let informational = 0
      let internal = 0
      for (const row of data) {
        // Regressed counts as currently-present open work (same as status=open).
        if (row.status === 'resolved' || row.status === 'superseded') continue
        if (row.bucket === 'actionable') actionable++
        else if (row.bucket === 'informational') informational++
        else internal++
      }
      if (siteId) {
        // Scope internal evidence to the latest crawl only — never sum
        // historical suppress/ok rows across every past run.
        const { data: latestRun } = await db()
          .from('fix_strategies_crawl_runs')
          .select('id')
          .eq('site_id', siteId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        if (latestRun?.id) {
          const { count: evidenceCount, error: eErr } = await db()
            .from('fix_strategies_finding_evidence')
            .select('id', { count: 'exact', head: true })
            .eq('run_id', latestRun.id as string)
          if (!eErr && evidenceCount != null) internal += evidenceCount
        }
      }
      return { actionable, informational, internal }
    },
  }
}

export function supabaseFindingsStoreAvailable(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
      process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
  )
}
