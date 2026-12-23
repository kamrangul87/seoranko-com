/**
 * Phase 4 — when may a finding be called "resolved"?
 *
 * Same evidence rule as fix verification (#296, fix-run/recrawl.ts): a
 * finding absent from a finished run is resolved only when that run re-read
 * the finding's own evidence source successfully —
 *   - page findings: the page was fetched (job `crawled`, HTTP 2xx), and
 *     rendered when the finding's detector judges the rendered DOM and the
 *     page needed rendering (render_failed → not re-checked);
 *   - robots/*: robots.txt re-read (2xx); sitemap/*: a sitemap document re-read;
 *   - site-level (no page): the run attempted every discovered URL (complete).
 * Otherwise the finding is "not re-checked": its status does not change.
 *
 * Before Phase 4 any assessed URL counted, including 404s and fetch errors,
 * and the UI counted every historically resolved row as "resolved since the
 * previous crawl" (28 on autodun.com).
 */

import { evaluateRecrawlSource, type RecrawlSourceCheck } from '../fix-run/recrawl'
import { representationForTopic } from '@/lib/crawl-render/detector-representation'
import type { CrawlJobSummary, FindingRecheckState } from './constants'

export type ResolutionCandidate = {
  id: string
  topicId: string
  kind: string
  pageUrl: string | null
}

export type ResolutionDecision = {
  state: Extract<FindingRecheckState, 'resolved' | 'not_rechecked'>
  check: RecrawlSourceCheck
  /** Stored on the finding as resolution_evidence (resolved only). */
  evidence: Record<string, unknown>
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

export function decideFindingResolution(input: {
  finding: ResolutionCandidate
  runId: string
  /** Terminal status of the run: complete or partial. */
  crawlStatus: string
  jobs: CrawlJobSummary[]
  sitemapInspection: unknown
}): ResolutionDecision {
  const { finding } = input
  const check = evaluateRecrawlSource({
    kind: finding.kind,
    pageUrl: finding.pageUrl,
    crawlStatus: input.crawlStatus,
    jobs: input.jobs.map((j) => ({
      url: j.url,
      finalUrl: j.finalUrl,
      status: j.status,
      httpStatus: j.httpStatus,
    })),
    sitemapInspection: input.sitemapInspection,
  })

  let renderMode: string | null = null
  let refetched = check.refetched
  let detail = check.detail
  if (check.source === 'page' && finding.pageUrl) {
    const want = normUrl(finding.pageUrl)
    const job = input.jobs.find(
      (j) => normUrl(j.url) === want || (j.finalUrl != null && normUrl(j.finalUrl) === want),
    )
    renderMode = job?.renderMode ?? null
    const needsRenderedDom = representationForTopic(finding.topicId) !== 'raw'
    if (refetched && needsRenderedDom && renderMode === 'render_failed') {
      refetched = false
      detail = 'page fetched but its headless render failed — rendered-DOM detector could not re-check'
    }
  }

  const evidence = {
    runId: input.runId,
    source: check.source,
    sourceUrl: check.sourceUrl,
    httpStatus: check.httpStatus,
    renderMode,
    detail,
  }
  return {
    state: refetched ? 'resolved' : 'not_rechecked',
    check: { ...check, refetched, detail },
    evidence,
  }
}
