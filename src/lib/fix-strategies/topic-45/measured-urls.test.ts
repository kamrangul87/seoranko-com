import { describe, expect, it } from 'vitest'
import { detectCrawlDepth } from './detect'
import { buildInternalLinkGraph } from '@/lib/fix-strategies/shared/internal-link-graph'
import { normalizeFixStrategyUrl } from '@/lib/fix-strategies/shared/url-normalize'

describe('topic 45 — depth only for URLs the crawl attempted', () => {
  it('a linked URL the crawl never fetched gets no depth row', () => {
    const O = 'https://shop.example.test'
    const graph = buildInternalLinkGraph({
      originUrl: O,
      pages: [
        { url: `${O}/`, html: `<a href="/sofas/">Sofas</a><a href="/sofas/?orderby=price">Sort</a>`, status: 200, inSitemap: true },
        { url: `${O}/sofas/`, html: `<a href="/">Home</a>`, status: 200, inSitemap: true },
      ],
    })
    const measured = new Set([`${O}/`, `${O}/sofas/`].map((u) => normalizeFixStrategyUrl(u)!))
    const all = detectCrawlDepth({ graph }).metrics.map((m) => m.pageUrl)
    const only = detectCrawlDepth({ graph, measuredUrls: measured }).metrics.map((m) => m.pageUrl)
    expect(all.length).toBeGreaterThan(only.length)
    expect(only).toEqual([normalizeFixStrategyUrl(`${O}/sofas/`)])
  })
})
