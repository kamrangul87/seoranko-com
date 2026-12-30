/**
 * What a crawler that runs no JavaScript gets from a page (raw HTML), and what
 * the page has after JavaScript (rendered DOM). Pure; no network.
 */
import { normalizeFixStrategyUrl } from '@/lib/fix-strategies/shared/url-normalize'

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

/** How the page is built, when its HTML says so. */
export type Framework = 'next' | 'nuxt' | 'gatsby' | 'vite' | 'react' | 'angular' | 'vue'

export type PageSummary = {
  raw: PageFacts
  /** Pages of one client-side app share a mount node, whatever their URL. */
  app?: { framework: Framework | null; mount: string | null }
  /** null: the page was not rendered, so nothing is compared. */
  rendered: PageFacts | null
  /** Up to 5 internal links that exist only after JavaScript. */
  linksOnlyRendered?: string[]
  /** Rendered for this comparison only; every other check judged the raw HTML. */
  compareRender?: true
  /** Why a render that was tried gave nothing. */
  renderError?: string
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
