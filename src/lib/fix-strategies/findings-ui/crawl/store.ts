/**
 * Findings + crawl-run persistence.
 * In-memory store for tests / live verification without Supabase;
 * Supabase adapter when SERVICE_ROLE is configured.
 */

import { randomUUID } from 'node:crypto'
import type {
  CoverageNote,
  CrawlJobSummary,
  CrawlRunRecord,
  CrawlRunStatus,
  CrawlUrlJob,
  CrawlUrlJobStatus,
  FindingStatus,
  PersistedEvidenceRow,
  PersistedFindingRow,
  PostFixStatus,
  PendingDiscovery,
} from './constants'
import { CRAWL_MAX_JOB_ATTEMPTS, CRAWL_URL_CHUNK_SIZE } from './constants'
import type { RolledPersistCandidate, DetectorEmit } from './run-detectors'
import type { UrlObservationRecord } from './observation-timeline'
import {
  createSupabaseFindingsStore,
  supabaseFindingsStoreAvailable,
} from './supabase-store'
import {
  idsToSupersedeAsPresentDuplicates,
  logicalPresentFindingKey,
} from './dedupe-present-findings'
import { findingAcceptanceFingerprint } from '../acceptance-fingerprint'
import { pageStatusKey } from '../page-status'
import type { PageDigest } from './page-digest'
import { decideFindingResolution, linkTargetForResolution } from './resolution'

