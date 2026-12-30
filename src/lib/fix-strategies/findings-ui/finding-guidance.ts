/**
 * What the finding detail page tells the owner, in plain words:
 *  - change:      the concrete before → after (or null: no box is shown)
 *  - whyNotFixed: the real reason SEORANKO didn't fix it, per case
 *  - whatToDo:    the concrete next step
 *  - sources:     only the sources mapped to this finding's code
 *
 * Never shows internal placeholders ("Review required: human-review").
 * Names no third-party product; platforms are the site's own (detected from
 * its HTML), never a default.
 */

import { jsOnlyEvidence, whatToDoText } from '@/lib/fix-strategies/topic-75/copy'
import { findingClassEntry, type FindingSource } from './finding-class'
import type { SourceCitation } from './types'

export type FixContext = {
  /** Active site connection type ('github', 'wordpress', …) or null. */
  connection: string | null
  /** Platform detected from the site's HTML on the latest crawl. */
  platform: string | null
}

export type FindingGuidanceInput = {
  topicId: string
  kind: string
  verdict: string
  bucket: string
  autoFixable: boolean
  pageUrl: string | null
  affectedUrlCount: number
  proposedDiff: { summary?: string; before?: string | null; after?: string | null } | null
  evidenceValues: Record<string, unknown> | null
}

export type FindingGuidance = {
  change: { label: string; before: string; after: string } | null
  whyNotFixed: string | null
  whatToDo: string | null
  sources: SourceCitation[]
}

const NOINDEX_KINDS = new Set([
  'broken-internal-link/200-noindex',
  'indexability/noindex-should-index',
])
const DEAD_LINK_KINDS = new Set(['broken-internal-link/404', 'broken-internal-link/410'])

function path(u: string | null | undefined): string {
  if (!u) return 'this page'
  try {
    const x = new URL(u)
    return x.pathname + x.search
  } catch {
    return u
  }
}

function platformName(p: string | null): string | null {
  if (!p) return null
  const k = p.toLowerCase()
  if (k.includes('wordpress') || k.includes('woocommerce')) return 'WordPress'
  if (k.includes('shopify')) return 'Shopify'
  if (k.includes('wix')) return 'Wix'
  if (k.includes('squarespace')) return 'Squarespace'
  if (k.includes('webflow')) return 'Webflow'
  if (k.includes('next')) return 'Next.js'
  return p.charAt(0).toUpperCase() + p.slice(1)
}

/** The URL the finding is about (link target for link findings). */
export function findingTargetUrl(f: Pick<FindingGuidanceInput, 'kind' | 'pageUrl' | 'evidenceValues'>): string | null {
  const ev = f.evidenceValues ?? {}
  if (f.kind.startsWith('broken-internal-link/') || f.kind === 'internal-links/broken') {
    const href = ev.href
    if (typeof href === 'string' && href) {
      try {
        return new URL(href, f.pageUrl ?? undefined).href
      } catch {
        return href
      }
    }
  }
  if (typeof ev.loc === 'string') return ev.loc
  return f.pageUrl
}

function linkingPages(f: FindingGuidanceInput): number {
  const members = (f.evidenceValues?.memberUrls as unknown[] | undefined) ?? []
  return Math.max(f.affectedUrlCount || 0, Array.isArray(members) ? members.length : 0, 1)
}

function isPlaceholder(d: FindingGuidanceInput['proposedDiff'], verdict: string): boolean {
  if (!d) return true
  if (typeof d.summary === 'string' && /^Review required:/i.test(d.summary)) return true
  if (d.after != null && d.after.trim() === verdict) return true
  return !d.before && !d.after
}

function concreteChange(f: FindingGuidanceInput): FindingGuidance['change'] {
  const target = findingTargetUrl(f)
  if (NOINDEX_KINDS.has(f.kind)) {
    return { label: `Robots setting on ${path(target)}`, before: 'noindex', after: 'index' }
  }
  if (!isPlaceholder(f.proposedDiff, f.verdict)) {
    const d = f.proposedDiff!
    return {
      label: d.summary && !/^Review required/i.test(d.summary) ? d.summary : `Change on ${path(f.pageUrl)}`,
      before: d.before ?? '(nothing)',
      after: d.after ?? '(removed)',
    }
  }
  return null
}

function decisionFor(f: FindingGuidanceInput): string | null {
  const target = path(findingTargetUrl(f))
  if (NOINDEX_KINDS.has(f.kind)) {
    return `Needs your decision: should ${target} appear in Google? A noindex can be deliberate (for example an empty category), so SEORANKO won't remove it without you.`
  }
  if (DEAD_LINK_KINDS.has(f.kind) && !f.autoFixable) {
    return `Needs your decision: where should links to ${target} go now? SEORANKO can't tell which page replaces it.`
  }
  if (f.kind === 'broken-internal-link/soft-404' || f.kind === 'soft-404/potential' || f.kind === 'indexability/potential-soft-404') {
    return `Needs your decision: is ${target} meant to have content? It looks like an error page to Google.`
  }
  if (f.kind.startsWith('canonical/') && !f.autoFixable) {
    return `Needs your decision: which URL should Google index for ${path(f.pageUrl)}?`
  }
  if (f.kind === 'internal-links/orphan-pages') {
    return `Needs your decision: which page should link to ${path(f.pageUrl)}?`
  }
  return null
}

