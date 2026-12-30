import { describe, expect, it } from 'vitest'
import { detectCrawlDepth } from './detect'
import { MAX_NORMAL_CLICK_DEPTH } from './reportable'
import { buildInternalLinkGraph } from '@/lib/fix-strategies/shared/internal-link-graph'
import { normalizeFixStrategyUrl } from '@/lib/fix-strategies/shared/url-normalize'

const O = 'https://shop.example.test'
const page = (path: string, links: string[]) => ({
  url: `${O}${path}`,
  html: links.map((h) => `<a href="${h}">x</a>`).join(''),
  status: 200,
  inSitemap: true,
})
/** / → /1/ → /2/ → … → /7/, each also linking the cart, an image and a sorted copy of itself. */
const PAGES = Array.from({ length: 8 }, (_, i) =>
  page(i === 0 ? '/' : `/${i}/`, [`/${i + 1}/`, ...(i >= 5 ? ['/cart/', '/wp-content/uploads/sofa.webp', `/${i}/?orderby=price`] : [])]),
)

describe('topic 45: click depth', () => {
  const graph = buildInternalLinkGraph({ originUrl: O, pages: [...PAGES, page('/cart/', []), page('/wp-content/uploads/sofa.webp', [])] })
  const crawled = new Set(PAGES.map((p) => normalizeFixStrategyUrl(p.url)!))
  const reported = (measuredUrls?: Set<string>) => detectCrawlDepth({ graph, measuredUrls }).metrics.map((m) => ({ url: m.pageUrl!, depth: m.depth }))

  it('reports only pages more than 4 clicks away', () => {
    expect(MAX_NORMAL_CLICK_DEPTH).toBe(4)
    expect(reported(crawled).map((r) => r.depth).sort()).toEqual([5, 6, 7])
  })

  it('never lists an image, a cart page or a URL the crawl did not read', () => {
    // Without the page list the cart and image are still in the graph, 6 clicks away.
    const urls = [...reported(crawled), ...reported()].map((r) => r.url)
    expect(urls.filter((u) => /cart|webp/.test(u))).toEqual([])
    expect(reported(crawled).filter((r) => r.url.includes('orderby'))).toEqual([])
  })

  it('never counts more pages than were crawled', () => {
    for (let n = 1; n <= PAGES.length; n++) {
      const some = new Set(PAGES.slice(-n).map((p) => normalizeFixStrategyUrl(p.url)!))
      expect(reported(some).length).toBeLessThanOrEqual(some.size)
    }
  })
})