export type FindingsStore = {
  /** Which persistence backs this store (inline drains lease only on Supabase). */
  backend?: 'supabase' | 'memory'
  createRun(input: {
    siteId: string | null
    userId: string
    origin: string
    /** Public-URL detection; no connected_sites row. */
    detectOnly?: boolean
    /** Change Monitoring weekly cron vs owner/API start. */
    trigger?: 'manual' | 'scheduled'
    /** The first tick finds the pages, not the caller. */
    pendingDiscovery?: PendingDiscovery | null
  }): Promise<CrawlRunRecord>
  /**
   * The run WITHOUT its large JSON (link_graph, sitemap_inspection): those
   * are megabytes on a real shop and were re-read on every call. Load them
   * with getRunLargeJson only where a step needs them.
   */
  getRun(runId: string): Promise<CrawlRunRecord | null>
  getRunLargeJson(runId: string): Promise<{ sitemapInspection: unknown | null; linkGraph: unknown | null }>
  /** Newest first, light columns, bounded (default RUN_LIST_LIMIT). */
  listRunsForSite(siteId: string, opts?: { limit?: number }): Promise<CrawlRunRecord[]>
  listRunsForDetectOrigin(
    userId: string,
    detectOrigin: string,
    opts?: { limit?: number },
  ): Promise<CrawlRunRecord[]>
  /**
   * Failed runs (last 7 days) whose pages were checked but that are not yet
   * "Complete with errors" — the heartbeat recovery sweep.
   */
  listRecoverableFailedRuns(limit: number): Promise<CrawlRunRecord[]>
  /** Clear stored page HTML of a finished run (batched). Returns rows cleared. */
  clearRunBodies(runId: string): Promise<number>
  /** Replace every internal ("left alone") emit of a run with `emits`. */
  replaceInternalRunEmits(runId: string, emits: DetectorEmit[]): Promise<void>
  /**
   * Delete the run's per-edge link rows (no reader; the run's link graph
   * JSON keeps the same graph). Returns rows deleted.
   */
  deleteRunLinkEdges(runId: string): Promise<number>
  /** Queued/running runs only (light) — start guard, abandon sweep. */
  listActiveRuns(scope: RunScope): Promise<CrawlRunRecord[]>
  /**
   * Audit page: the latest run (LIMIT 1) and the most recent finished runs
   * (LIMIT AUDIT_TERMINAL_RUNS) for "what changed" — two bounded indexed
   * reads, light columns. Never the run history.
   */
  latestRunsForAudit(scope: RunScope): Promise<{
    latest: CrawlRunRecord | null
    recentTerminals: CrawlRunRecord[]
  }>
  updateRun(
    runId: string,
    patch: Partial<CrawlRunRecord>,
  ): Promise<CrawlRunRecord>
  /**
   * Same as updateRun, but only while the run is still queued/running
   * (compare-and-set). Returns null when the run was finished or stopped
   * meanwhile — the tick must then stop instead of writing `running` back.
   */
  updateActiveRun(
    runId: string,
    patch: Partial<CrawlRunRecord>,
  ): Promise<CrawlRunRecord | null>
  /** Flip a batch's jobs from running → crawled once its detectors finished. */
  markJobsCrawled(jobIds: string[]): Promise<number>
  /** Pages fetched but not fully checked (failed with detector_failed). */
  countDetectorFailed(runId: string): Promise<number>
  enqueueUrls(runId: string, urls: string[]): Promise<void>
  /** How many newly enqueued (not already present). */
  enqueueUrlsReturningNew(
    runId: string,
    urls: string[],
  ): Promise<number>
  claimUrlChunk(
    runId: string,
    limit: number,
  ): Promise<CrawlUrlJob[]>
  /**
   * Re-queue jobs left in `running` after a killed/crashed tick. Without this,
   * `done` (queued===0 && running===0) can never become true and the run
   * stays status=running with finished_at=null forever.
   */
  requeueOrphanedRunningJobs(runId: string): Promise<number>
  updateUrlJob(
    jobId: string,
    patch: Partial<CrawlUrlJob>,
  ): Promise<void>
  /** Every job with its body (keyset-paged; post-crawl whole-site phases). */
  listJobsForRun(runId: string): Promise<CrawlUrlJob[]>
  /**
   * Page HTML for post-crawl checks, by job id, in small parallel batches
   * (never one statement over megabytes of HTML).
   */
  listJobBodies(runId: string, jobIds: string[]): Promise<Map<string, string | null>>
  /** What the site-wide checks read of each page, by job id (see page-digest.ts). */
  listJobDigests(runId: string, jobIds: string[]): Promise<Map<string, PageDigest>>
  /** Every job without its body (keyset-paged; resolution, 5xx history, progress). */
  listJobSummariesForRun(runId: string): Promise<CrawlJobSummary[]>
  /** HTTP status this crawl got for these URLs, by pageStatusKey; read from the page list, which outlives the page HTML. */
  pageStatuses(runId: string, urls: string[]): Promise<Map<string, number>>
  countJobsByStatus(
    runId: string,
  ): Promise<Record<CrawlUrlJobStatus, number>>
  upsertFindings(input: {
    siteId: string | null
    detectOrigin?: string | null
    userId: string
    runId: string
    findings: RolledPersistCandidate[]
    internalEvidence: DetectorEmit[]
  }): Promise<void>
  /**
   * Phase 4 resolution rule (resolution.ts). For each open/regressed finding
   * in this scope that `runId` did not re-observe: resolved only when this
   * finished run re-fetched the finding's evidence source successfully
   * (page 2xx — rendered when needed — robots.txt, a sitemap, or a complete
   * run for site-level findings). Every other one is marked not_rechecked
   * and keeps its status. Call once the run is `complete` or `partial`.
   */
  resolveAbsentFindings(input: {
    siteId: string | null
    detectOrigin?: string | null
    userId: string
    runId: string
    crawlStatus: 'complete' | 'partial'
    jobs: CrawlJobSummary[]
    sitemapInspection?: unknown
  }): Promise<{ resolvedCount: number; notRecheckedCount: number }>
  /**
   * Stamp SEORANKO-fix timestamps on an existing finding (same row / lifecycle).
   * Called after customer PR merge + verify — not a parallel status machine.
   */
  recordSeorankoFix(input: {
    findingId: string
    fixedAt: string
    verificationAt: string | null
    postFixStatus: Exclude<PostFixStatus, 'regressed'>
  }): Promise<void>
  /** Stage page-level detector emits for a run (re-rolled on each tick). */
  appendRunEmits(runId: string, emits: DetectorEmit[]): Promise<void>
  /** Drop emits for a topic then append replacements (full-run recompute). */
  replaceRunEmitsForTopic(
    runId: string,
    topicId: string,
    emits: DetectorEmit[],
  ): Promise<void>
  listRunEmits(runId: string): Promise<DetectorEmit[]>
  clearRunEvidence(runId: string): Promise<void>
  /** Change Monitoring 3.1 — append one URL observation for a finished job. */
  appendUrlObservation(input: {
    runId: string
    siteId: string | null
    detectOrigin?: string | null
    userId: string
    url: string
    finalUrl: string | null
    httpStatus: number | null
    redirectHops: string[]
    retryAfter: string | null
    durationMs: number | null
    observedAt?: string
  }): Promise<void>
  listUrlObservations(input: {
    siteId?: string | null
    detectOrigin?: string | null
    userId?: string
    url: string
  }): Promise<UrlObservationRecord[]>
  listFindings(input: {
    siteId?: string | null
    detectOrigin?: string | null
    userId?: string
    includeInformational: boolean
  }): Promise<PersistedFindingRow[]>
  getFinding(id: string): Promise<PersistedFindingRow | null>
  listEvidenceForFinding(findingId: string): Promise<PersistedEvidenceRow[]>
  /** "Left alone" rows of a crawl that belong to no finding, for these topics. */
  listUnattachedEvidence(runId: string, topicIds: string[]): Promise<PersistedEvidenceRow[]>
  /** Batch evidence for list views — avoids N+1 after a crawl. */
  listEvidenceForFindingIds(findingIds: string[]): Promise<PersistedEvidenceRow[]>
  /**
   * Persist resolveSourceFile result (path + blob SHA or unresolved reason).
   * Also updates autoFixable / surfaceClass when provided.
   */
  updateFindingSourceResolution(input: {
    findingId: string
    sourcePath: string | null
    sourceBlobSha: string | null
    sourceResolvedAt: string | null
    sourceUnresolvedReason: string | null
    autoFixable?: boolean
    surfaceClass?: string
    evidenceValues?: Record<string, unknown> | null
    verdict?: string
  }): Promise<void>
  /**
   * Mark / un-mark a human-review finding as OK (Needs you ↔ Reviewed).
   * Fingerprint pins the observation; a later upsert with a different
   * fingerprint clears acceptance automatically.
   */
  setFindingAccepted(input: {
    findingId: string
    accepted: boolean
    userId: string
  }): Promise<PersistedFindingRow | null>
  /**
   * Store a live re-check result on the finding (evidenceValues.liveRecheck).
   * Display only: the next crawl's upsert replaces it and decides resolution.
   */
  setFindingLiveRecheck(findingId: string, liveRecheck: Record<string, unknown>): Promise<void>
  counts(input: {
    siteId?: string | null
    detectOrigin?: string | null
    userId?: string
  }): Promise<{
    actionable: number
    informational: number
    internal: number
  }>
}

