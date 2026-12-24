/**
 * Post-fix recrawl, confirmed asynchronously.
 *
 * The recrawl phase starts a normal crawl run (drained by the pg_cron
 * heartbeat like any other crawl, so no browser tab or long request is
 * needed), then on later ticks reads that crawl's terminal status and whether
 * each fixed finding was observed again by it. Nothing is assumed: a finding
 * is "confirmed fixed" only when the finished recrawl (complete or partial)
 * re-read the finding's own evidence source and did not re-observe it.
 */

export type RecrawlStatus = {
  terminal: boolean
  status: string
  finishedAt: string | null
}

/**
 * Did the recrawl re-read what this finding is judged from? Confirmation is
 * per finding, not per crawl: a crawl that ends `partial` because some other
 * URL failed (e.g. a deliberate 404) still confirms a fix whose own evidence
 * source was re-read successfully and no longer produces the finding.
 *
 * - `page`: the finding's page was fetched in this crawl (job `crawled`, 2xx).
 * - `robots`: robots.txt was re-read (fetch ok, 2xx). Kinds `robots/*`.
 * - `sitemap`: at least one sitemap document was re-read (ok, 2xx). Kinds
 *   `sitemap/*` (the finding's page URL is the listed loc, which may itself be
 *   a 404 by design, so the page fetch is not the evidence).
 * - `site`: site-level finding with no page — needs full coverage (`complete`).
 */
export type RecrawlEvidenceSource = 'page' | 'robots' | 'sitemap' | 'site'

export type RecrawlSourceCheck = {
  source: RecrawlEvidenceSource
  sourceUrl: string | null
  refetched: boolean
  httpStatus: number | null
  detail: string
}

export type RecrawlJobLite = {
  url: string
  finalUrl: string | null
  status: string
  httpStatus: number | null
}

function is2xx(status: number | null | undefined): boolean {
  return typeof status === 'number' && status >= 200 && status <= 299
}

