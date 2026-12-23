/**
 * Discover same-host URLs from robots Sitemap: + /sitemap.xml, then expand
 * via the crawlable link graph during ticks (see orchestrator).
 */

import { CRAWL_MAX_DISCOVERED } from './constants'
import { isSafePublicUrl } from '@/lib/fetch-page-content'
import {
  isDisallowedByRobots,
  parseRobotsForCrawler,
  type RobotsRules,
} from './crawler-identity'
import { safeCrawlFetch } from './safe-crawl-fetch'
import {
  extractAnchors,
  isSkippableHref,
} from '@/lib/fix-strategies/topic-1/extract-anchors'
import { classifyOriginPrefixedHref } from '@/lib/fix-strategies/topic-74/detect'

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function sameHost(a: string, b: string): boolean {
  return hostOf(a) === hostOf(b) && hostOf(a) !== ''
}

async function fetchText(
  url: string,
): Promise<{ ok: boolean; status: number; text: string }> {
  if (!isSafePublicUrl(url)) {
    return { ok: false, status: 0, text: '' }
  }
  const res = await safeCrawlFetch(url)
  if (!res.ok) return { ok: false, status: 0, text: '' }
  return {
    ok: res.status >= 200 && res.status < 400,
    status: res.status,
    text: res.text,
  }
}

function extractLocs(xml: string): string[] {
  return Array.from(xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)).map((m) =>
    m[1]!.trim().replace(/&amp;/g, '&'),
  )
}

/** Child sitemaps fetched from one sitemap index (bounded fan-out). */
export const SITEMAP_INDEX_MAX_CHILDREN = 50

/** Nested sitemap index depth followed (index → index → urlset). */
export const SITEMAP_INDEX_MAX_DEPTH = 2

function isSitemapIndex(xml: string): boolean {
  return /<sitemapindex[\s>]/i.test(xml)
}

/**
 * Page URLs from a sitemap document. A sitemap index lists child sitemaps,
 * not pages: follow same-host children (bounded) and return their page locs.
 * Before Phase 4 the index's child-sitemap URLs were enqueued as pages.
 */
async function pageLocsFromSitemap(
  url: string,
  originUrl: string,
  depth: number,
  seenDocs: Set<string>,
  notes: string[],
): Promise<{ locs: string[]; offHost: number }> {
  if (seenDocs.has(url)) return { locs: [], offHost: 0 }
  seenDocs.add(url)
  const doc = await fetchText(url)
  if (!doc.ok) {
    notes.push(`sitemap fetch failed: ${url}`)
    return { locs: [], offHost: 0 }
  }
  const locs = extractLocs(doc.text)
  if (!isSitemapIndex(doc.text)) return { locs, offHost: 0 }
  if (depth >= SITEMAP_INDEX_MAX_DEPTH) {
    notes.push(`sitemap index nesting deeper than ${SITEMAP_INDEX_MAX_DEPTH} not followed: ${url}`)
    return { locs: [], offHost: 0 }
  }
  const out: string[] = []
  let offHost = 0
  const children = locs.filter((c) => {
    if (sameHost(c, originUrl) && isSafePublicUrl(c)) return true
    offHost++
    return false
  })
  if (children.length > SITEMAP_INDEX_MAX_CHILDREN) {
    notes.push(
      `sitemap index capped at ${SITEMAP_INDEX_MAX_CHILDREN} child sitemaps: ${url} lists ${children.length}`,
    )
  }
  for (const child of children.slice(0, SITEMAP_INDEX_MAX_CHILDREN)) {
    const r = await pageLocsFromSitemap(child, originUrl, depth + 1, seenDocs, notes)
    out.push(...r.locs)
    offHost += r.offHost
  }
  return { locs: out, offHost }
}

export type DiscoverySeedCounts = {
  /** Locs from robots.txt Sitemap: documents. */
  fromRobotsSitemaps: number
  /** Locs from fallback /sitemap.xml when robots yielded none. */
  fromSitemapFallback: number
  /** Homepage always seeded. */
  fromHomepage: number
  /** Added later from crawlable <a href> during ticks. */
  fromLinkGraph: number
}

/**
 * Seed frontier from robots.txt Sitemap: records and/or /sitemap.xml, plus
 * the homepage. Link-graph expansion happens during the crawl (not here).
 * Every fetch uses assertSafePublicUrlResolved (DNS→IP, incl. redirect hops)
 * and SEORANKOBot UA; robots.txt Disallow for our agent is respected.
 */