/** Page list rows → status per requested URL (its own row first, else the page a redirect ended on). */
export function statusesByKey(
  urls: string[],
  jobs: Array<Pick<CrawlUrlJob, 'url' | 'finalUrl' | 'httpStatus'>>,
): Map<string, number> {
  const wanted = new Set(urls.map(pageStatusKey))
  const out = new Map<string, number>()
  for (const at of ['finalUrl', 'url'] as const) {
    for (const j of jobs) {
      const key = j[at] ? pageStatusKey(j[at]!) : null
      if (key && wanted.has(key) && j.httpStatus) out.set(key, j.httpStatus)
    }
  }
  return out
}

type MemState = {
  runs: Map<string, CrawlRunRecord>
  jobs: Map<string, CrawlUrlJob>
  findings: Map<string, PersistedFindingRow>
  observations: Set<string>
  evidence: PersistedEvidenceRow[]
  runEmits: Map<string, DetectorEmit[]>
  urlObservations: UrlObservationRecord[]
}

const g = globalThis as unknown as { __fsFindingsStore?: MemState }

/** Process-wide default store. Prefer Supabase when SERVICE_ROLE is set. */
let activeStore: FindingsStore | null = null
let preferMemory = false

function state(): MemState {
  if (!g.__fsFindingsStore) {
    g.__fsFindingsStore = {
      runs: new Map(),
      jobs: new Map(),
      findings: new Map(),
      observations: new Set(),
      evidence: [],
      runEmits: new Map(),
      urlObservations: [],
    }
  }
  return g.__fsFindingsStore
}

export function resetMemoryFindingsStore(): void {
  g.__fsFindingsStore = {
    runs: new Map(),
    jobs: new Map(),
    findings: new Map(),
    observations: new Set(),
    evidence: [],
    runEmits: new Map(),
    urlObservations: [],
  }
  activeStore = null
}

function findingKey(
  scope: string,
  topicId: string,
  rollupKey: string,
): string {
  return `${scope}::${topicId}::${rollupKey}`
}

function scopeKey(input: {
  siteId: string | null
  detectOrigin?: string | null
}): string {
  if (input.siteId) return input.siteId
  return `detect:${input.detectOrigin ?? ''}`
}

/** Normalize page URLs for assessed-set membership (resolution scope). */
export function normalizeAssessedPageUrl(raw: string): string {
  try {
    const u = new URL(raw)
    u.hash = ''
    let path = u.pathname
    if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1)
    return `${u.origin}${path}${u.search}`
  } catch {
    return raw.replace(/\/$/, '')
  }
}

/** Which runs a list covers: a connected site, or a detect-only origin. */
export type RunScope =
  | { siteId: string }
  | { userId: string; detectOrigin: string }

/** Upper bound on any run-history list (request paths never read it all). */
export const RUN_LIST_LIMIT = 50

/** Finished runs the Audit page considers for "since last crawl". */
export const AUDIT_TERMINAL_RUNS = 10

