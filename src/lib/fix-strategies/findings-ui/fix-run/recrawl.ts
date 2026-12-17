/**
 * Post-fix recrawl, confirmed asynchronously.
 *
 * The recrawl phase starts a normal crawl run (drained by the pg_cron
 * heartbeat like any other crawl, so no browser tab or long request is
 * needed), then on later ticks reads that crawl's terminal status and whether
 * each fixed finding was observed again by it. Nothing is assumed: a finding
 * is "confirmed fixed" only when the completed recrawl did not re-observe it.
 */

export type RecrawlStatus = {
  terminal: boolean
  status: string
  finishedAt: string | null
}

export type RecrawlOps = {
  start(input: { siteId: string; userId: string; origin: string }): Promise<string>
  status(crawlRunId: string): Promise<RecrawlStatus>
  /** True when the finding was observed by this crawl run. */
  observed(findingId: string, crawlRunId: string): Promise<boolean>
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
  }
}