export async function discoverSameHostUrls(origin: string): Promise<{
  urls: string[]
  foundTotal: number
  skippedOffHost: number
  skippedRobots: number
  capped: boolean
  notes: string[]
  seeds: DiscoverySeedCounts
  robotsRules: RobotsRules
}> {
  const originUrl = origin.replace(/\/$/, '')
  const notes: string[] = []
  const candidates = new Set<string>()
  let skippedOffHost = 0
  let skippedRobots = 0
  let fromRobotsSitemaps = 0
  let fromSitemapFallback = 0

  const robots = await fetchText(`${originUrl}/robots.txt`)
  const robotsRules: RobotsRules = robots.ok
    ? parseRobotsForCrawler(robots.text)
    : { disallows: [], allows: [] }

  if (robots.ok) {
    const sitemapLines = robots.text
      .split(/\r?\n/)
      .map((l) => l.replace(/#.*$/, '').trim())
      .filter((l) => /^sitemap\s*:/i.test(l))
      .map((l) => l.split(/:\s*/).slice(1).join(':').trim())
      .filter(Boolean)
    const seenDocs = new Set<string>()
    for (const sm of sitemapLines) {
      if (!sameHost(sm, originUrl) || !isSafePublicUrl(sm)) {
        skippedOffHost++
        continue
      }
      const fromDoc = await pageLocsFromSitemap(sm, originUrl, 0, seenDocs, notes)
      skippedOffHost += fromDoc.offHost
      for (const loc of fromDoc.locs) {
        if (!sameHost(loc, originUrl) || !isSafePublicUrl(loc)) {
          skippedOffHost++
          continue
        }
        if (isDisallowedByRobots(loc, robotsRules)) {
          skippedRobots++
          continue
        }
        const clean = loc.split('#')[0]!
        if (!candidates.has(clean)) {
          candidates.add(clean)
          fromRobotsSitemaps++
        }
      }
    }
  }

  if (candidates.size === 0) {
    const fallbackNotes: string[] = []
    const sm = await pageLocsFromSitemap(
      `${originUrl}/sitemap.xml`,
      originUrl,
      0,
      new Set<string>(),
      fallbackNotes,
    )
    const fallbackOk = !fallbackNotes.some((n) => n.startsWith('sitemap fetch failed'))
    if (fallbackOk) {
      skippedOffHost += sm.offHost
      for (const loc of sm.locs) {
        if (!sameHost(loc, originUrl) || !isSafePublicUrl(loc)) {
          skippedOffHost++
          continue
        }
        if (isDisallowedByRobots(loc, robotsRules)) {
          skippedRobots++
          continue
        }
        const clean = loc.split('#')[0]!
        if (!candidates.has(clean)) {
          candidates.add(clean)
          fromSitemapFallback++
        }
      }
    } else {
      notes.push('fallback /sitemap.xml failed')
    }
  }

  // Always include homepage when robots allows
  const home = `${originUrl}/`
  let fromHomepage = 0
  if (isDisallowedByRobots(home, robotsRules)) {
    skippedRobots++
    notes.push('homepage disallowed by robots.txt for SEORANKO crawler')
  } else if (isSafePublicUrl(home)) {
    if (!candidates.has(home)) candidates.add(home)
    fromHomepage = 1
  }

  const foundTotal = candidates.size
  const capped = foundTotal > CRAWL_MAX_DISCOVERED
  const urls = Array.from(candidates).slice(0, CRAWL_MAX_DISCOVERED)
  if (capped) {
    notes.push(
      `discovery capped at ${CRAWL_MAX_DISCOVERED}: found ${foundTotal} same-host URLs, enqueued ${urls.length}, ${foundTotal - urls.length} not crawled`,
    )
  }

  return {
    urls,
    foundTotal,
    skippedOffHost,
    skippedRobots,
    capped,
    notes,
    seeds: {
      fromRobotsSitemaps,
      fromSitemapFallback,
      fromHomepage,
      fromLinkGraph: 0,
    },
    robotsRules,
  }
}

/**
 * Extract same-host absolute http(s) URLs from crawlable <a href> in HTML.
 * Skips origin-prefixed external malformations (topic 74) — those are not
 * real site pages; following them invents extra findings and pollutes compare.
 * Uses extractAnchors so curly-quoted CMS hrefs are handled consistently.
 */
export function extractSameHostLinks(
  html: string,
  pageUrl: string,
  origin: string,
): string[] {
  const originHost = hostOf(origin)
  if (!originHost) return []
  const out = new Set<string>()
  // Anchors inside <script> (JSON blobs, templates) are not crawlable links.
  const crawlableHtml = html.replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
  for (const a of extractAnchors(crawlableHtml)) {
    if (isSkippableHref(a.href)) continue
    if (!isPlausiblePageHref(a.href)) continue
    // Topic 74 plantations must not enter the frontier.
    if (classifyOriginPrefixedHref(a.href, pageUrl)) continue
    let abs: string
    try {
      abs = new URL(a.href, pageUrl).href
    } catch {
      continue
    }
    if (hostOf(abs) !== originHost) continue
    if (!isSafePublicUrl(abs)) continue
    if (NON_PAGE_EXTENSION.test(new URL(abs).pathname)) continue
    out.add(abs.split('#')[0]!)
  }
  return Array.from(out)
}

/** Static assets that are never HTML pages — not enqueued as crawl URLs. */
export const NON_PAGE_EXTENSION =
  /\.(?:jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|css|m?js|map|woff2?|ttf|otf|eot|mp4|webm|mov|mp3|wav|ogg|zip|gz|tar|rar|7z|dmg|exe)$/i

/**
 * Hrefs pulled out of escaped JSON (`\"https:\/\/…\"`) or broken markup
 * carry quotes or backslashes; resolving them invents URLs like
 * `/%22https:////host//…webp/%22` (973 of the 15 Dec "pages" were these or
 * robots-disallowed query variants).
 */
export function isPlausiblePageHref(href: string): boolean {
  const h = href.trim()
  if (!h) return false
  if (/["'\\<>]|%22|%27|%5C/i.test(h)) return false
  if (/^[a-z][a-z0-9+.-]*:\/{3,}/i.test(h)) return false
  return true
}
