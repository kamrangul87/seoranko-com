/** Test helper: url-job summaries for URLs a run fetched successfully. */
import type { CrawlJobSummary } from './constants'

export function crawledJobs(
  urls: string[],
  opts?: { status?: CrawlJobSummary['status']; httpStatus?: number; renderMode?: CrawlJobSummary['renderMode'] },
): CrawlJobSummary[] {
  return urls.map((url, i) => ({
    id: `job-${i}`,
    runId: 'run',
    url,
    status: opts?.status ?? 'crawled',
    httpStatus: opts?.httpStatus ?? 200,
    finalUrl: url,
    streamComplete: true,
    clientOnly: false,
    crawlerCausedBackoff: false,
    errorDetail: null,
    renderMode: opts?.renderMode ?? 'http',
    rawHtmlHash: null,
    renderedHtmlHash: null,
    processedAt: new Date().toISOString(),
  }))
}