function normUrl(raw: string): string {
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

/** Candidate spellings of a page URL as a crawl job may store it. */
export function pageUrlVariants(pageUrl: string): string[] {
  const n = normUrl(pageUrl)
  return [...new Set([pageUrl, n, n.endsWith('/') ? n : `${n}/`])]
}

export function evidenceSourceForKind(kind: string, pageUrl: string | null): RecrawlEvidenceSource {
  if (kind.startsWith('robots/')) return 'robots'
  if (kind.startsWith('sitemap/')) return 'sitemap'
  return pageUrl ? 'page' : 'site'
}

/** Pure decision — the unit tests pin every branch. */
export function evaluateRecrawlSource(input: {
  kind: string
  pageUrl: string | null
  crawlStatus: string
  jobs: RecrawlJobLite[]
  sitemapInspection: unknown
}): RecrawlSourceCheck {
  const source = evidenceSourceForKind(input.kind, input.pageUrl)
  const insp = (input.sitemapInspection ?? null) as {
    robots?: { url?: string; status?: number | null; fetchStatus?: string } | null
    documents?: Array<{ url?: string; status?: number | null; fetchOutcome?: string }>
  } | null

  if (source === 'robots') {
    const r = insp?.robots ?? null
    const ok = Boolean(r && r.fetchStatus === 'ok' && is2xx(r.status))
    return {
      source,
      sourceUrl: r?.url ?? null,
      refetched: ok,
      httpStatus: r?.status ?? null,
      detail: ok ? 'robots.txt re-read by the recrawl' : 'robots.txt not re-read by the recrawl',
    }
  }
  if (source === 'sitemap') {
    const docs = insp?.documents ?? []
    const okDoc = docs.find((d) => d.fetchOutcome === 'ok' && is2xx(d.status))
    return {
      source,
      sourceUrl: okDoc?.url ?? docs[0]?.url ?? null,
      refetched: Boolean(okDoc),
      httpStatus: okDoc?.status ?? docs[0]?.status ?? null,
      detail: okDoc
        ? `sitemap re-read by the recrawl (${docs.length} document(s))`
        : 'no sitemap document re-read by the recrawl',
    }
  }
  if (source === 'page') {
    const want = normUrl(input.pageUrl!)
    const job = input.jobs.find(
      (j) => normUrl(j.url) === want || (j.finalUrl != null && normUrl(j.finalUrl) === want),
    )
    const ok = Boolean(job && job.status === 'crawled' && (job.httpStatus == null || is2xx(job.httpStatus)))
    return {
      source,
      sourceUrl: input.pageUrl,
      refetched: ok,
      httpStatus: job?.httpStatus ?? null,
      detail: !job
        ? 'page not fetched by the recrawl'
        : ok
          ? 'page re-fetched by the recrawl'
          : `page fetch in the recrawl was ${job.status}${job.httpStatus != null ? ` (HTTP ${job.httpStatus})` : ''}`,
    }
  }
  const ok = input.crawlStatus === 'complete'
  return {
    source,
    sourceUrl: null,
    refetched: ok,
    httpStatus: null,
    detail: ok ? 'site-level finding; recrawl had full coverage' : 'site-level finding needs a complete recrawl',
  }
}

export type RecrawlOps = {
  start(input: { siteId: string; userId: string; origin: string }): Promise<string>
  status(crawlRunId: string): Promise<RecrawlStatus>
  /** True when the finding was observed by this crawl run. */
  observed(findingId: string, crawlRunId: string): Promise<boolean>
  /** Did this crawl re-read the finding's evidence source? */
  sourceCheck(findingId: string, crawlRunId: string, crawlStatus: string): Promise<RecrawlSourceCheck>
}

/** A recrawl still running after this long ends as recrawl_not_confirmed. */
export const RECRAWL_TIMEOUT_MS = 6 * 60 * 60 * 1000

const ACTIVE_CRAWL_STATUSES = new Set(['queued', 'running'])

export function createDefaultRecrawlOps(): RecrawlOps {
  return {
    async start({ siteId, userId, origin }) {
      const [{ startCrawlRun }, { planLimitsForUser }] = await Promise.all([
        import('../crawl/orchestrator'),
        import('@/lib/stripe/entitlements'),
      ])
      // Plan page cap applies to the post-fix recrawl like any other crawl.
      const limits = await planLimitsForUser({ userId })
      const started = await startCrawlRun({
        siteId,
        userId,
        origin,
        maxUrls: limits.crawlPagesPerRun,
        planPageLimit: { planLabel: limits.planLabel },
      })
      return started.runId
    },
    async status(crawlRunId) {
      const { getFindingsStore } = await import('../crawl/store')
      const run = await getFindingsStore().getRun(crawlRunId)
      if (!run) return { terminal: true, status: 'missing', finishedAt: null }
      return {
        terminal: !ACTIVE_CRAWL_STATUSES.has(String(run.status)),
        status: String(run.status),
        finishedAt: run.finishedAt ?? null,
      }
    },
    async observed(findingId, crawlRunId) {
      const { getFindingsStore } = await import('../crawl/store')
      const f = await getFindingsStore().getFinding(findingId)
      return Boolean(f && f.lastSeenRunId === crawlRunId)
    },
    async sourceCheck(findingId, crawlRunId, crawlStatus) {
      const { getFindingsStore } = await import('../crawl/store')
      const store = getFindingsStore()
      // Light run read + the sitemap inspection only (never the link graph).
      const [f, large] = await Promise.all([
        store.getFinding(findingId),
        store.getRunLargeJson(crawlRunId),
      ])
      const kind = f?.kind ?? ''
      const pageUrl = f?.pageUrl ?? null
      let jobs: RecrawlJobLite[] = []
      if (evidenceSourceForKind(kind, pageUrl) === 'page' && pageUrl) {
        jobs = await listJobsForUrl(crawlRunId, pageUrl)
      }
      return evaluateRecrawlSource({
        kind,
        pageUrl,
        crawlStatus,
        jobs,
        sitemapInspection: large.sitemapInspection ?? null,
      })
    },
  }
}

/** Light lookup (no HTML) of this run's jobs for one page URL. */
async function listJobsForUrl(crawlRunId: string, pageUrl: string): Promise<RecrawlJobLite[]> {
  const { createServiceRoleClient } = await import('@/lib/supabase/service-role')
  const sb = createServiceRoleClient()
  const variants = pageUrlVariants(pageUrl)
  const cols = 'url, final_url, status, http_status'
  const [byUrl, byFinal] = await Promise.all([
    sb.from('fix_strategies_crawl_url_jobs').select(cols).eq('run_id', crawlRunId).in('url', variants),
    sb.from('fix_strategies_crawl_url_jobs').select(cols).eq('run_id', crawlRunId).in('final_url', variants),
  ])
  if (byUrl.error) throw new Error(byUrl.error.message)
  if (byFinal.error) throw new Error(byFinal.error.message)
  return [...(byUrl.data ?? []), ...(byFinal.data ?? [])].map((r) => ({
    url: String(r.url),
    finalUrl: (r.final_url as string | null) ?? null,
    status: String(r.status),
    httpStatus: (r.http_status as number | null) ?? null,
  }))
}
