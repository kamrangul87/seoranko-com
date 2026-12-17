/**
 * Supabase-backed FindingsStore. Used when SERVICE_ROLE is configured.
 * Writes bypass RLS; reads are still scoped by siteId/userId in callers.
 */

import { createServiceRoleClient } from '@/lib/supabase/service-role'
import type { SupabaseClient } from '@supabase/supabase-js'
import { CRAWL_URL_CHUNK_SIZE } from './constants'
import type {
  CoverageNote,
  CrawlRunRecord,
  CrawlUrlJob,
  CrawlUrlJobStatus,
  PersistedEvidenceRow,
  PersistedFindingRow,
} from './constants'
import { normalizeAssessedPageUrl, type FindingsStore } from './store'
import type { DetectorEmit } from './run-detectors'
import type { UrlObservationRecord } from './observation-timeline'
import { idsToSupersedeAsPresentDuplicates } from './dedupe-present-findings'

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
  const { data, error } = await q
  if (error) throw new Error(error.message)
  const ids = idsToSupersedeAsPresentDuplicates(
    (data ?? []).map((row) => ({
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
  const { error: updErr } = await db()
    .from('fix_strategies_findings')
    .update({ status: 'superseded', updated_at: new Date().toISOString() })
    .in('id', ids)
  if (updErr) throw new Error(updErr.message)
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
    sitemapInspection: row.sitemap_inspection ?? null,
    linkGraph: row.link_graph ?? null,
    startedAt: (row.started_at as string | null) ?? null,
    finishedAt: (row.finished_at as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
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
  }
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

export function createSupabaseFindingsStore(
  client?: SupabaseClient,
): FindingsStore {
  const db = () => client ?? createServiceRoleClient()

  return {
    async createRun({ siteId, userId, origin, detectOnly, trigger }) {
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
        })
        .select('*')
        .single()
      if (error || !data) throw new Error(error?.message ?? 'createRun failed')
      return mapRun(data as Record<string, unknown>)
    },

    async getRun(runId) {
      const { data, error } = await db()
        .from('fix_strategies_crawl_runs')
        .select('*')
        .eq('id', runId)
        .maybeSingle()
      if (error) throw new Error(error.message)
      return data ? mapRun(data as Record<string, unknown>) : null
    },

    async listRunsForSite(siteId) {
      const { data, error } = await db()
        .from('fix_strategies_crawl_runs')
        .select('*')
        .eq('site_id', siteId)
        .order('created_at', { ascending: false })
      if (error) throw new Error(error.message)
      return (data ?? []).map((r) => mapRun(r as Record<string, unknown>))
    },

    async listRunsForDetectOrigin(userId, detectOrigin) {
      const originNorm = detectOrigin.replace(/\/$/, '')
      const { data, error } = await db()
        .from('fix_strategies_crawl_runs')
        .select('*')
        .eq('user_id', userId)
        .eq('detect_only', true)
        .eq('detect_origin', originNorm)
        .order('created_at', { ascending: false })
      if (error) throw new Error(error.message)
      return (data ?? []).map((r) => mapRun(r as Record<string, unknown>))
    },

    async updateRun(runId, patch) {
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
      if (patch.coverageNotes != null) row.coverage_notes = patch.coverageNotes
      if (patch.isPartial != null) row.is_partial = patch.isPartial
      if (patch.errorDetail !== undefined) row.error_detail = patch.errorDetail
      if (patch.postCrawlPhase !== undefined)
        row.post_crawl_phase = patch.postCrawlPhase
      if (patch.postCrawlCursor !== undefined)
        row.post_crawl_cursor = patch.postCrawlCursor
      if (patch.sitemapInspection !== undefined)
        row.sitemap_inspection = patch.sitemapInspection
      if (patch.linkGraph !== undefined) row.link_graph = patch.linkGraph
      if (patch.startedAt !== undefined) row.started_at = patch.startedAt
      if (patch.finishedAt !== undefined) row.finished_at = patch.finishedAt

      const { data, error } = await db()
        .from('fix_strategies_crawl_runs')
        .update(row)
        .eq('id', runId)
        .select('*')
        .single()
      if (error || !data) throw new Error(error?.message ?? 'updateRun failed')
      return mapRun(data as Record<string, unknown>)
    },

    async enqueueUrls(runId, urls) {
      if (urls.length === 0) return
      const rows = urls.map((url) => ({
        run_id: runId,
        url,
        status: 'queued',
      }))
      const { error } = await db()
        .from('fix_strategies_crawl_url_jobs')
        .upsert(rows, { onConflict: 'run_id,url', ignoreDuplicates: true })
      if (error) throw new Error(error.message)
    },

    async enqueueUrlsReturningNew(runId, urls) {
      if (urls.length === 0) return 0
      const before = await this.countJobsByStatus(runId)
      const beforeTotal = Object.values(before).reduce((a, b) => a + b, 0)
      await this.enqueueUrls(runId, urls)
      const after = await this.countJobsByStatus(runId)
      const afterTotal = Object.values(after).reduce((a, b) => a + b, 0)
      return Math.max(0, afterTotal - beforeTotal)
    },

    async claimUrlChunk(runId, limit) {
      const { data: queued, error } = await db()
        .from('fix_strategies_crawl_url_jobs')
        .select('*')
        .eq('run_id', runId)
        .eq('status', 'queued')
        .order('created_at', { ascending: true })
        .limit(limit)
      if (error) throw new Error(error.message)
      const jobs = queued ?? []
      if (jobs.length === 0) return []

      const ids = jobs.map((j) => j.id as string)
      const { error: updErr } = await db()
        .from('fix_strategies_crawl_url_jobs')
        .update({ status: 'running' })
        .in('id', ids)
      if (updErr) throw new Error(updErr.message)

      return jobs.map((j) =>
        mapJob({ ...(j as Record<string, unknown>), status: 'running' }),
      )
    },

    async requeueOrphanedRunningJobs(runId) {
      const { data, error } = await db()
        .from('fix_strategies_crawl_url_jobs')
        .update({ status: 'queued' })
        .eq('run_id', runId)
        .eq('status', 'running')
        .select('id')
      if (error) throw new Error(error.message)
      return (data ?? []).length
    },

    async updateUrlJob(jobId, patch) {
      const row: Record<string, unknown> = {}
      if (patch.status != null) row.status = patch.status
      if (patch.httpStatus !== undefined) row.http_status = patch.httpStatus
      if (patch.finalUrl !== undefined) row.final_url = patch.finalUrl
      if (patch.streamComplete !== undefined)
        row.stream_complete = patch.streamComplete
      if (patch.clientOnly != null) row.client_only = patch.clientOnly
      if (patch.crawlerCausedBackoff != null)
        row.crawler_caused_backoff = patch.crawlerCausedBackoff
      if (patch.errorDetail !== undefined) row.error_detail = patch.errorDetail
      if (patch.html !== undefined) row.body_html = patch.html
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
      const { data, error } = await db()
        .from('fix_strategies_crawl_url_jobs')
        .select('*')
        .eq('run_id', runId)
      if (error) throw new Error(error.message)
      return (data ?? []).map((j) => mapJob(j as Record<string, unknown>))
    },

    async countJobsByStatus(runId) {
      const counts: Record<CrawlUrlJobStatus, number> = {
        queued: 0,
        running: 0,
        crawled: 0,
        failed: 0,
        client_only: 0,
        skipped: 0,
      }
      const { data, error } = await db()
        .from('fix_strategies_crawl_url_jobs')
        .select('status')
        .eq('run_id', runId)
      if (error) throw new Error(error.message)
      for (const row of data ?? []) {
        const s = row.status as CrawlUrlJobStatus
        if (s in counts) counts[s]++
      }
      return counts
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
      for (const f of findings) {
        let existingQuery = db()
          .from('fix_strategies_findings')
          .select(
            'id, first_seen_run_id, first_seen_at, status, fixed_at, post_fix_status, regression_observed_at, rollup_key, accepted_at, accepted_by, accepted_fingerprint',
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
              'id, first_seen_run_id, first_seen_at, status, fixed_at, post_fix_status, regression_observed_at, rollup_key, accepted_at, accepted_by, accepted_fingerprint',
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
          const becomingRegressed = existing.status === 'resolved'
          const reappearedAfterVerified =
            existing.post_fix_status === 'verified' ||
            (becomingRegressed && existing.fixed_at != null)
          const patch: Record<string, unknown> = {
            kind: f.kind,
            bucket: f.bucket,
            verdict: f.verdict,
            severity: f.severity,
            declaration_site: f.declarationSite,
            affected_url_count: f.affectedUrlCount,
            page_url: f.pageUrl,
            detail: f.detail,
            auto_fixable: f.autoFixable,
            report_only: f.reportOnly,
            surface_class: f.surfaceClass,
            proposed_diff: f.proposedDiff,
            evidence_values: f.evidenceValues,
            source_rows: f.sourceRows,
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
              declaration_site: f.declarationSite,
              affected_url_count: f.affectedUrlCount,
              page_url: f.pageUrl,
              detail: f.detail,
              auto_fixable: f.autoFixable,
              report_only: f.reportOnly,
              surface_class: f.surfaceClass,
              proposed_diff: f.proposedDiff,
              evidence_values: f.evidenceValues,
              source_rows: f.sourceRows,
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
        const { data: topicRows } = await topicQuery
        const topicToFindingId = new Map<string, string>()
        for (const row of topicRows ?? []) {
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
          detail: e.detail,
          page_url: e.pageUrl || null,
        }))
        for (const chunk of chunkArray(evidenceRows, 200)) {
          const { error: evErr } = await db()
            .from('fix_strategies_finding_evidence')
            .insert(chunk)
          if (evErr) throw new Error(evErr.message)
        }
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
      assessedPageUrls,
      fullCoverage,
    }) {
      const originNorm = detectOrigin?.replace(/\/$/, '') ?? null
      const assessed = new Set(
        assessedPageUrls.map((u) => normalizeAssessedPageUrl(u)),
      )
      const now = new Date().toISOString()

      // Fetch candidates then filter in-process — pageUrl membership cannot
      // be expressed cleanly as a single PostgREST filter over normalized URLs.
      let q = db()
        .from('fix_strategies_findings')
        .select('id, page_url, last_seen_run_id, status, bucket')
        .neq('bucket', 'internal')
        .neq('status', 'resolved')
        .neq('status', 'superseded')
        .neq('last_seen_run_id', runId)
      q = siteId
        ? q.eq('site_id', siteId)
        : q.is('site_id', null).eq('user_id', userId).eq('detect_origin', originNorm)
      const { data: candidates, error } = await q
      if (error) throw new Error(error.message)

      const toResolve: string[] = []
      for (const row of candidates ?? []) {
        const page = (row.page_url as string | null)?.trim() || ''
        if (page) {
          if (!assessed.has(normalizeAssessedPageUrl(page))) continue
        } else if (!fullCoverage) {
          continue
        }
        toResolve.push(String(row.id))
      }
      if (toResolve.length === 0) return { resolvedCount: 0 }

      const { data, error: updErr } = await db()
        .from('fix_strategies_findings')
        .update({ status: 'resolved', resolved_at: now, updated_at: now })
        .in('id', toResolve)
        .select('id')
      if (updErr) throw new Error(updErr.message)
      return { resolvedCount: (data ?? []).length }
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
        payload: e,
      }))
      const { error } = await db().from('fix_strategies_run_emits').insert(rows)
      if (error) throw new Error(error.message)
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
      // PostgREST defaults to max 1000 rows — autodun-sized crawls emit
      // 1500+ rows and previously truncated full_snapshot topics (43/related).
      //
      // Order MUST be total. One batch insert gives every row the same
      // created_at (run f0f217 on 2026-11-09: 2,120 emits, 21 distinct
      // timestamps, one tie of 1,876 rows). Ordering by created_at alone let
      // Postgres return ties in a different order for each range() page, so
      // rows near a page boundary were read twice or skipped. A skipped emit
      // meant its finding was not observed, was resolved, and "regressed" on
      // the next crawl (13 flapping findings on autodun.com). `id` breaks ties.
      const pageSize = 1000
      const out: DetectorEmit[] = []
      for (let from = 0; ; from += pageSize) {
        const to = from + pageSize - 1
        const { data, error } = await db()
          .from('fix_strategies_run_emits')
          .select('payload')
          .eq('run_id', runId)
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to)
        if (error) throw new Error(error.message)
        const chunk = data ?? []
        for (const r of chunk) out.push(r.payload as DetectorEmit)
        if (chunk.length < pageSize) break
      }
      return out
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
            url: input.url,
            final_url: input.finalUrl,
            http_status: input.httpStatus,
            redirect_hops: input.redirectHops,
            retry_after: input.retryAfter,
            duration_ms: input.durationMs,
            observed_at: input.observedAt ?? new Date().toISOString(),
          },
          { onConflict: 'run_id,url' },
        )
      if (error) throw new Error(error.message)
    },

    async listUrlObservations({ siteId, detectOrigin, userId, url }) {
      let q = db()
        .from('fix_strategies_url_observations')
        .select('*')
        .eq('url', url)
        .order('observed_at', { ascending: true })
      if (siteId) {
        q = q.eq('site_id', siteId)
      } else if (detectOrigin) {
        q = q
          .is('site_id', null)
          .eq('detect_origin', detectOrigin.replace(/\/$/, ''))
        if (userId) q = q.eq('user_id', userId)
      } else {
        return []
      }
      const { data, error } = await q
      if (error) throw new Error(error.message)
      return (data ?? []).map(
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
      let q = db()
        .from('fix_strategies_findings')
        .select('*')
        .neq('bucket', 'internal')
        .neq('status', 'superseded')
        .order('last_seen_at', { ascending: false })
      if (siteId) {
        q = q.eq('site_id', siteId)
      } else if (detectOrigin) {
        q = q
          .is('site_id', null)
          .eq('detect_origin', detectOrigin.replace(/\/$/, ''))
        if (userId) q = q.eq('user_id', userId)
      } else {
        return []
      }
      if (!includeInformational) {
        q = q.eq('bucket', 'actionable')
      } else {
        q = q.in('bucket', ['actionable', 'informational'])
      }
      const { data, error } = await q
      if (error) throw new Error(error.message)
      return (data ?? []).map((r) => mapFinding(r as Record<string, unknown>))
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
      const { data, error } = await db()
        .from('fix_strategies_finding_evidence')
        .select('*')
        .eq('finding_id', findingId)
        .order('created_at', { ascending: true })
      if (error) throw new Error(error.message)
      return (data ?? []).map((r) => mapEvidence(r as Record<string, unknown>))
    },

    async listEvidenceForFindingIds(findingIds) {
      if (findingIds.length === 0) return []
      const out: ReturnType<typeof mapEvidence>[] = []
      const CHUNK = 100
      for (let i = 0; i < findingIds.length; i += CHUNK) {
        const chunk = findingIds.slice(i, i + CHUNK)
        const { data, error } = await db()
          .from('fix_strategies_finding_evidence')
          .select('*')
          .in('finding_id', chunk)
          .order('created_at', { ascending: true })
        if (error) throw new Error(error.message)
        for (const r of data ?? []) {
          out.push(mapEvidence(r as Record<string, unknown>))
        }
      }
      return out
    },

    async counts({ siteId, detectOrigin, userId }) {
      let q = db().from('fix_strategies_findings').select('bucket, status')
      if (siteId) {
        q = q.eq('site_id', siteId)
      } else if (detectOrigin) {
        q = q
          .is('site_id', null)
          .eq('detect_origin', detectOrigin.replace(/\/$/, ''))
        if (userId) q = q.eq('user_id', userId)
      } else {
        return { actionable: 0, informational: 0, internal: 0 }
      }
      const { data, error } = await q
      if (error) throw new Error(error.message)
      let actionable = 0
      let informational = 0
      let internal = 0
      for (const row of data ?? []) {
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
