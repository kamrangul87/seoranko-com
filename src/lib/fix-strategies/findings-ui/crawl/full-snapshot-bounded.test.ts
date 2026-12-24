import { afterEach, describe, expect, it, vi } from 'vitest'
import { advancePostCrawlPhases, sampleDuplicateUrlPages, crawlFetchCache } from './post-crawl'
import { buildInternalLinkGraph } from '@/lib/fix-strategies/shared/internal-link-graph'
import { serializeLinkGraph } from './post-crawl-serialize'

const origin = 'https://shop.example.test'
const urls = Array.from({ length: 167 }, (_, i) =>
  i % 3 === 0 ? `${origin}/product/item-${i}/` : i % 3 === 1 ? `${origin}/product-category/c-${i}/` : `${origin}/p-${i}/`,
)
const html = (i: number) =>
  `<!doctype html><html lang="en"><head><title>Item ${i}</title><link rel="canonical" href="${urls[i]}"></head><body><nav>${urls
    .slice(0, 40)
    .map((u, k) => `<a href="${u}">L${k}</a>`)
    .join('')}</nav><h1>Item ${i}</h1><p>${'text '.repeat(400)}</p></body></html>`

afterEach(() => vi.unstubAllGlobals())

describe('full_snapshot duplicate-URL probes are bounded', () => {
  it('finishes a 167-page shop inside the phase budget and never re-requests crawled URLs', async () => {
    const requested: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input)
      requested.push(url)
      await new Promise((r) => setTimeout(r, 50))
      // The server redirects every opposite variant to the crawled form.
      return new Response(null, { status: 301, headers: { location: url.endsWith('/') ? url.slice(0, -1) : `${url}/` } })
    })
    const pages = urls.map((u, i) => ({ url: u, html: html(i), status: 200, clientOnly: false, inSitemap: true }))
    const graph = buildInternalLinkGraph({
      originUrl: origin,
      pages: pages.map((p) => ({ url: p.url, html: p.html, status: 200, inSitemap: true })),
    })
    const t = Date.now()
    await advancePostCrawlPhases({
      origin,
      pages,
      phase: 'full_snapshot',
      cursor: null,
      sitemapInspection: null,
      linkGraph: serializeLinkGraph(graph),
      deadlineAt: Date.now() + 60_000,
    } as never)
    expect(Date.now() - t).toBeLessThan(60_000)
    const crawled = new Set(urls)
    expect(requested.filter((u) => crawled.has(u))).toEqual([])
    expect(requested.length).toBeLessThanOrEqual(2 * 12 * 2)
  }, 120_000)

  it('samples across path templates', () => {
    const s = sampleDuplicateUrlPages(urls.map((url) => ({ url })), 12)
    expect(s).toHaveLength(12)
    const segs = new Set(s.map((p) => new URL(p.url).pathname.split('/')[1]))
    expect(segs.has('product')).toBe(true)
    expect(segs.has('product-category')).toBe(true)
  })

  it('exact cache keeps /x and /x/ apart', async () => {
    const c = crawlFetchCache([{ url: `${origin}/a/`, html: '<p>x</p>', status: 200, clientOnly: false } as never], { exact: true })
    const real = vi.fn(async () => new Response(null, { status: 301 }))
    const f = c.wrap(real as never)
    expect((await f(`${origin}/a/`)).status).toBe(200)
    expect((await f(`${origin}/a`)).status).toBe(301)
    expect(real).toHaveBeenCalledTimes(1)
  })
})
