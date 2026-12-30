/**
 * Topic 75: content that exists only after JavaScript has run. Compares the
 * saved facts of a page's raw HTML with those of its rendered DOM (page-facts.ts)
 * and reports one finding per template. A page that was not rendered is never
 * judged. Dossier: docs/fix-strategies/content__only_after_javascript.md
 */
import { INDEXING_REASONS, jsOnlyReasons, type JsOnlyReason, type PageFacts, type PageSummary } from '@/lib/crawl-render/page-facts'

export type Topic75Page = { url: string; summary: PageSummary }

export type JsOnlyExample = {
  url: string
  reasons: JsOnlyReason[]
  raw: PageFacts
  rendered: PageFacts
  linksOnlyRendered?: string[]
}

export type JsOnlyEvidence = {
  examples: JsOnlyExample[]
  /** Pages of the site compared before and after JavaScript, and pages crawled. */
  comparedPages: number
  crawledPages: number
  framework: string | null
}

export type Topic75Finding = {
  kind: 'content/only-after-javascript'
  verdict: 'human-review-js-only-indexing' | 'human-review-js-only-content'
  severity: 'high' | 'moderate'
  pageUrl: string
  declarationSite: string
  detail: string
  autoFixable: false
  evidence: JsOnlyEvidence
}

/** Affected pages shown with their numbers. */
export const MAX_EXAMPLES = 5

/** Pages of one client-side app share a template; other pages share one per first path segment. */
export function templateOf(page: Topic75Page): string {
  const app = page.summary.app
  if (app?.mount && app.framework !== 'next' && app.framework !== 'nuxt' && app.framework !== 'gatsby') {
    return `app:${app.framework ?? 'client'}#${app.mount}`
  }
  try {
    return `path:/${new URL(page.url).pathname.split('/').filter(Boolean)[0] ?? ''}`
  } catch {
    return 'path:/'
  }
}

const share = (e: JsOnlyExample) => e.raw.words / Math.max(1, e.rendered.words)

export function detectJsOnlyContent(input: { pages: Topic75Page[] }): Topic75Finding[] {
  const compared = input.pages.filter((p) => p.summary.rendered)
  const groups = new Map<string, { indexing: boolean; template: string; framework: string | null; pages: JsOnlyExample[] }>()
  for (const p of compared) {
    const reasons = jsOnlyReasons(p.url, p.summary)
    if (reasons.length === 0) continue
    const indexing = reasons.some((r) => INDEXING_REASONS.has(r))
    const template = templateOf(p)
    const key = `${indexing}|${template}`
    const group = groups.get(key) ?? { indexing, template, framework: p.summary.app?.framework ?? null, pages: [] }
    groups.set(key, group)
    group.pages.push({
      url: p.url,
      reasons,
      raw: p.summary.raw,
      rendered: p.summary.rendered!,
      ...(p.summary.linksOnlyRendered ? { linksOnlyRendered: p.summary.linksOnlyRendered } : {}),
    })
  }
  return [...groups.values()].flatMap((g) => {
    g.pages.sort((a, b) => share(a) - share(b) || a.url.localeCompare(b.url))
    const evidence: JsOnlyEvidence = {
      examples: g.pages.slice(0, MAX_EXAMPLES),
      comparedPages: compared.length,
      crawledPages: input.pages.length,
      framework: g.framework,
    }
    return g.pages.map((p) => ({
      kind: 'content/only-after-javascript' as const,
      verdict: g.indexing ? ('human-review-js-only-indexing' as const) : ('human-review-js-only-content' as const),
      severity: g.indexing ? ('high' as const) : ('moderate' as const),
      pageUrl: p.url,
      declarationSite: `template:75:${g.template}`,
      detail: 'Part of this page exists only after JavaScript has run.',
      autoFixable: false as const,
      evidence,
    }))
  })
}
