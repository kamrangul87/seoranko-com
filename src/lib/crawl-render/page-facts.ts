/**
 * What a crawler that runs no JavaScript gets from a page (raw HTML), and what
 * the page has after JavaScript (rendered DOM). Pure; no network.
 */
import { extractHtmlCanonical, extractPageRobotsDirectives, normalizeFixStrategyUrl, parseHtml } from '@/lib/fix-strategies/shared'
import { extractInternalFetchableAnchors } from '@/lib/fix-strategies/topic-1/extract-anchors'
import { visibleWordCount } from './shell'

/** Raw HTML with less than this share of the rendered words is missing the page's content. */
export const RAW_WORDS_MIN_SHARE = 0.3
/** Below this many words added by JavaScript, the share says nothing (a short page, a cookie notice). */
export const MIN_EXTRA_RENDERED_WORDS = 50
/** The rendered page must link to at least this many of its own pages before "no links in the raw HTML" counts. */
export const MIN_RENDERED_INTERNAL_LINKS = 3

export type PageFacts = {
  words: number
  title: string | null
  h1: string | null
  canonical: string | null
  /** The robots rules as stated (meta tags; the header is the same either way). */
  robots: string | null
  noindex: boolean
  /** Different pages of the same site linked with a crawlable <a href>. */
  links: number
  /** schema.org types in JSON-LD, at most 10. */
  structuredData: string[]
}

export type PageSummary = {
  raw: PageFacts
  /** null: the page was not rendered, so nothing is compared. */
  rendered: PageFacts | null
  /** Up to 5 internal links that exist only after JavaScript. */
  linksOnlyRendered?: string[]
  /** Why a render that was tried gave nothing. */
  renderError?: string
}

const clean = (s: string | null | undefined): string | null => s?.replace(/\s+/g, ' ').trim().slice(0, 300) || null

export function internalLinks(html: string, url: string): Set<string> {
  const self = normalizeFixStrategyUrl(url)
  const out = new Set<string>()
  for (const a of extractInternalFetchableAnchors(html, url)) {
    const to = normalizeFixStrategyUrl(a.href, url)
    if (to && to !== self) out.add(to)
  }
  return out
}

function jsonLdTypes(texts: string[]): string[] {
  const types = new Set<string>()
  const walk = (v: unknown, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 6) return
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1))
    const o = v as Record<string, unknown>
    for (const t of [o['@type']].flat()) if (typeof t === 'string') types.add(t.slice(0, 60))
    walk(o['@graph'], depth + 1)
  }
  for (const t of texts) {
    try {
      walk(JSON.parse(t), 0)
    } catch {
      types.add('(unreadable)')
    }
  }
  return [...types].sort().slice(0, 10)
}

export function readPageFacts(html: string, url: string, xRobotsTag?: string | null): PageFacts {
  const doc = parseHtml(html)
  const headers = new Headers(xRobotsTag ? { 'x-robots-tag': xRobotsTag } : {})
  const robots = extractPageRobotsDirectives(headers, html, 'text/html')
  const scripts = [...doc.headElements('script'), ...doc.bodyElements('script')]
  return {
    words: visibleWordCount(html),
    title: clean(doc.titleText()),
    h1: clean(doc.bodyElements('h1')[0]?.textContent),
    canonical: extractHtmlCanonical(html, url, 'text/html'),
    robots: clean([robots.metaRobots?.raw, robots.metaGooglebot && `googlebot: ${robots.metaGooglebot.raw}`].filter(Boolean).join('; ')),
    noindex: robots.hasNoindex,
    links: internalLinks(html, url).size,
    structuredData: jsonLdTypes(
      scripts.filter((s) => /^application\/ld\+json\b/i.test((s.attrs.type ?? '').trim())).map((s) => s.textContent),
    ),
  }
}

export function summarisePage(input: { url: string; rawHtml: string; renderedHtml: string | null; xRobotsTag?: string | null }): PageSummary {
  const raw = readPageFacts(input.rawHtml, input.url, input.xRobotsTag)
  if (!input.renderedHtml) return { raw, rendered: null }
  return withRendered({ raw, rendered: null }, internalLinks(input.rawHtml, input.url), input.renderedHtml, input.url, input.xRobotsTag)
}

/** Add the rendered side to a page whose raw facts are already saved. */
export function withRendered(
  summary: PageSummary,
  rawLinks: ReadonlySet<string>,
  renderedHtml: string,
  url: string,
  xRobotsTag?: string | null,
): PageSummary {
  const only = [...internalLinks(renderedHtml, url)].filter((l) => !rawLinks.has(l)).slice(0, 5)
  return { raw: summary.raw, rendered: readPageFacts(renderedHtml, url, xRobotsTag), ...(only.length ? { linksOnlyRendered: only } : {}) }
}

export type JsOnlyReason = 'robots' | 'canonical' | 'links' | 'content' | 'title' | 'h1'

/** Reasons that change what is indexed or found, not only how much can be read. */
export const INDEXING_REASONS: ReadonlySet<JsOnlyReason> = new Set(['robots', 'canonical', 'links'])

const sameText = (a: string | null, b: string | null) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase()

/** Is the page's main text missing from the raw HTML? */
export function contentMissing(raw: PageFacts, rendered: PageFacts): boolean {
  return rendered.words - raw.words >= MIN_EXTRA_RENDERED_WORDS && raw.words < rendered.words * RAW_WORDS_MIN_SHARE
}

/** What only exists, or differs, after JavaScript. Empty = nothing to report. */
export function jsOnlyReasons(url: string, s: PageSummary): JsOnlyReason[] {
  const { raw, rendered } = s
  if (!rendered) return []
  const out: JsOnlyReason[] = []
  if (raw.noindex !== rendered.noindex) out.push('robots')
  // A canonical that JavaScript adds and that names the page itself changes nothing.
  const declared = (c: string | null) => c ?? normalizeFixStrategyUrl(url)
  if (declared(raw.canonical) !== declared(rendered.canonical)) out.push('canonical')
  if (raw.links === 0 && rendered.links >= MIN_RENDERED_INTERNAL_LINKS) out.push('links')
  if (contentMissing(raw, rendered)) out.push('content')
  if (!sameText(raw.title, rendered.title)) out.push('title')
  if (!sameText(raw.h1, rendered.h1)) out.push('h1')
  return out
}
