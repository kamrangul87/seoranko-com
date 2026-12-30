/**
 * False findings a customer saw on a real shop (crawl of 30 Dec 2026), each
 * with the markup, image bytes or stored row that produced it.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EvidenceTable } from '@/components/ui/EvidenceDrawer'
import { beforeEach, describe, expect, it } from 'vitest'
import { extractStructuredData } from '../shared/structured-data-extract'
import { detectPageType } from '../shared/page-type'
import { extractAnchors } from '../topic-1/extract-anchors'
import { detectArticleSchemaMissing } from '../topic-40/detect'
import { detectLinksThroughRedirects } from '../topic-42/detect'
import { redirectEndsOnSamePage } from '../topic-42/same-page'
import { detectImgMissingDimensions } from '../topic-49'
import { detectPaginationSeriesIssues } from '../topic-71/detect'
import type { PersistedFindingRow } from './crawl/constants'
import { resetMemoryFindingsStore, useMemoryFindingsStore, type FindingsStore } from './crawl'
import { withBatchResponseMemo, type RolledPersistCandidate } from './crawl/run-detectors'
import { finishRunStorage } from './crawl/run-storage'
import { buildWhatChangedDigest } from './crawl/what-changed'
import { findingCopy } from './finding-class'
import { persistedToUiFinding } from './map-persisted'
import { attachPageStatus } from './page-status'
import { loadShownFindings } from './shown-findings'
import { findingEvidence, sinceLastCrawl } from './site-view'
import { IMAGE_SIZE_EVIDENCE_VERSION, scoreStoredFindings } from './stored-finding-rules'

const O = 'https://minsofurniture.co.uk'
const DEPS = { sleep: async () => {}, now: () => 0 }

function row(o: Partial<PersistedFindingRow>): PersistedFindingRow {
  return {
    id: 'f', siteId: 's', detectOrigin: null, userId: 'u', topicId: '45', kind: 'internal-links/crawl-depth',
    bucket: 'informational', verdict: 'metric-click-depth', severity: null, rollupKey: 'k', declarationSite: null,
    affectedUrlCount: 1, pageUrl: `${O}/`, detail: '', autoFixable: false, reportOnly: false, surfaceClass: 'informational',
    proposedDiff: null, evidenceValues: null, sourceRows: [], sourcePath: null, sourceBlobSha: null, sourceResolvedAt: null,
    sourceUnresolvedReason: null, firstSeenRunId: 'old', lastSeenRunId: 'run', firstSeenAt: '2026-12-01T00:00:00Z',
    lastSeenAt: '2026-12-30T08:53:00Z', status: 'open', resolvedAt: null, fixedAt: null, verificationAt: null,
    postFixStatus: null, regressionObservedAt: null, acceptedAt: null, acceptedBy: null, acceptedFingerprint: null, ...o,
  }
}

describe('3. a page 2 that names itself as canonical', () => {
  const html = `<!doctype html><html><head>
<meta name="robots" content="follow, index, max-snippet:-1, max-video-preview:-1, max-image-preview:large"/>
<link rel="canonical" href="${O}/sofas/page/2/" />
<link href="${O}/sofas/" rel="prev">
<link href="${O}/sofas/page/3/" rel="next">
</head><body><a href="${O}/sofas/page/3/">3</a></body></html>`

  it('gives no finding a customer sees', () => {
    const r = detectPaginationSeriesIssues({ pages: [{ url: `${O}/sofas/page/2/`, status: 200, html }] })
    expect(r.findings.map((f) => f.verdict)).not.toContain('page-canonical-to-series-first')
    const rows = [...r.findings, ...r.informational].map((f) => row({ topicId: '71', kind: f.kind, verdict: f.verdict, detail: f.detail }))
    expect(scoreStoredFindings(rows).shown).toEqual([])
  })

  it('only a real canonical to page 1 has that title', () => {
    const kind = 'pagination/series-misconfigured'
    const title = 'Paginated pages canonicalise to page 1'
    expect(findingCopy({ kind, verdict: 'page-canonical-to-series-first' })?.title).toBe(title)
    for (const verdict of ['fragment-only-pagination', 'noncrawlable-next-without-href']) {
      expect(findingCopy({ kind, verdict })?.title).not.toBe(title)
    }
  })
})

describe('4. a 300×300 image declared as 300×300', () => {
  // The first bytes of the shop's own malmo-shaker-ottoman-bed-01-300x300.webp.
  const bytes = Uint8Array.from(
    '524946466839000057454250565038205c390000b0d7009d012a2c012c013e49208d4522a22112fbf634280484b3b699ce0cf05b1d4490568b6036b882b9470e'
      .match(/../g)!
      .map((h) => parseInt(h, 16)),
  )
  const html = `<html><body><img src="/bed-300x300.webp" width="300" height="300"></body></html>`
  const network = { ...DEPS, fetch: (async () => new Response(bytes, { status: 200, headers: { 'content-type': 'image/webp' } })) as unknown as typeof fetch }

  it('is right on the first read and on every cached one', async () => {
    const { fetch } = withBatchResponseMemo(network, [])
    for (let i = 0; i < 3; i++) {
      const r = await detectImgMissingDimensions(html, `${O}/shop/page/7/`, { fetch })
      expect(r.findings).toEqual([])
    }
    const again = await fetch(`${O}/bed-300x300.webp`)
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(bytes)
  })

  it('a title never says the size is missing when the evidence shows one', () => {
    const kind = 'performance/img-missing-dimensions'
    for (const verdict of ['finding-wrong-ratio', 'finding-srcset-ratio-mismatch']) {
      expect(findingCopy({ kind, verdict })!.title).not.toMatch(/without/i)
    }
    const ui = persistedToUiFinding(
      row({ topicId: '49', kind, verdict: 'finding-wrong-ratio', evidenceValues: { left: '300×300', leftLabel: 'Declared', right: '600×300', rightLabel: 'Intrinsic', sizeEvidence: IMAGE_SIZE_EVIDENCE_VERSION } }),
    )
    expect(ui.title).toMatch(/don't match/)
    expect(findingEvidence(ui).seen).toContain('300×300')
  })

  it('a stored misreading is not shown', () => {
    const stored = row({ topicId: '49', kind: 'performance/img-missing-dimensions', verdict: 'finding-wrong-ratio', evidenceValues: { left: '300×300', right: '12032×15807' } })
    expect(scoreStoredFindings([stored]).notShown.map((x) => x.reason)).toEqual(['image-size-misread'])
  })
})

describe('5. shop utility and information pages are not articles', () => {
  // The body classes of the live pages: the theme puts `ast-single-post` on every page.
  const THEME = 'theme-astra woocommerce-no-js ast-desktop ast-plain-container ast-no-sidebar astra-4.13.3 ast-single-post ast-hfb-header'
  const pageHtml = (cls: string, h1: string) =>
    `<!doctype html><html><head><title>${h1}</title><meta property="og:type" content="article" /></head><body class="${cls} ${THEME}"><article><h1>${h1}</h1><p>Text.</p></article></body></html>`
  const type = (url: string, html: string) => detectPageType({ html, url, extraction: extractStructuredData(html, url) }).type

  const PAGES: Array<[string, string, string]> = [
    ['/cart/', 'wp-singular page-template-default page page-id-7 woocommerce-cart woocommerce-page', 'Cart'],
    ['/checkout/', 'page page-id-8 woocommerce-checkout woocommerce-page', 'Checkout'],
    ['/mein-konto/', 'page page-id-9 woocommerce-account woocommerce-page', 'Mein Konto'],
    ['/delivery-assembly/', 'wp-singular page-template-default page page-id-1356', 'Delivery & Assembly'],
    ['/shipping-and-returns/', '', 'Shipping and returns'],
    ['/our-workshop/', 'wp-singular page-template-default page page-id-44', 'Our workshop'],
  ]
  it.each(PAGES)('%s', (path, cls, h1) => {
    const html = pageHtml(cls, h1)
    expect(type(`${O}${path}`, html)).not.toBe('article')
    const r = detectArticleSchemaMissing({ html, pageUrl: `${O}${path}` })
    expect(r.findings).toEqual([])
  })

  it('a real post is still an article', () => {
    expect(type(`${O}/how-to-measure-a-sofa/`, pageHtml('single single-post postid-12', 'How to measure a sofa'))).toBe('article')
    expect(type(`${O}/blog/delivery-times-explained/`, '<html><body><h1>x</h1></body></html>')).toBe('article')
  })
})

describe('6. links that go through a redirect', () => {
  const run = async (html: string, redirects: Record<string, string>) => {
    const asked: string[] = []
    const fetch = (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input)
      asked.push(url)
      return redirects[url]
        ? new Response(null, { status: 301, headers: { location: redirects[url]! } })
        : new Response('<html><body>ok</body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
    }) as unknown as typeof globalThis.fetch
    const r = await detectLinksThroughRedirects([{ url: `${O}/`, html }], { deps: { ...DEPS, fetch } })
    return { findings: r.findings, asked }
  }

  it('a link inside a script (structured data) is not a link on the page', async () => {
    const html = String.raw`<script type="application/ld+json">{"text":"See our <a href=\"/returns/\">Returns</a> page."}</script><a href="/shop/">Shop</a>`
    expect(extractAnchors(html).map((a) => a.href)).toEqual(['/shop/'])
    const r = await run(html, { [`${O}/%22/returns//%22`]: `${O}/returns/` })
    expect(r.findings).toEqual([])
    expect(r.asked.filter((u) => u.includes('returns'))).toEqual([])
  })

  it('escaped quotes around a real link are not part of its address', () => {
    expect(extractAnchors(String.raw`<a href=\"/returns/\">Returns</a>`).map((a) => a.href)).toEqual(['/returns/'])
  })

  it.each([
    [String.raw`\"/returns/\"`, `${O}/returns/`],
    ['/returns', `${O}/returns/`],
    ['http://minsofurniture.co.uk/returns/', `${O}/returns/`],
  ])('%s ends on the page it names', (href, final) => {
    expect(redirectEndsOnSamePage(href, final, `${O}/`)).toBe(true)
  })

  it('a trailing-slash or http redirect is not reported; a different page is, with both addresses', async () => {
    const html = `<a href="/returns">a</a><a href="/old-sofas/">b</a>`
    const { findings } = await run(html, { [`${O}/returns`]: `${O}/returns/`, [`${O}/old-sofas/`]: `${O}/sofas/` })
    expect(findings.map((f) => f.href)).toEqual(['/old-sofas/'])
    const ui = persistedToUiFinding(row({ topicId: '42', kind: 'internal-link/points-at-redirect', verdict: 'auto-rewrite', evidenceValues: { href: '/old-sofas/', rewriteHref: '/sofas/' } }))
    expect(findingEvidence(ui).seen).toBe(`A link to ${O}/old-sofas/, which redirects to ${O}/sofas/`)
  })
})

describe('7. a structured data type Google no longer shows', () => {
  it('names the type and the page, from a row stored before the type was kept', () => {
    const stored = row({
      topicId: '39', kind: 'structured-data/deprecated-types', verdict: 'informational-deprecated-type', affectedUrlCount: 5,
      detail: '5 pages inherit informational-deprecated-type from template:39:f3afadb3. Report once (topic 33 / register rollup). FAQPage rich results withdrawn 7 May 2026 (full withdrawal, including former gov/health exception); docs removed June 2026',
    })
    const ui = persistedToUiFinding(scoreStoredFindings([stored]).shown[0]!)
    expect(ui.title).toBe('FAQPage structured data: Google no longer shows this type')
    expect(findingEvidence(ui).seen).toBe(`FAQPage markup on ${O}/ and 4 more pages. Google stopped showing it on 7 May 2026`)
  })
})

const candidate = (o: Partial<RolledPersistCandidate>): RolledPersistCandidate => ({
  topicId: '19', kind: 'indexability/noindex-should-index', verdict: 'human-review', severity: 'high', detail: 'noindex', pageUrl: `${O}/sofas/`,
  declarationSite: null, rollupKey: '19|x', affectedUrlCount: 1, rolledUp: false, bucket: 'actionable', autoFixable: false, reportOnly: false,
  surfaceClass: 'human-review', proposedDiff: null, evidenceValues: null, sourceRows: [], ...o,
})

async function crawl(store: FindingsStore, pages: Record<string, number>, findings: RolledPersistCandidate[]) {
  const run = await store.createRun({ siteId: 's', userId: 'u', origin: O })
  await store.enqueueUrls(run.id, Object.keys(pages))
  for (const job of await store.claimUrlChunk(run.id, 100)) {
    await store.updateUrlJob(job.id, { status: 'crawled', httpStatus: pages[job.url]!, finalUrl: job.url, html: '<html><body>x</body></html>' })
  }
  await store.upsertFindings({ siteId: 's', userId: 'u', runId: run.id, findings, internalEvidence: [] })
  return run.id
}

describe('8. the HTTP status outlives the crawl clean-up', () => {
  let store: FindingsStore
  beforeEach(() => {
    resetMemoryFindingsStore()
    store = useMemoryFindingsStore()
  })
  const status = async () => {
    const { rows } = await loadShownFindings(store, { siteId: 's' })
    return rows.map((r) => findingEvidence(persistedToUiFinding(r)).httpStatus)
  }

  it('is stored with the finding', async () => {
    const run = await store.createRun({ siteId: 's', userId: 'u', origin: O })
    await store.enqueueUrls(run.id, [`${O}/sofas/`])
    const [job] = await store.claimUrlChunk(run.id, 1)
    await store.updateUrlJob(job!.id, { status: 'crawled', httpStatus: 200, finalUrl: job!.url, html: '<html></html>' })
    const findings = await attachPageStatus(store, run.id, [candidate({ pageUrl: `${O}/sofas` })])
    expect(findings[0]!.evidenceValues).toEqual({ pageStatus: 200 })
    await store.upsertFindings({ siteId: 's', userId: 'u', runId: run.id, findings, internalEvidence: [] })
    await finishRunStorage(store, run.id)
    expect((await store.listJobsForRun(run.id)).every((j) => !j.html)).toBe(true)
    // Not even the page list is needed.
    store.pageStatuses = async () => new Map()
    expect(await status()).toEqual([200])
  })

  it('a finding stored without it gets it from the crawl that saw it, after clean-up', async () => {
    const runId = await crawl(store, { [`${O}/sofas/`]: 200 }, [candidate({})])
    await finishRunStorage(store, runId)
    expect(await status()).toEqual([200])
  })
})

describe('9. since last crawl', () => {
  it('false rows and informational rows never count as came back, resolved or not re-checked', () => {
    const recheck = { lastRecheckRunId: 'run', lastRecheckState: 'not_rechecked' as const }
    const { shown } = scoreStoredFindings([
      row({ id: 'redirect', topicId: '42', kind: 'internal-link/points-at-redirect', verdict: 'auto-rewrite', status: 'regressed', evidenceValues: { href: String.raw`\"/returns/\"`, rewriteHref: '/returns/' } }),
      row({ id: 'image', topicId: '49', kind: 'performance/img-missing-dimensions', verdict: 'finding-wrong-ratio', status: 'regressed', evidenceValues: { left: '300×300', right: '12032×15807' } }),
      row({ id: 'image-2', topicId: '49', kind: 'performance/img-missing-dimensions', verdict: 'finding-wrong-ratio', status: 'resolved', resolvedByRunId: 'run', resolvedAt: '2026-12-30T08:53:00Z', evidenceValues: {} }),
      row({ id: 'depth', evidenceValues: { depth: 4, memberUrls: [`${O}/a.webp`] }, lastSeenRunId: 'older', ...recheck }),
      row({ id: 'faq', topicId: '39', kind: 'structured-data/deprecated-types', verdict: 'informational-deprecated-type', status: 'regressed' }),
    ])
    expect(shown.map((f) => f.id)).toEqual(['faq'])
    const lines = sinceLastCrawl(buildWhatChangedDigest({ currentRunId: 'run', previousRunId: 'old', findings: shown }))
    expect(lines!.map((l) => l.count)).toEqual([0, 0, 0, 0])
  })

  it('a problem that blocks indexing still counts', () => {
    const base = { topicId: '19', kind: 'indexability/noindex-should-index', verdict: 'human-review', bucket: 'actionable' as const, surfaceClass: 'human-review' }
    const lines = sinceLastCrawl(
      buildWhatChangedDigest({
        currentRunId: 'run',
        previousRunId: 'old',
        findings: scoreStoredFindings([
          row({ ...base, id: 'a', status: 'regressed' }),
          row({ ...base, id: 'b', status: 'resolved', resolvedByRunId: 'run', resolvedAt: '2026-12-30T08:53:00Z' }),
        ]).shown,
      }),
    )
    expect(lines!.map((l) => l.count)).toEqual([0, 1, 1, 0])
  })
})

describe('2. stored click-depth groups', () => {
  it('keep only pages more than 4 clicks away, without files and cart pages', () => {
    const group = (depth: number, urls: string[]) => row({ affectedUrlCount: urls.length, evidenceValues: { depth, memberUrls: urls } })
    const { shown } = scoreStoredFindings([
      group(2, [`${O}/cart/`, `${O}/sofas/`]),
      group(6, [`${O}/a.webp`, `${O}/cart/`, `${O}/deep/`]),
    ])
    expect(shown.map((f) => [f.pageUrl, f.affectedUrlCount])).toEqual([[`${O}/deep/`, 1]])
  })
})

describe('8. a URL the crawl never asked for', () => {
  it('says so instead of "Not recorded"', () => {
    const html = renderToStaticMarkup(
      createElement(EvidenceTable, { row: { url: `${O}/old`, httpStatus: null, notRequested: true, checked: 'Google', seen: 'x', when: '2026-12-30T08:53:48Z' } }),
    )
    expect(html).toContain('Not requested in this crawl')
    expect(html).not.toContain('Not recorded')
  })
})
