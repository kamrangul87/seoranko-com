/**
 * Reads a site's current values. Every parser is the crawler's own, so the
 * monitor and the audit cannot disagree about what a page says.
 */
import { createHash } from 'node:crypto'
import { extractCanonicalDeclarations } from '@/lib/fix-strategies/shared/canonical-extraction'
import { extractPageRobotsDirectives, setHasNoindex } from '@/lib/fix-strategies/shared/robots-directives'
import {
  fetchAndInspectRobotsTxt,
  isPathAllowedFromInspection,
} from '@/lib/fix-strategies/shared/robots-txt-inspect'
import { parseSitemapXml } from '@/lib/fix-strategies/shared/sitemap-xml'
import { normalizeFixStrategyUrl } from '@/lib/fix-strategies/shared/url-normalize'
import type { SafeFetchResult } from '@/lib/fix-strategies/findings-ui/crawl/safe-crawl-fetch'
import { pickDeclaredCanonical } from '@/lib/fix-strategies/topic-14/detect'
import { internalLinks } from '@/lib/crawl-render/read-facts'
import { visibleWordCount } from '@/lib/crawl-render/shell'
import { AI_CRAWLERS, FETCH_TIMEOUT_MS, MAX_REQUESTS_PER_CHECK, REQUEST_GAP_MS, SEARCH_CRAWLER } from './constants'
import type { Baseline, PageValue, RobotsValue, SitemapValue, SiteValues, TlsValue } from './types'

export type CollectDeps = {
  fetchUrl: (url: string, opts: { timeoutMs: number }) => Promise<SafeFetchResult>
  readTls: (host: string) => Promise<TlsValue>
  sleep: (ms: number) => Promise<void>
}

/** What to read. A confirmation reads only what looked broken. */
export type Scope = { pages: string[]; robots: boolean; sitemaps: string[] | 'all'; tls: boolean }

export function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

const same = (u: string) => normalizeFixStrategyUrl(u) ?? u

export function readPage(url: string, r: SafeFetchResult): PageValue {
  if (!r.ok) {
    return /^(Redirect loop|Too many redirects|Redirect \d+ with)/.test(r.error)
      ? { url, status: null, brokenRedirect: r.error.slice(0, 300) }
      : { url, status: null, error: r.error.slice(0, 200) }
  }
  // A rate limit or a bot challenge says nothing about what Google gets.
  if (r.status === 429) return { url, status: null, error: 'The site limited our requests (HTTP 429)' }
  if (r.headers.get('cf-mitigated') === 'challenge') {
    return { url, status: null, error: 'The site asked our checker to prove it is not a bot' }
  }
  const page: PageValue = { url, status: r.status }
  if (same(r.finalUrl) !== same(url)) page.finalUrl = r.finalUrl
  if (r.status >= 400) return page

  const type = r.headers.get('content-type')
  const robots = extractPageRobotsDirectives(r.headers, r.text, type)
  const said = [
    robots.metaRobots && `<meta name="robots" content="${robots.metaRobots.raw}">`,
    robots.metaGooglebot && `<meta name="googlebot" content="${robots.metaGooglebot.raw}">`,
    ...robots.xRobotsTags.map((x) => `X-Robots-Tag: ${x.raw}`),
  ].filter((x): x is string => Boolean(x))
  // Name the rule that says noindex, not an unrelated one next to it.
  const rules = robots.hasNoindex
    ? [
        ...[robots.metaRobots, robots.metaGooglebot]
          .map((s, i) => (s && setHasNoindex(s.tokens) ? `<meta name="${i ? 'googlebot' : 'robots'}" content="${s.raw}">` : null)),
        ...robots.xRobotsTags.map((x) => (setHasNoindex(x.tokens) ? `X-Robots-Tag: ${x.raw}` : null)),
      ].filter((x): x is string => Boolean(x))
    : said
  if (rules.length) page.robots = rules.join('; ').slice(0, 300)
  page.noindex = robots.hasNoindex
  const { decl } = pickDeclaredCanonical(extractCanonicalDeclarations(r.text, r.headers, r.finalUrl, type))
  page.canonical = decl ? (decl.normalized ?? decl.raw).slice(0, 500) : null
  page.words = visibleWordCount(r.text)
  page.links = internalLinks(r.text, r.finalUrl).size
  return page
}