function memoryRunsInScope(scope: RunScope): CrawlRunRecord[] {
  return Array.from(state().runs.values())
    .filter((r) =>
      'siteId' in scope
        ? r.siteId === scope.siteId
        : r.userId === scope.userId && r.detectOnly && r.detectOrigin === scope.detectOrigin.replace(/\/$/, ''),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function createMemoryFindingsStore(): FindingsStore {
  return {
    backend: 'memory',
    async createRun({ siteId, userId, origin, detectOnly, trigger, pendingDiscovery }) {
      const now = new Date().toISOString()
      const originNorm = origin.replace(/\/$/, '')
      const run: CrawlRunRecord = {
        id: randomUUID(),
        siteId: siteId ?? null,
        detectOnly: detectOnly === true,
        detectOrigin: detectOnly ? originNorm : null,
        userId,
        origin: originNorm,
        trigger: trigger === 'scheduled' ? 'scheduled' : 'manual',
        status: 'queued',
        chunkSize: CRAWL_URL_CHUNK_SIZE,
        urlsFound: 0,
        urlsDiscovered: 0,
        urlsCrawled: 0,
        urlsFailed: 0,
        urlsClientOnly: 0,
        urlsSkippedOffHost: 0,
        urlCap: null,
        pagesRendered: 0,
        pagesRenderFailed: 0,
        totalRenderTimeMs: 0,
        discoverySeeds: null,
        coverageNotes: [],
        isPartial: false,
        errorDetail: null,
        postCrawlPhase: null,
        postCrawlCursor: null,
        sitemapInspection: null,
        linkGraph: null,
        startedAt: null,
        finishedAt: null,
        pendingDiscovery: pendingDiscovery ?? null,
        createdAt: now,
        updatedAt: now,
      }
      state().runs.set(run.id, run)
      return run
    },

    async getRun(runId) {
      return state().runs.get(runId) ?? null
    },

    async getRunLargeJson(runId) {
      const r = state().runs.get(runId)
      return { sitemapInspection: r?.sitemapInspection ?? null, linkGraph: r?.linkGraph ?? null }
    },

    async listRunsForSite(siteId, opts) {
      return Array.from(state().runs.values())
        .filter((r) => r.siteId === siteId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, opts?.limit ?? RUN_LIST_LIMIT)
    },

    async listRunsForDetectOrigin(userId, detectOrigin, opts) {
      const originNorm = detectOrigin.replace(/\/$/, '')
      return Array.from(state().runs.values())
        .filter(
          (r) =>
            r.userId === userId &&
            r.detectOnly &&
            r.detectOrigin === originNorm,
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, opts?.limit ?? RUN_LIST_LIMIT)
    },

    async listRecoverableFailedRuns(limit) {
      const weekAgo = Date.now() - 7 * 86_400_000
      return Array.from(state().runs.values())
        .filter(
          (r) =>
            r.status === 'failed' &&
            r.urlsCrawled > 0 &&
            Date.parse(r.createdAt) >= weekAgo &&
            !String(r.partialReason ?? '').startsWith('Complete with errors'),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit)
    },

    async replaceInternalRunEmits(runId, emits) {
      const cur = state().runEmits.get(runId) ?? []
      state().runEmits.set(runId, cur.filter((e) => e.bucket !== 'internal').concat(emits))
    },

    async deleteRunLinkEdges() {
      return 0
    },

    async clearRunBodies(runId) {
      let n = 0
      for (const j of state().jobs.values()) {
        if (j.runId === runId && (j.html != null || j.digest != null)) {
          j.html = null
          j.digest = null
          n++
        }
      }
      return n
    },

    async listActiveRuns(scope) {
      return memoryRunsInScope(scope).filter((r) => r.status === 'queued' || r.status === 'running')
    },

    async latestRunsForAudit(scope) {
      const runs = memoryRunsInScope(scope)
      return {
        latest: runs[0] ?? null,
        recentTerminals: runs
          .filter((r) => r.status === 'complete' || r.status === 'partial')
          .slice(0, AUDIT_TERMINAL_RUNS),
      }
    },

    async updateActiveRun(runId, patch) {
      const cur = state().runs.get(runId)
      if (!cur || (cur.status !== 'queued' && cur.status !== 'running')) return null
      return this.updateRun(runId, patch)
    },

    async updateRun(runId, patch) {
      const cur = state().runs.get(runId)
      if (!cur) throw new Error(`run not found: ${runId}`)
      const next = {
        ...cur,
        ...patch,
        updatedAt: new Date().toISOString(),
      }
      state().runs.set(runId, next)
      return next
    },

    async enqueueUrls(runId, urls) {
      for (const url of urls) {
        const id = randomUUID()
        const job: CrawlUrlJob = {
          id,
          runId,
          url,
          status: 'queued',
          httpStatus: null,
          finalUrl: null,
          streamComplete: null,
          clientOnly: false,
          crawlerCausedBackoff: false,
          errorDetail: null,
          html: null,
          renderMode: null,
          rawHtmlHash: null,
          renderedHtmlHash: null,
          processedAt: null,
        }
        // De-dupe by run+url
        const exists = Array.from(state().jobs.values()).some(
          (j) => j.runId === runId && j.url === url,
        )
        if (!exists) state().jobs.set(id, job)
      }
    },

    async enqueueUrlsReturningNew(runId, urls) {
      let added = 0
      for (const url of urls) {
        const exists = Array.from(state().jobs.values()).some(
          (j) => j.runId === runId && j.url === url,
        )
        if (exists) continue
        const id = randomUUID()
        state().jobs.set(id, {
          id,
          runId,
          url,
          status: 'queued',
          httpStatus: null,
          finalUrl: null,
          streamComplete: null,
          clientOnly: false,
          crawlerCausedBackoff: false,
          errorDetail: null,
          html: null,
          renderMode: null,
          rawHtmlHash: null,
          renderedHtmlHash: null,
          processedAt: null,
        })
        added++
      }
      return added
    },

    async claimUrlChunk(runId, limit) {
      const queued = Array.from(state().jobs.values())
        .filter((j) => j.runId === runId && j.status === 'queued')
        .slice(0, limit)
      for (const j of queued) {
        j.status = 'running'
        j.attemptCount = (j.attemptCount ?? 0) + 1
        state().jobs.set(j.id, j)
      }
      return queued.map((j) => ({ ...j }))
    },

    async requeueOrphanedRunningJobs(runId) {
      let n = 0
      for (const j of state().jobs.values()) {
        if (j.runId !== runId || j.status !== 'running') continue
        if ((j.attemptCount ?? 0) >= CRAWL_MAX_JOB_ATTEMPTS) {
          j.status = 'failed'
          j.html = null
          j.errorDetail = `detector_failed: tick ended before detectors finished (${j.attemptCount} attempts)`
          j.processedAt = new Date().toISOString()
        } else {
          j.status = 'queued'
          n++
        }
        state().jobs.set(j.id, j)
      }
      return n
    },

    async countDetectorFailed(runId) {
      let n = 0
      for (const j of state().jobs.values()) {
        if (j.runId === runId && j.status === 'failed' && (j.errorDetail ?? '').startsWith('detector_failed')) n++
      }
      return n
    },

    async markJobsCrawled(jobIds) {
      let n = 0
      const now = new Date().toISOString()
      for (const id of jobIds) {
        const j = state().jobs.get(id)
        if (!j || j.status !== 'running') continue
        j.status = 'crawled'
        j.processedAt = now
        n++
      }
      return n
    },

    async updateUrlJob(jobId, patch) {
      const cur = state().jobs.get(jobId)
      if (!cur) return
      const processedAt =
        patch.status === 'crawled' || patch.status === 'failed' || patch.status === 'client_only'
          ? new Date().toISOString()
          : cur.processedAt
      state().jobs.set(jobId, { ...cur, ...patch, processedAt })
    },

    async listJobsForRun(runId) {
      return Array.from(state().jobs.values()).filter((j) => j.runId === runId)
    },

    async listJobBodies(runId, jobIds) {
      const out = new Map<string, string | null>()
      for (const id of jobIds) {
        const j = state().jobs.get(id)
        if (j && j.runId === runId) out.set(id, j.html ?? null)
      }
      return out
    },

    async listJobDigests(runId, jobIds) {
      const out = new Map<string, PageDigest>()
      for (const id of jobIds) {
        const j = state().jobs.get(id)
        if (j?.runId === runId && j.digest) out.set(id, j.digest)
      }
      return out
    },

    async listJobSummariesForRun(runId) {
      return Array.from(state().jobs.values())
        .filter((j) => j.runId === runId)
        .map(({ html: _html, digest: _digest, ...rest }) => {
          void _html
          void _digest
          return rest
        })
    },

    async pageStatuses(runId, urls) {
      return statusesByKey(
        urls,
        Array.from(state().jobs.values()).filter((j) => j.runId === runId),
      )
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
      for (const j of state().jobs.values()) {
        if (j.runId === runId) counts[j.status]++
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
      const scope = scopeKey({ siteId, detectOrigin: originNorm })
      for (const f of findings) {
        const key = findingKey(scope, f.topicId, f.rollupKey)
        let existing = state().findings.get(key)
        let existingMapKey = existing ? key : null
        // Rollup-key drift must not create a second row for the same
        // topic+verdict+page — update the logical match instead.
        if (!existing) {
          const logical = logicalPresentFindingKey({
            topicId: f.topicId,
            verdict: f.verdict,
            pageUrl: f.pageUrl,
          })
          let best: { row: PersistedFindingRow; mapKey: string } | null = null
          for (const [mapKey, row] of state().findings) {
            if (row.status === 'superseded') continue
            const sameScope =
              siteId != null
                ? row.siteId === siteId
                : row.siteId == null && row.detectOrigin === originNorm
            if (!sameScope || row.topicId !== f.topicId) continue
            if (
              logicalPresentFindingKey({
                topicId: row.topicId,
                verdict: row.verdict,
                pageUrl: row.pageUrl,
              }) !== logical
            ) {
              continue
            }
            if (
              !best ||
              row.firstSeenAt < best.row.firstSeenAt ||
              (row.firstSeenAt === best.row.firstSeenAt &&
                row.id < best.row.id)
            ) {
              best = { row, mapKey }
            }
          }
          if (best) {
            existing = best.row
            existingMapKey = best.mapKey
          }
        }
        if (existing && existingMapKey) {
          // A finding re-observed after being marked resolved is a
          // regression, not a plain re-detection — flag it, and keep
          // resolvedAt as the historical "last considered fixed" date
          // rather than clearing it.
          // Re-observed after resolved → regressed. Re-observed while still
          // regressed (or verified post-fix) also refreshes regression so
          // post_fix_status never stays "verified" on a live defect.
          // Phase 4: regressed only after a verified (evidence-backed)
          // resolution; a pre-Phase-4 resolution re-detected is open again.
          const wasResolved = existing.status === 'resolved'
          const becomingRegressed = wasResolved && existing.resolvedByRunId != null
          const reappearedAfterVerified =
            existing.postFixStatus === 'verified' ||
            (becomingRegressed && existing.fixedAt != null)
          const status: FindingStatus = becomingRegressed
            ? 'regressed'
            : wasResolved
              ? 'open'
              : existing.status
          const updated: PersistedFindingRow = {
            ...existing,
            kind: f.kind,
            bucket: f.bucket,
            verdict: f.verdict,
            detail: f.detail,
            severity: f.severity,
            affectedUrlCount: f.affectedUrlCount,
            pageUrl: f.pageUrl,
            declarationSite: f.declarationSite,
            autoFixable: f.autoFixable,
            reportOnly: f.reportOnly,
            surfaceClass: f.surfaceClass,
            proposedDiff: f.proposedDiff,
            evidenceValues: f.evidenceValues,
            sourceRows: f.sourceRows,
            rollupKey: f.rollupKey,
            // Clear stale resolution — resolve_sources re-fills after upsert.
            sourcePath: null,
            sourceBlobSha: null,
            sourceResolvedAt: null,
            sourceUnresolvedReason: null,
            detectOrigin: originNorm,
            lastSeenRunId: runId,
            lastSeenAt: now,
            lastRecheckRunId: runId,
            lastRecheckState: 'present',
            status,
            regressionObservedAt:
              becomingRegressed || reappearedAfterVerified
                ? (existing.regressionObservedAt ?? now)
                : existing.regressionObservedAt,
            postFixStatus: reappearedAfterVerified
              ? 'regressed'
              : existing.postFixStatus,
          }
          if (existing.acceptedAt) {
            const nextFp = findingAcceptanceFingerprint({
              detail: f.detail,
              pageUrl: f.pageUrl,
              evidenceValues: f.evidenceValues,
            })
            if (
              !existing.acceptedFingerprint ||
              existing.acceptedFingerprint !== nextFp
            ) {
              updated.acceptedAt = null
              updated.acceptedBy = null
              updated.acceptedFingerprint = null
            }
          }
          if (existingMapKey !== key) {
            state().findings.delete(existingMapKey)
          }
          state().findings.set(key, updated)
          state().observations.add(`${updated.id}::${runId}`)
        } else {
          const row: PersistedFindingRow = {
            id: randomUUID(),
            siteId: siteId ?? null,
            detectOrigin: originNorm,
            userId,
            topicId: f.topicId,
            kind: f.kind,
            bucket: f.bucket,
            verdict: f.verdict,
            severity: f.severity,
            rollupKey: f.rollupKey,
            declarationSite: f.declarationSite,
            affectedUrlCount: f.affectedUrlCount,
            pageUrl: f.pageUrl,
            detail: f.detail,
            autoFixable: f.autoFixable,
            reportOnly: f.reportOnly,
            surfaceClass: f.surfaceClass,
            proposedDiff: f.proposedDiff,
            evidenceValues: f.evidenceValues,
            sourceRows: f.sourceRows,
            sourcePath: null,
            sourceBlobSha: null,
            sourceResolvedAt: null,
            sourceUnresolvedReason: null,
            firstSeenRunId: runId,
            lastSeenRunId: runId,
            firstSeenAt: now,
            lastSeenAt: now,
            status: 'open',
            resolvedAt: null,
            fixedAt: null,
            verificationAt: null,
            postFixStatus: null,
            regressionObservedAt: null,
            acceptedAt: null,
            acceptedBy: null,
            acceptedFingerprint: null,
          }
          state().findings.set(key, row)
          state().observations.add(`${row.id}::${runId}`)
        }
      }

      // Collapse any remaining present duplicates for this scope.
      const present = [...state().findings.values()].filter((row) => {
        const sameScope =
          siteId != null
            ? row.siteId === siteId
            : row.siteId == null && row.detectOrigin === originNorm
        return sameScope
      })
      const supersedeIds = new Set(
        idsToSupersedeAsPresentDuplicates(
          present.map((row) => ({
            id: row.id,
            topicId: row.topicId,
            verdict: row.verdict,
            pageUrl: row.pageUrl,
            status: row.status,
            firstSeenAt: row.firstSeenAt,
            rollupKey: row.rollupKey,
          })),
        ),
      )
      if (supersedeIds.size > 0) {
        for (const [mapKey, row] of state().findings) {
          if (!supersedeIds.has(row.id)) continue
          state().findings.set(mapKey, { ...row, status: 'superseded' })
        }
      }

      for (const e of internalEvidence) {
        let findingId: string | null = null
        for (const f of state().findings.values()) {
          const sameScope =
            siteId != null
              ? f.siteId === siteId
              : f.siteId == null && f.detectOrigin === originNorm
          if (
            sameScope &&
            f.topicId === e.topicId &&
            (e.pageUrl === '' || f.pageUrl === e.pageUrl)
          ) {
            findingId = f.id
            break
          }
        }
        state().evidence.push({
          id: randomUUID(),
          findingId,
          runId,
          topicId: e.topicId,
          verdict: e.verdict,
          detail: e.detail,
          pageUrl: e.pageUrl || null,
        })
      }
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
      let resolvedCount = 0
      let notRecheckedCount = 0
      for (const f of state().findings.values()) {
        const sameScope = siteId
          ? f.siteId === siteId
          : f.siteId == null && f.detectOrigin === originNorm && f.userId === userId
        if (!sameScope) continue
        if (f.bucket === 'internal') continue
        if (f.status !== 'open' && f.status !== 'regressed') continue
        if (f.lastSeenRunId === runId) continue
        const d = decideFindingResolution({
          finding: {
            id: f.id,
            topicId: f.topicId,
            kind: f.kind,
            pageUrl: f.pageUrl?.trim() || null,
            targetUrl: linkTargetForResolution(f.kind, f.pageUrl?.trim() || null, f.evidenceValues),
          },
          runId,
          crawlStatus,
          jobs,
          sitemapInspection,
        })
        f.lastRecheckRunId = runId
        if (d.state === 'resolved') {
          f.status = 'resolved'
          f.resolvedAt = now
          f.resolvedByRunId = runId
          f.resolutionEvidence = d.evidence
          f.lastRecheckState = 'resolved'
          resolvedCount += 1
        } else {
          f.lastRecheckState = 'not_rechecked'
          notRecheckedCount += 1
        }
      }
      return { resolvedCount, notRecheckedCount }
    },

    async recordSeorankoFix({
      findingId,
      fixedAt,
      verificationAt,
      postFixStatus,
    }) {
      for (const f of state().findings.values()) {
        if (f.id !== findingId) continue
        f.fixedAt = fixedAt
        f.verificationAt = verificationAt
        f.postFixStatus = postFixStatus
        return
      }
    },

    async appendRunEmits(runId, emits) {
      const cur = state().runEmits.get(runId) ?? []
      state().runEmits.set(runId, cur.concat(emits))
    },

    async replaceRunEmitsForTopic(runId, topicId, emits) {
      const cur = state().runEmits.get(runId) ?? []
      state().runEmits.set(
        runId,
        cur.filter((e) => e.topicId !== topicId).concat(emits),
      )
    },

    async listRunEmits(runId) {
      return state().runEmits.get(runId) ?? []
    },

    async clearRunEvidence(runId) {
      state().evidence = state().evidence.filter((e) => e.runId !== runId)
    },

    async appendUrlObservation(input) {
      const originNorm = input.detectOrigin?.replace(/\/$/, '') ?? null
      const existing = state().urlObservations.findIndex(
        (o) => o.runId === input.runId && o.url === input.url,
      )
      const row: UrlObservationRecord = {
        id: existing >= 0 ? state().urlObservations[existing]!.id : randomUUID(),
        runId: input.runId,
        siteId: input.siteId ?? null,
        detectOrigin: originNorm,
        userId: input.userId,
        url: input.url,
        finalUrl: input.finalUrl,
        httpStatus: input.httpStatus,
        redirectHops: input.redirectHops,
        retryAfter: input.retryAfter,
        durationMs: input.durationMs,
        observedAt: input.observedAt ?? new Date().toISOString(),
      }
      if (existing >= 0) state().urlObservations[existing] = row
      else state().urlObservations.push(row)
    },

    async listUrlObservations({ siteId, detectOrigin, userId, url }) {
      const originNorm = detectOrigin?.replace(/\/$/, '') ?? null
      return state()
        .urlObservations.filter((o) => {
          if (o.url !== url) return false
          if (siteId) return o.siteId === siteId
          if (originNorm) {
            return (
              o.siteId == null &&
              o.detectOrigin === originNorm &&
              (userId == null || o.userId === userId)
            )
          }
          return false
        })
        .sort((a, b) => a.observedAt.localeCompare(b.observedAt))
    },

    async listFindings({
      siteId,
      detectOrigin,
      userId,
      includeInformational,
    }) {
      const originNorm = detectOrigin?.replace(/\/$/, '') ?? null
      return Array.from(state().findings.values())
        .filter((f) => {
          if (siteId) return f.siteId === siteId
          if (originNorm) {
            return (
              f.siteId == null &&
              f.detectOrigin === originNorm &&
              (userId == null || f.userId === userId)
            )
          }
          return false
        })
        .filter((f) => {
          if (f.status === 'superseded') return false
          if (f.bucket === 'internal') return false
          if (f.bucket === 'informational') return includeInformational
          return f.bucket === 'actionable'
        })
        .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
    },

    async getFinding(id) {
      for (const f of state().findings.values()) {
        if (f.id === id) return f
      }
      return null
    },

    async updateFindingSourceResolution(input) {
      for (const [key, f] of state().findings.entries()) {
        if (f.id !== input.findingId) continue
        state().findings.set(key, {
          ...f,
          sourcePath: input.sourcePath,
          sourceBlobSha: input.sourceBlobSha,
          sourceResolvedAt: input.sourceResolvedAt,
          sourceUnresolvedReason: input.sourceUnresolvedReason,
          autoFixable:
            input.autoFixable !== undefined ? input.autoFixable : f.autoFixable,
          surfaceClass:
            input.surfaceClass !== undefined ? input.surfaceClass : f.surfaceClass,
          evidenceValues:
            input.evidenceValues !== undefined
              ? input.evidenceValues
              : f.evidenceValues,
          verdict: input.verdict !== undefined ? input.verdict : f.verdict,
        })
        return
      }
    },

    async setFindingLiveRecheck(findingId, liveRecheck) {
      for (const [key, f] of state().findings.entries()) {
        if (f.id !== findingId) continue
        state().findings.set(key, { ...f, evidenceValues: { ...(f.evidenceValues ?? {}), liveRecheck } })
        return
      }
    },

    async setFindingAccepted(input) {
      for (const [key, f] of state().findings.entries()) {
        if (f.id !== input.findingId) continue
        if (!input.accepted) {
          const cleared: PersistedFindingRow = {
            ...f,
            acceptedAt: null,
            acceptedBy: null,
            acceptedFingerprint: null,
          }
          state().findings.set(key, cleared)
          return cleared
        }
        const fp = findingAcceptanceFingerprint({
          detail: f.detail,
          pageUrl: f.pageUrl,
          evidenceValues: f.evidenceValues,
        })
        const accepted: PersistedFindingRow = {
          ...f,
          acceptedAt: new Date().toISOString(),
          acceptedBy: input.userId,
          acceptedFingerprint: fp,
        }
        state().findings.set(key, accepted)
        return accepted
      }
      return null
    },

    async listEvidenceForFinding(findingId) {
      return state().evidence.filter((e) => e.findingId === findingId)
    },

    async listUnattachedEvidence(runId, topicIds) {
      return state().evidence.filter((e) => e.runId === runId && e.findingId == null && topicIds.includes(e.topicId))
    },

    async listEvidenceForFindingIds(findingIds) {
      if (findingIds.length === 0) return []
      const set = new Set(findingIds)
      return state().evidence.filter(
        (e) => e.findingId != null && set.has(e.findingId),
      )
    },

    async counts({ siteId, detectOrigin, userId }) {
      let actionable = 0
      let informational = 0
      let internal = 0
      const originNorm = detectOrigin?.replace(/\/$/, '') ?? null
      for (const f of state().findings.values()) {
        const match = siteId
          ? f.siteId === siteId
          : originNorm
            ? f.siteId == null &&
              f.detectOrigin === originNorm &&
              (userId == null || f.userId === userId)
            : false
        if (!match) continue
        // Resolved/superseded rows stay for history but do not count as open work.
        if (f.status === 'resolved' || f.status === 'superseded') continue
        if (f.bucket === 'actionable') actionable++
        else if (f.bucket === 'informational') informational++
        else internal++
      }
      const evidenceInternal = state().evidence.filter((e) => {
        const run = state().runs.get(e.runId)
        if (!run) return false
        if (siteId) return run.siteId === siteId
        if (originNorm) {
          return (
            run.detectOnly &&
            run.detectOrigin === originNorm &&
            (userId == null || run.userId === userId)
          )
        }
        return false
      }).length
      internal += evidenceInternal
      return { actionable, informational, internal }
    },
  }
}

/** Prefer Supabase when SERVICE_ROLE is set (unless tests force memory). */
export function getFindingsStore(): FindingsStore {
  if (activeStore) return activeStore
  if (!preferMemory && supabaseFindingsStoreAvailable()) {
    activeStore = createSupabaseFindingsStore()
    return activeStore
  }
  activeStore = createMemoryFindingsStore()
  return activeStore
}

export function setFindingsStore(store: FindingsStore): void {
  activeStore = store
  preferMemory = true
}

/** Force in-memory store (tests / live verification without Supabase). */
export function useMemoryFindingsStore(): FindingsStore {
  preferMemory = true
  activeStore = createMemoryFindingsStore()
  return activeStore
}

export type { CoverageNote, CrawlRunStatus }
