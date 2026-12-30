/**
 * Renders the few pages the raw-vs-rendered comparison still needs, then
 * reports topic 75. The crawl itself renders only pages that look empty, so
 * without this a server-rendered-looking page that JavaScript changes would
 * never be compared. The render is used for the comparison alone: no other
 * check sees it. Each result is saved at once, so a stopped tick resumes.
 */
import type { PageSummary } from '@/lib/crawl-render/page-facts'
import { internalLinks, withRendered } from '@/lib/crawl-render/read-facts'
import { detectJsOnlyContent, templateOf, type Topic75Finding } from '@/lib/fix-strategies/topic-75'
import { CRAWL_RENDER_WORST_CASE_MS, type CrawlJobSummary } from './constants'

/** Pages rendered for the comparison per crawl: the key pages first, then one per template. */
export const JS_COMPARE_MAX_RENDERS = 25
/** Ticks that may end without time for a render before the crawl goes on without it. A new tick has over 200 s. */
export const JS_COMPARE_MAX_YIELDS = 5
/** This many failed renders in a row means the browser, not the pages. */
export const JS_COMPARE_MAX_FAILURES_IN_A_ROW = 3

export type JsContentDeps = {
  /** Homepage and the pages the owner watches. */
  keyPages: () => Promise<string[]>
  render: (url: string) => Promise<{ ok: true; html: string } | { ok: false; error: string }>
  save: (jobId: string, summary: PageSummary) => Promise<void>
}

/** Sitemaps and feeds are crawled too; there is nothing to run in them. */
const isHtml = (doc: string | undefined) => doc != null && /<!doctype html|<(html|head|body)\b/i.test(doc)

const same = (u: string) => u.replace(/#.*$/, '').replace(/\/$/, '')

export function pagesToCompare<T extends { url: string; summary: PageSummary }>(pages: T[], keyPages: string[]): T[] {
  const tried = (p: T) => p.summary.rendered != null || p.summary.renderError != null
  const keys = keyPages.map(same)
  const key = keys.flatMap((k) => pages.find((p) => same(p.url) === k) ?? [])
  const seen = new Set([...pages.filter(tried), ...key].map(templateOf))
  const templates: T[] = []
  for (const p of pages) {
    const t = templateOf(p)
    if (seen.has(t) || p.summary.raw.noindex) continue
    seen.add(t)
    templates.push(p)
  }
  const used = pages.filter((p) => p.summary.compareRender).length
  return [...new Set([...key, ...templates])].filter((p) => !tried(p)).slice(0, Math.max(0, JS_COMPARE_MAX_RENDERS - used))
}

export async function runJsContentPhase(input: {
  jobs: CrawlJobSummary[]
  /** Raw HTML (or its digest) by page URL: the source of the raw links. */
  htmlByUrl: Map<string, string>
  deadlineAt: number
  deps?: JsContentDeps
  now?: () => number
  /** Ticks this phase already gave up for lack of time. */
  yields?: number
}): Promise<{ done: boolean; findings: Topic75Finding[] }> {
  const now = input.now ?? Date.now
  const byUrl = new Map<string, { url: string; job: CrawlJobSummary; summary: PageSummary }>()
  for (const job of input.jobs) {
    const url = job.finalUrl || job.url
    const ok = job.status === 'crawled' && job.httpStatus != null && job.httpStatus >= 200 && job.httpStatus < 300
    if (ok && job.pageSummary && isHtml(input.htmlByUrl.get(url)) && !byUrl.has(url)) byUrl.set(url, { url, job, summary: job.pageSummary })
  }
  const pages = [...byUrl.values()]
  if (input.deps && pages.length) {
    let failures = 0
    for (const page of pagesToCompare(pages, await input.deps.keyPages())) {
      if (input.deadlineAt - now() < CRAWL_RENDER_WORST_CASE_MS) {
        if ((input.yields ?? 0) < JS_COMPARE_MAX_YIELDS) return { done: false, findings: [] }
        // Never hold a crawl up: the pages left are shown as not compared.
        console.warn('[js-content] no tick had time for a render, the rest is not compared', { url: page.url })
        break
      }
      const r = await input.deps.render(page.url)
      page.summary = r.ok
        ? {
            ...withRendered(page.summary, internalLinks(input.htmlByUrl.get(page.url) ?? '', page.url), r.html, page.url, page.job.xRobotsTag),
            compareRender: true,
          }
        : { ...page.summary, renderError: r.error.slice(0, 200), compareRender: true }
      await input.deps.save(page.job.id, page.summary)
      page.job.pageSummary = page.summary
      failures = r.ok ? 0 : failures + 1
      if (failures >= JS_COMPARE_MAX_FAILURES_IN_A_ROW) {
        console.error('[js-content] comparison stopped: the browser keeps failing', { error: page.summary.renderError })
        break
      }
    }
  }
  return { done: true, findings: detectJsOnlyContent({ pages }) }
}
