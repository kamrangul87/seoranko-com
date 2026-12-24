/**
 * Run 0f13283c (minsofurniture.co.uk, 24 Dec): topic_21 re-parsed a page's
 * full HTML for every (asset, referrer) pair. Theme CSS/JS is referenced by
 * every page, so 167 pages × ~60 shared assets × ~330 KB HTML ≈ 10,000 full
 * parses in one synchronous loop: the tick was killed at the 300 s limit.
 * Each page's directives are now parsed once.
 */
import { describe, expect, it } from 'vitest'
import { detectBlockedRenderResources } from './detect'
import { inspectRobotsTxtBody } from '@/lib/fix-strategies/topic-22'

const ASSETS = 60
const PAGES = 167

function shopPage(i: number): string {
  const head = Array.from({ length: ASSETS }, (_, k) =>
    k % 2 === 0
      ? `<link rel="stylesheet" href="/wp-content/themes/shop/css/part-${k}.css?ver=1">`
      : `<script src="/wp-content/plugins/shop/js/part-${k}.js?ver=1"></script>`,
  ).join('\n')
  // ~330 KB like a real WooCommerce product page (inline CSS and markup).
  const filler = `<div class="product-card"><span>Turkish-style sofa ${i}</span></div>`.repeat(4_400)
  return `<!doctype html><html><head><meta name="robots" content="index,follow">${head}<style>${'.x{color:red}'.repeat(2_000)}</style></head><body>${filler}</body></html>`
}

describe('topic 21 at shop scale', () => {
  it(`${PAGES} pages × ${ASSETS} shared assets finishes well inside a tick`, () => {
    const inspection = inspectRobotsTxtBody('User-agent: *\nDisallow: /wp-content/plugins/\n', {
      url: 'https://shop.example.test/robots.txt',
      status: 200,
      contentType: 'text/plain',
      fetchStatus: 'ok',
    })
    const pages = Array.from({ length: PAGES }, (_, i) => ({
      url: `https://shop.example.test/product/${i}/`,
      html: shopPage(i),
      indexable: true,
    }))
    expect(pages[0]!.html.length).toBeGreaterThan(300_000)
    const small = pages.slice(0, 20)
    let t = performance.now()
    detectBlockedRenderResources(small, inspection)
    const ms20 = performance.now() - t
    t = performance.now()
    const result = detectBlockedRenderResources(pages, inspection)
    const ms = performance.now() - t
    // The 30 disallowed plugin scripts are reported, each with all referrers.
    expect(result.findings).toHaveLength(ASSETS / 2)
    expect(result.findings[0]!.referencedBy).toHaveLength(PAGES)
    // Linear in pages: 167/20 ≈ 8×. The old per-(asset, referrer) parse grew
    // with pages² (≈ 70×: 20.8 s at 20 pages → ≈ 1,450 s at 167). Machine
    // speed cancels out of the ratio; the ceiling is far below the old time.
    expect(ms / Math.max(ms20, 1)).toBeLessThan(25)
    expect(ms).toBeLessThan(30_000)
  }, 600_000)
})