export async function collect(
  input: {
    homepage: string
    scope: Scope
    baseline: Baseline | null
    knownSitemaps: string[]
    /** Rotates through an index's children, so each is read in turn. */
    dayNumber: number
  },
  deps: CollectDeps,
): Promise<{ values: SiteValues; requests: number }> {
  const { homepage, scope, baseline } = input
  let requests = 0
  const get = async (url: string) => {
    if (requests > 0) await deps.sleep(REQUEST_GAP_MS)
    const r = await deps.fetchUrl(url, { timeoutMs: FETCH_TIMEOUT_MS })
    requests += Math.max(1, r.redirectHops.length)
    return r
  }
  const values: SiteValues = {}

  if (scope.pages.length) {
    values.pages = []
    for (const url of scope.pages) {
      const page = readPage(url, await get(url))
      values.pages.push(page)
      // Nobody answers: asking for more pages only repeats the timeout.
      if (url === homepage && page.error && page.status == null) {
        if (scope.tls) values.tls = await deps.readTls(new URL(homepage).hostname)
        return { values, requests: requests + (scope.tls ? 1 : 0) }
      }
    }
  }

  // robots.txt and the certificate belong to the host the homepage ends on.
  const home = values.pages?.find((p) => p.url === homepage) ?? baseline?.pages[homepage]
  const origin = new URL(home?.finalUrl ?? homepage)

  let declaredSitemaps: string[] = []
  if (scope.robots || scope.sitemaps === 'all') {
    const r = await readRobots(origin.origin, watchedUrls(scope, baseline), get)
    values.robots = r.value
    declaredSitemaps = r.sitemaps
  }
  if (scope.tls) {
    values.tls = await deps.readTls(origin.hostname)
    requests += 1
  }

  if (scope.sitemaps !== 'all') {
    if (scope.sitemaps.length) {
      values.sitemaps = []
      for (const url of scope.sitemaps) values.sitemaps.push((await readSitemap(url, get)).value)
    }
    return { values, requests }
  }

  // Sitemaps named in robots.txt, the ones the crawl knew, and one we relied on before.
  const relied = Object.entries(baseline?.sitemaps ?? {}).flatMap(([u, s]) => (s.root ? [u] : []))
  const roots = [...new Set([...declaredSitemaps, ...relied, ...input.knownSitemaps].map(same))]
    .filter((u) => !baseline?.sitemaps[u]?.alias)
  const out: SitemapValue[] = []
  const seen = new Set<string>()
  const children: string[] = []
  const room = () => requests < MAX_REQUESTS_PER_CHECK
  for (const url of roots.slice(0, 2)) {
    if (!room()) break
    if (seen.has(url)) continue
    const r = await readSitemap(url, get)
    if (r.finalUrl !== url && seen.has(r.finalUrl)) {
      out.push({ url, status: r.value.status, root: true, alias: true })
      continue
    }
    seen.add(url)
    seen.add(r.finalUrl)
    out.push({ ...r.value, root: true })
    children.push(...r.children.filter((c) => !children.includes(c)))
  }
  for (let i = 0; i < children.length && room(); i++) {
    const url = children[(input.dayNumber + i) % children.length]
    if (seen.has(url)) continue
    seen.add(url)
    out.push((await readSitemap(url, get)).value)
  }
  if (out.length) values.sitemaps = out
  return { values, requests }
}

function watchedUrls(scope: Scope, baseline: Baseline | null): string[] {
  return [...new Set([...scope.pages, ...Object.keys(baseline?.pages ?? {})])]
}

async function readRobots(
  origin: string,
  pages: string[],
  get: (url: string) => Promise<SafeFetchResult>,
): Promise<{ value: RobotsValue; sitemaps: string[] }> {
  const inspection = await fetchAndInspectRobotsTxt(
    origin,
    {
      fetch: async (url) => {
        const r = await get(String(url))
        if (!r.ok) throw new Error(r.error)
        if (r.status === 429) throw new Error('HTTP 429')
        const bodyless = r.status === 204 || r.status === 205 || r.status === 304
        return new Response(bodyless ? null : r.text, { status: r.status, headers: r.headers })
      },
    },
    // The 10-minute confirmation replaces an immediate second request.
    { confirm5xx: false },
  )
  const url = inspection.url
  // No status = we got no answer. The inspection calls that a server error.
  const state =
    inspection.status == null ? 'unknown' : inspection.fetchStatus === 'ok' ? 'ok' : inspection.fetchStatus === 'not-found' ? 'missing' : 'error'
  const value: RobotsValue = { url, status: inspection.status, state, hash: sha(inspection.body), blocked: [], ai: [] }
  if (state !== 'ok') return { value, sitemaps: [] }

  const pathOf = (u: string) => {
    const p = new URL(u)
    return p.pathname + p.search
  }
  const open: string[] = []
  for (const page of pages) {
    const r = isPathAllowedFromInspection(inspection, SEARCH_CRAWLER, pathOf(page))
    if (r.allowed) open.push(page)
    else value.blocked.push({ url: page, rule: r.matchedRule ?? 'Disallow' })
  }
  for (const { token } of AI_CRAWLERS) {
    for (const page of open) {
      const r = isPathAllowedFromInspection(inspection, token, pathOf(page))
      if (r.allowed) continue
      value.ai.push({ bot: token, rule: r.matchedRule ?? 'Disallow' })
      break
    }
  }
  const sitemaps = inspection.sitemapRecords
    .map((s) => normalizeFixStrategyUrl(s.value, `${origin}/`))
    .filter((u): u is string => Boolean(u))
  return { value, sitemaps }
}

async function readSitemap(
  url: string,
  get: (url: string) => Promise<SafeFetchResult>,
): Promise<{ value: SitemapValue; finalUrl: string; children: string[] }> {
  const r = await get(url)
  if (!r.ok) return { value: { url, status: null, error: r.error.slice(0, 200) }, finalUrl: url, children: [] }
  const finalUrl = same(r.finalUrl)
  if (r.status === 429 || r.headers.get('cf-mitigated') === 'challenge') {
    return { value: { url, status: null, error: 'The site limited our requests' }, finalUrl, children: [] }
  }
  if (r.status >= 400) return { value: { url, status: r.status }, finalUrl, children: [] }
  const xml = parseSitemapXml(r.text)
  if (!xml.xmlParses) return { value: { url, status: r.status, invalid: true }, finalUrl, children: [] }
  const index = xml.kind === 'sitemapindex'
  const children = index ? xml.childSitemapLocs.map(same) : []
  return {
    value: { url, status: r.status, count: index ? children.length : xml.locs.length, ...(index ? { index } : {}) },
    finalUrl,
    children,
  }
}