function platformReason(ctx: FixContext | null | undefined): string | null {
  if (!ctx) return null
  if (ctx.connection === 'github') return null
  const name = platformName(ctx.platform)
  if (name && name !== 'Next.js') return `${name} site: automatic fixes aren't available yet.`
  if (!ctx.connection) {
    return "Site not connected: connect your site's code repository so SEORANKO can open a fix for you to review."
  }
  return `Automatic fixes aren't available yet for sites connected through ${ctx.connection}.`
}

function whyNotFixed(f: FindingGuidanceInput, ctx: FixContext | null | undefined, fallback: string | null): string | null {
  if (jsOnlyEvidence(f.kind, f.evidenceValues)) {
    return 'This changes how your site is built, so SEORANKO shows you the fix but doesn’t make it for you.'
  }
  if (f.bucket !== 'actionable') {
    return "This doesn't stop Google indexing your site, so SEORANKO doesn't change it."
  }
  if (f.autoFixable) return null
  const parts = [decisionFor(f), platformReason(ctx)].filter((x): x is string => !!x)
  if (parts.length > 0) return parts.join(' ')
  return fallback
}

function whatToDo(f: FindingGuidanceInput, ctx: FixContext | null | undefined): string | null {
  const target = path(findingTargetUrl(f))
  const n = linkingPages(f)
  const linkers = n === 1 ? '1 page that links' : `${n} pages that link`
  const platform = platformName(ctx?.platform ?? null)
  const js = jsOnlyEvidence(f.kind, f.evidenceValues)
  if (js) return whatToDoText(js)
  if (f.bucket !== 'actionable') return 'Nothing needed for indexing. Improve it when convenient.'
  if (NOINDEX_KINDS.has(f.kind)) {
    const how =
      platform === 'WordPress'
        ? `in WordPress, edit ${target}, open its SEO settings and allow search engines to show it (remove "noindex")`
        : platform === 'Shopify'
          ? `in Shopify, remove the noindex for ${target} (theme code or the app that adds it)`
          : `remove the noindex from ${target} (its robots meta tag or X-Robots-Tag header)`
    const keep =
      f.kind === 'broken-internal-link/200-noindex'
        ? ` If it should stay out of Google, remove the links to it from the ${linkers} to it, or mark this finding OK.`
        : ' If it should stay out of Google, mark this finding OK.'
    return `If ${target} should be in Google: ${how}, then run a new crawl.${keep}`
  }
  if (DEAD_LINK_KINDS.has(f.kind)) {
    return `Change or remove the link to ${target} on the ${linkers} to it, or restore that page (or redirect it to its replacement). Then run a new crawl.`
  }
  if (f.kind === 'broken-internal-link/soft-404' || f.kind === 'soft-404/potential' || f.kind === 'indexability/potential-soft-404') {
    return `Give ${target} real content, or make it return 404/410 if it's gone and update the links to it. Then run a new crawl.`
  }
  if (f.kind === 'canonical/points-elsewhere' || f.kind === 'canonical/target-not-200' || f.kind === 'canonical/soft-404-target') {
    return `Point the canonical tag on ${path(f.pageUrl)} at a live page that should be indexed (usually its own URL). Then run a new crawl.`
  }
  if (f.kind === 'canonical/multiple-tags') {
    return `Keep one canonical tag on ${path(f.pageUrl)} and remove the others. Then run a new crawl.`
  }
  if (f.kind === 'sitemap/not-indexable') {
    return `Remove ${target} from your sitemap, or fix the page so it loads and can be indexed. Then run a new crawl.`
  }
  if (f.kind === 'internal-links/orphan-pages') {
    return `Add a link to ${path(f.pageUrl)} from a related page (or your menu), then run a new crawl.`
  }
  if (f.kind.startsWith('redirect/')) {
    return `Point the redirect for ${path(f.pageUrl)} straight at a live page. Then run a new crawl.`
  }
  if (f.kind.startsWith('robots/')) {
    return 'Fix robots.txt as described above so Google can crawl the site, then run a new crawl.'
  }
  return f.autoFixable ? 'Use "Fix my site" to open the fix for review.' : 'Review the evidence above, make the change on your site, then run a new crawl.'
}

let syntheticId = 9000
const SOURCE_IDS = new Map<string, number>()
function citation(s: FindingSource): SourceCitation {
  let id = SOURCE_IDS.get(s.url)
  if (id == null) {
    id = syntheticId++
    SOURCE_IDS.set(s.url, id)
  }
  return { sourceId: id, url: s.url, section: s.title, requirement: s.title, verifiedOn: '' }
}

/** Sources mapped to this finding's code only; null when the code is unknown. */
export function sourcesForFindingCode(kind: string, topicId: string): SourceCitation[] | null {
  const e = findingClassEntry(kind, topicId)
  if (!e) return null
  return [e.source, ...(e.extraSources ?? [])].map(citation)
}

export function findingGuidance(
  f: FindingGuidanceInput,
  ctx?: FixContext | null,
  opts?: { fallbackWhy?: string | null; fallbackSources?: SourceCitation[] },
): FindingGuidance {
  return {
    change: concreteChange(f),
    whyNotFixed: whyNotFixed(f, ctx, opts?.fallbackWhy ?? null),
    whatToDo: whatToDo(f, ctx),
    sources: sourcesForFindingCode(f.kind, f.topicId) ?? opts?.fallbackSources ?? [],
  }
}
