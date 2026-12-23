/**
 * Crawl-wide link-target evidence for the post-crawl link_status pass
 * (topics 1 + 42).
 *
 * Every internal link target that the crawl fetched as a page already has its
 * answer: a 2xx page with its body, or a 404/410 confirmed by the crawl's own
 * topic-68 re-fetch. Only targets the crawl did not fetch are probed — once
 * per URL, within CRAWL_LINK_STATUS_MAX_PROBES_PER_RUN, and never when
 * robots.txt disallows them (a WooCommerce `?add-to-cart=` GET changes cart
 * state on the customer's site). Unprobed targets are "not checked", which
 * detectors treat as non-actionable — never as a finding and never as clean.
 */

import {
  classifyHttpStatus,
  fetchWithEvidence,
  type EvidenceResult,
  type FetchDeps,
  type FetchOutcome,
} from '@/lib/fix-strategies/fetch'
import type { CrawlJobSummary } from './constants'
import { isDisallowedByRobots, type RobotsRules } from './crawler-identity'
import { noteDetectorRequest } from './detector-stats'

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

function httpOutcome(url: string, status: number, body: string, headers?: Headers): FetchOutcome {
  return {
    kind: 'http',
    status,
    statusClass: classifyHttpStatus(status),
    headers: headers ?? new Headers({ 'content-type': 'text/html' }),
    body,
    url,
    streamComplete: true,
    observedAtMs: Date.now(),
  }
}

export type CrawlEvidenceSource = {
  evidenceFor(url: string): Promise<EvidenceResult>
  /** Network probes made so far this crawl (including earlier ticks). */
  probesUsed(): number
  /** Targets answered "not checked" (cap or robots) by this source. */
  notChecked(): number
}

export function createCrawlEvidenceSource(input: {
  /** Crawled pages with bodies (post-crawl whole-site input). */
  pages: Array<{ url: string; status: number | null; html: string; headers?: Headers }>
  /** Every job of the run (no bodies) — confirmed 404/410 failures. */
  jobs: CrawlJobSummary[]
  robotsRules: RobotsRules
  deps: FetchDeps
  maxProbes: number
  /** Probes already used by earlier ticks (persisted in the phase cursor). */
  probesUsedBefore?: number
}): CrawlEvidenceSource {
  const known = new Map<string, EvidenceResult>()
  for (const p of input.pages) {
    if (p.status == null || p.status < 200 || p.status >= 300) continue
    const ev: EvidenceResult = {
      stable: true,
      outcome: httpOutcome(p.url, p.status, p.html, p.headers),
      attempts: [],
    }
    known.set(normUrl(p.url), ev)
  }
  for (const j of input.jobs) {
    if (j.status !== 'failed' || j.crawlerCausedBackoff) continue
    if (j.httpStatus !== 404 && j.httpStatus !== 410) continue
    const ev: EvidenceResult = {
      stable: true,
      outcome: httpOutcome(j.url, j.httpStatus, ''),
      attempts: [],
    }
    known.set(normUrl(j.url), ev)
    if (j.finalUrl) known.set(normUrl(j.finalUrl), ev)
  }

  const probed = new Map<string, Promise<EvidenceResult>>()
  let probes = input.probesUsedBefore ?? 0
  let notChecked = 0
  const notCheckedResult = (): EvidenceResult => {
    notChecked++
    return { stable: false, reason: 'non-actionable', attempts: [] as FetchOutcome[] }
  }

  return {
    async evidenceFor(url) {
      const key = normUrl(url)
      const hit = known.get(key)
      if (hit) {
        noteDetectorRequest(url, { cacheHit: true })
        return hit
      }
      const inFlight = probed.get(key)
      if (inFlight) {
        noteDetectorRequest(url, { cacheHit: true })
        return inFlight
      }
      if (isDisallowedByRobots(url, input.robotsRules)) return notCheckedResult()
      if (probes >= input.maxProbes) return notCheckedResult()
      probes++
      const p = fetchWithEvidence(url, input.deps)
      probed.set(key, p)
      return p
    },
    probesUsed: () => probes,
    notChecked: () => notChecked,
  }
}
