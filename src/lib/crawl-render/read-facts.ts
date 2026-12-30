/**
 * Reads PageFacts from HTML. Pure; no network. Server only in practice: it
 * brings the HTML parser, which page-facts.ts (used by the UI) must not.
 */
import { extractHtmlCanonical, extractPageRobotsDirectives, normalizeFixStrategyUrl, parseHtml } from '@/lib/fix-strategies/shared'
import { extractInternalFetchableAnchors } from '@/lib/fix-strategies/topic-1/extract-anchors'
import type { Framework, PageFacts, PageSummary } from './page-facts'
import { detectSpaShell, visibleWordCount } from './shell'

const clean = (s: string | null | undefined): string | null => s?.replace(/\s+/g, ' ').trim().slice(0, 300) || null

/** Deterministic, from the script URLs and mount node in the raw HTML. */
export function detectApp(html: string): NonNullable<PageSummary['app']> | null {
  const { mountNode, bundleScripts } = detectSpaShell(html)
  const has = (re: RegExp) => re.test(html)
  const framework: Framework | null = has(/\/_next\/static\//)
    ? 'next'
    : has(/\/_nuxt\//)
      ? 'nuxt'
      : has(/id=["']___gatsby["']/)
        ? 'gatsby'
        : has(/<app-root\b|\bng-version=/)
          ? 'angular'
          : has(/<script\b(?=[^>]*type=["']module["'])[^>]*src=["'][^"']*\/assets\/[^"']+\.js/i)
            ? 'vite'
            : has(/src=["'][^"']*\/static\/js\/main\.[^"']*\.js/) && mountNode === 'root'
              ? 'react'
              : has(/src=["'][^"']*\/js\/chunk-vendors\.[^"']*\.js/)
                ? 'vue'
                : null
  if (!framework && !(mountNode && bundleScripts > 0)) return null
  return { framework, mount: mountNode }
}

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
  const app = detectApp(input.rawHtml)
  const summary: PageSummary = { raw, ...(app ? { app } : {}), rendered: null }
  if (!input.renderedHtml) return summary
  return withRendered(summary, internalLinks(input.rawHtml, input.url), input.renderedHtml, input.url, input.xRobotsTag)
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
  return { raw: summary.raw, ...(summary.app ? { app: summary.app } : {}), rendered: readPageFacts(renderedHtml, url, xRobotsTag), ...(only.length ? { linksOnlyRendered: only } : {}) }
}
