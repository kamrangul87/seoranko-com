/**
 * The site-wide checks must say exactly the same from a page's digest as from
 * its HTML. Set PAGE_DIGEST_SITE=<folder of saved .html files, first line
 * "<!-- url -->"> to compare a real site as well.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WholeSitePageInput } from './run-detectors'

const gsc = vi.hoisted(() => ({ ctx: null as unknown }))
vi.mock('@/lib/fix-strategies/shared/gsc-detect-context', async (original) => ({
  ...(await original<object>()),
  loadGscDetectContext: async () => gsc.ctx,
}))
// Politeness and re-check pauses mean nothing against a stub.
vi.mock('./rate-limit', async (original) => ({ ...(await original<object>()), acquireHostFetchSlot: async () => () => undefined }))
vi.mock('@/lib/compliance/load-privacy-settings', () => ({ loadPrivacySiteSettings: async () => ({ jurisdiction: 'GB' }) }))
vi.mock('@/lib/gsc/googles-view', async (original) => ({
  ...(await original<object>()),
  collectLiveEvidenceForInspections: async () => new Map(),
}))

const { collectAllPostCrawlEmits } = await import('./post-crawl')
const { buildPageDigest } = await import('./page-digest')
const { compactStoredHtml } = await import('./html-compact')

const ORIGIN = 'https://shop.example'
const FILLER = '<div class="card"><p>Solid oak with a hand-rubbed finish, made to order in four weeks.</p><svg><path d="M0 0"/></svg></div>'.repeat(120)

const html = (o: { head?: string; body: string; lang?: string }) =>
  `<!DOCTYPE html>\n<html lang="${o.lang ?? 'en'}"><head><meta charset="utf-8"><style>.a{color:red}</style>
<link rel="stylesheet" href="/theme/site.css"><link rel="preload" href="/f.woff2" as="font">
<script src="/theme/blocked.js"></script><script>window.dataLayer=[];document.cookie="_ga=1"</script>${o.head ?? ''}</head>
<body>${o.body}${FILLER}
<nav><a class="x" href="/">Home</a><a href=/shop/?a=1&b=2>Shop</a><a href='/old'>Old</a><a title="a > b" href="/shop/oak">Oak</a>
<a href="https://other.example/">Other</a><a href="mailto:hi@shop.example">Mail</a><a onclick="go()">Go</a></nav>
<script type="text/template"><li><a class="t" href="/from-template">x</a></li></script>
<noscript><a href="/from-noscript">x</a></noscript><!-- <a href="/from-comment--x">x</a> -->
<footer><a href="/legal"><span>Privacy</span> policy</a></footer><script async src="https://www.googletagmanager.com/gtag/js?id=G-1"></script></body></html>`

const SITE: Record<string, string> = {
  '/': html({ head: '<title>Shop &amp; more</title><link rel="canonical" href="/"><meta name="description" content="d">', body: '<h1>Shop <em>now</em></h1>' }),
  '/shop': html({ head: '<title>Same</title><meta name="description" content="Same d"><link rel="canonical" href="https://shop.example/hidden">', body: '<h1>A</h1>' }),
  '/shop/oak': html({ head: '<title>Same</title><meta name="description" content="Same d"><link rel="alternate" hreflang="de" href="/de"><link rel="alternate" hreflang="xx-YY" href="/hidden">', body: '<h1>B</h1>' }),
  '/hidden': html({ head: '<title>Hidden</title><meta name="robots" content="noindex">', body: '<h1>H</h1>' }),
  '/body-noindex': html({ head: '<title>Late</title><div>closes the head</div><link rel="canonical" href="/shop"><meta name="robots" content="none">', body: '<h1>L</h1>' }),
  '/blog/page/2': html({ head: '<title>Blog 2</title><link rel="canonical" href="/blog"><link rel="next" href="/blog/page/3">', body: '<h1>P</h1><a href="#page-3">3</a><button data-url="/blog/page/3">Next</button>' }),
  '/blog/quiet': '<!doctype html><html><head><title>Quiet post</title></head><body><h1>Quiet</h1><p>No links here.</p></body></html>',
  '/blog/loud': '<!doctype html><html><head><title>Quiet story</title></head><body><h1>Loud</h1><p>One <a href="/shop/">link</a>.</p></body></html>',
  '/legal': html({ head: '<title>Privacy</title>', body: `<h1>Privacy</h1><p>We are the data controller. Contact us. Your rights. We use Hotjar.</p>` }),
  '/slash/': html({ head: '<title>Slash</title>', body: '<h1>S</h1>' }),
  '/de': html({ lang: 'de', head: '<title>DE</title>', body: '<h1>DE</h1>' }),
  '/no-head': '<h1>Bare</h1><a href="/shop">x</a><meta name="robots" content="noindex">',
  '/feed': '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://shop.example/</loc></url></urlset>',
}

function stubNetwork(origin: string, byPath: Map<string, string>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(typeof input === 'object' && 'url' in input ? input.url : String(input))
      const send = (body: string, type = 'text/html', status = 200) => new Response(body, { status, headers: { 'content-type': type } })
      if (u.origin !== origin) return send('', 'text/html', 404)
      if (u.pathname === '/robots.txt') return send(`User-agent: *\nDisallow: /theme/blocked.js\nSitemap: ${origin}/sitemap.xml`, 'text/plain')
      if (u.pathname === '/sitemap.xml') {
        const urls = [...byPath.keys(), '/gone'].map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')
        return send(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`, 'application/xml')
      }
      if (u.pathname === '/old') return new Response(null, { status: 301, headers: { location: `${origin}/shop` } })
      const page = byPath.get(u.pathname) ?? byPath.get(u.pathname.replace(/\/$/, '')) ?? byPath.get(`${u.pathname}/`)
      return page ? send(page) : send('no', 'text/html', 404)
    }),
  )
}

async function compare(origin: string, site: Record<string, string>) {
  const realTimeout = globalThis.setTimeout
  vi.stubGlobal('setTimeout', (fn: () => void, ms = 0) => realTimeout(fn, ms <= 5_000 ? 0 : ms))
  const stored = Object.entries(site).map(([path, h]) => [`${origin}${path}`, compactStoredHtml(h)] as const)
  stubNetwork(origin, new Map(Object.entries(site)))
  gsc.ctx = {
    siteId: 's',
    propertyUrl: origin,
    inspections: stored.map(([url], i) => ({
      url,
      urlNormalized: url.replace(/\/$/, ''),
      coverageState: i % 2 ? 'Crawled - currently not indexed' : 'Discovered - currently not indexed',
      googleCanonical: `${origin}/shop`,
      userCanonical: url,
      verdict: 'NEUTRAL',
      lastCrawlTime: null,
      inspectedAt: '2026-12-01T00:00:00Z',
    })),
    metrics: stored.map(([url]) => ({ url, urlNormalized: url.replace(/\/$/, ''), impressions: 5000, clicks: 1 })),
  }
  const page = (url: string, h: string): WholeSitePageInput => ({
    url,
    html: h,
    status: 200,
    clientOnly: false,
    headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
  })
  const run = (pages: WholeSitePageInput[], asked?: string[][]) =>
    collectAllPostCrawlEmits(origin, pages, {
      siteId: 's',
      loadBodies: async (urls) => {
        asked?.push(urls)
        return new Map(stored.filter(([u]) => urls.includes(u)))
      },
    })
  const full = await run(stored.map(([u, h]) => page(u, h)))
  const asked: string[][] = []
  const digests = stored.map(([u, h]) => ({ u, d: buildPageDigest(h) }))
  const short = await run(digests.map(({ u, d }) => ({ ...page(u, d.html), digest: d })), asked)
  const bytes = {
    html: Math.round(stored.reduce((n, [, h]) => n + Buffer.byteLength(h), 0) / stored.length),
    digest: Math.round(digests.reduce((n, { d }) => n + Buffer.byteLength(JSON.stringify(d)), 0) / stored.length),
  }
  return { full, short, asked, bytes }
}

describe('site-wide checks on page digests', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('say the same as on the full HTML', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const { full, short, asked, bytes } = await compare(ORIGIN, SITE)
    expect(short).toEqual(full)
    // The comparison means something: most site-wide checks had something to say.
    const topics = new Set(full.map((e) => e.topicId))
    for (const t of ['1', '8', '15', '19', '21', '26', '27', '33', '42', '43', '46', '47', '57', '71', '72', 'related']) {
      expect(topics, `topic ${t}`).toContain(t)
    }
    expect(bytes.digest).toBeLessThan(bytes.html / 4)
    // Full HTML only for the policy and the duplicate-URL sample.
    expect(asked[0]).toEqual([`${ORIGIN}/legal`])
    expect(asked).toHaveLength(2)
  }, 60_000)

  const folder = process.env.PAGE_DIGEST_SITE
  it.skipIf(!folder)('say the same on a real site', async () => {
    const files = readdirSync(folder!).filter((f) => f.endsWith('.html'))
    const pages = files.map((f) => {
      const text = readFileSync(join(folder!, f), 'utf8')
      const nl = text.indexOf('\n')
      return [new URL(text.slice(5, nl - 4)), text.slice(nl + 1)] as const
    })
    vi.restoreAllMocks()
    const { full, short, bytes } = await compare(pages[0]![0].origin, Object.fromEntries(pages.map(([u, h]) => [u.pathname, h])))
    console.log({ pages: pages.length, results: full.length, bytes })
    expect(short).toEqual(full)
  }, 300_000)
})
