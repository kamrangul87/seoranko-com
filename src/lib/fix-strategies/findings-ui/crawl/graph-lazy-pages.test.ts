/**
 * Regression (fixture e2e failing 25–28 Dec): since page HTML is loaded
 * lazily (#306), persist_graph read the empty `input.pages` instead of the
 * loaded pages, so every crawl stored a link graph with 0 edges — click
 * depth (topic 45) emitted nothing and orphan / duplicate-URL link signals
 * ran on an empty graph.
 */
import { describe, expect, it, vi } from 'vitest'
import { advancePostCrawlPhases } from './post-crawl'

const O = 'https://shop.example.test'
const page = (path: string, links: string[]) => ({
  url: `${O}${path}`,
  html: `<html><body><h1>${path}</h1>${links.map((l) => `<a href="${l}">${l}</a>`).join('')}</body></html>`,
  status: 200,
  clientOnly: false,
  inSitemap: true,
})

describe('persist_graph with lazily loaded pages', () => {
  it('builds the link graph from the loaded pages, not the empty initial list', async () => {
    const pages = [page('/', ['/a/', '/b/']), page('/a/', ['/']), page('/b/', ['/a/'])]
    const loadPages = vi.fn(async () => ({ pages, jobs: [] }))
    const r = await advancePostCrawlPhases({
      origin: O,
      pages: [],
      pagesLoaded: false,
      loadPages,
      phase: 'persist_graph',
      cursor: null,
      sitemapInspection: null,
      linkGraph: null,
      deadlineAt: Date.now() + 30_000,
    } as never)
    expect(loadPages).toHaveBeenCalledTimes(1)
    const graph = (r as { linkGraph: { edges: unknown[] } | null }).linkGraph
    expect(graph?.edges.length).toBeGreaterThanOrEqual(4)
  })
})
