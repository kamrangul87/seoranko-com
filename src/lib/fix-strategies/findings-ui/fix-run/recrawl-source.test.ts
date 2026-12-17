import { describe, expect, it } from 'vitest'
import { evaluateRecrawlSource, evidenceSourceForKind, pageUrlVariants } from './recrawl'
import { classifyItemOutcome, missingVerifiedEvidence, type RecrawlResult } from './outcomes'
import type { FixRun, FixRunItem } from './types'

// Shapes taken from the live fixture recrawl 17049875 (2026-12-17): crawl
// ended `partial` only because /gone.html is a deliberate 404.
const O = 'https://seoranko-fixture.vercel.app'
const JOBS = [
  { url: `${O}/`, finalUrl: `${O}/`, status: 'crawled', httpStatus: 200 },
  { url: `${O}/about.html`, finalUrl: `${O}/about.html`, status: 'crawled', httpStatus: 200 },
  { url: `${O}/blog/`, finalUrl: `${O}/blog/`, status: 'crawled', httpStatus: 200 },
  { url: `${O}/gone.html`, finalUrl: `${O}/gone.html`, status: 'failed', httpStatus: 404 },
]
const INSPECTION = {
  robots: { url: `${O}/robots.txt`, status: 200, fetchStatus: 'ok' },
  documents: [{ url: `${O}/sitemap.xml`, status: 200, fetchOutcome: 'ok' }],
}

function check(kind: string, pageUrl: string | null, opts: Partial<{ crawlStatus: string; jobs: typeof JOBS; inspection: unknown }> = {}) {
  return evaluateRecrawlSource({
    kind,
    pageUrl,
    crawlStatus: opts.crawlStatus ?? 'partial',
    jobs: opts.jobs ?? JOBS,
    sitemapInspection: opts.inspection === undefined ? INSPECTION : opts.inspection,
  })
}

describe('evaluateRecrawlSource — did the recrawl re-read the finding’s evidence?', () => {
  it('page finding: page crawled 2xx in a partial crawl → re-read', () => {
    const r = check('canonical/points-elsewhere', `${O}/about.html`)
    expect(r).toMatchObject({ source: 'page', refetched: true, httpStatus: 200 })
  })

  it('page finding: trailing-slash and finalUrl spellings match', () => {
    expect(check('performance/img-missing-dimensions', `${O}/blog`).refetched).toBe(true)
    const redirected = [{ url: `${O}/old`, finalUrl: `${O}/new/`, status: 'crawled', httpStatus: 200 }]
    expect(check('x/y', `${O}/new`, { jobs: redirected }).refetched).toBe(true)
  })

  it('page finding: page fetch failed (404) → not re-read', () => {
    const r = check('meta/missing-title', `${O}/gone.html`)
    expect(r).toMatchObject({ source: 'page', refetched: false, httpStatus: 404 })
    expect(r.detail).toMatch(/failed \(HTTP 404\)/)
  })

  it('page finding: page never fetched by the recrawl → not re-read', () => {
    const r = check('meta/missing-title', `${O}/privacy.html`)
    expect(r).toMatchObject({ source: 'page', refetched: false, httpStatus: null })
  })

  it('robots finding: judged from robots.txt, not from a page job', () => {
    expect(check('robots/invalid-or-unreachable', `${O}/robots.txt`)).toMatchObject({
      source: 'robots',
      refetched: true,
      sourceUrl: `${O}/robots.txt`,
    })
    const unreachable = { ...INSPECTION, robots: { url: `${O}/robots.txt`, status: 503, fetchStatus: 'error' } }
    expect(check('robots/invalid-or-unreachable', `${O}/robots.txt`, { inspection: unreachable }).refetched).toBe(false)
  })

  it('sitemap finding: the listed loc may be a 404 by design — the sitemap is the evidence', () => {
    expect(check('sitemap/not-indexable', `${O}/gone.html`)).toMatchObject({
      source: 'sitemap',
      refetched: true,
      sourceUrl: `${O}/sitemap.xml`,
    })
    expect(check('sitemap/not-indexable', `${O}/old-blog`).refetched).toBe(true)
    const noSitemap = { ...INSPECTION, documents: [{ url: `${O}/sitemap.xml`, status: 404, fetchOutcome: 'http_error' }] }
    expect(check('sitemap/not-indexable', `${O}/gone.html`, { inspection: noSitemap }).refetched).toBe(false)
    expect(check('sitemap/not-indexable', `${O}/gone.html`, { inspection: null }).refetched).toBe(false)
  })

  it('site-level finding without a page: needs a complete crawl', () => {
    expect(check('headers/hsts-missing', null, { crawlStatus: 'complete' })).toMatchObject({ source: 'site', refetched: true })
    expect(check('headers/hsts-missing', null, { crawlStatus: 'partial' }).refetched).toBe(false)
  })

  it('source mapping and URL variants', () => {
    expect(evidenceSourceForKind('robots/blocked-render-resources', `${O}/`)).toBe('robots')
    expect(evidenceSourceForKind('sitemap/xml-invalid', null)).toBe('sitemap')
    expect(evidenceSourceForKind('canonical/multiple-tags', `${O}/`)).toBe('page')
    expect(evidenceSourceForKind('canonical/multiple-tags', null)).toBe('site')
    expect(pageUrlVariants(`${O}/blog`)).toEqual([`${O}/blog`, `${O}/blog/`])
  })
})

function item(): FixRunItem {
  return {
    id: 'i1', runId: 'r1', findingId: 'f1', position: 0, status: 'verified_live',
    commitSha: 'c', path: 'p', previewVerifiedAt: 't', productionVerifiedAt: 't',
    failureReason: null, createdAt: 't', updatedAt: 't',
  }
}
const RUN = { mergeSha: 'm', closedByCustomer: false, autoMergeBlockedReason: null, errorDetail: null } as unknown as FixRun

function recrawl(crawlStatus: string, observed: boolean, refetched?: boolean): RecrawlResult {
  return {
    crawlRunId: 'c1',
    crawlStatus,
    findingObserved: { f1: observed },
    ...(refetched === undefined
      ? {}
      : { sourceCheck: { f1: { source: 'page', sourceUrl: `${O}/`, refetched, httpStatus: refetched ? 200 : null, detail: '' } } }),
    finishedAt: null,
    detail: '',
  }
}

describe('classifyItemOutcome — per-finding recrawl confirmation', () => {
  it.each([
    ['partial, absent, source re-read', recrawl('partial', false, true), 'recrawl_confirmed', 'finding_absent_after_recrawl'],
    ['complete, absent, source re-read', recrawl('complete', false, true), 'recrawl_confirmed', 'finding_absent_after_recrawl'],
    ['partial, absent, page not re-read', recrawl('partial', false, false), 'recrawl_not_confirmed', 'page_not_refetched'],
    ['partial, still detected', recrawl('partial', true, true), 'recrawl_not_confirmed', 'finding_still_detected'],
    ['crawl failed', recrawl('failed', false, true), 'recrawl_not_confirmed', 'recrawl_failed'],
    ['timeout', recrawl('timeout', false, true), 'recrawl_not_confirmed', 'recrawl_timeout'],
    ['legacy result (no source check), partial', recrawl('partial', false), 'recrawl_not_confirmed', 'recrawl_partial'],
    ['legacy result (no source check), complete', recrawl('complete', false), 'recrawl_confirmed', 'finding_absent_after_recrawl'],
  ] as const)('%s → %s', (_l, rc, step, reason) => {
    expect(classifyItemOutcome(RUN, item(), rc)).toEqual({ step, reason })
  })
})

describe('missingVerifiedEvidence — recrawl part', () => {
  const after = {
    url: `${O}/`, status: 200, postconditionMet: true, detail: 'ok',
    bodySha256: 'a'.repeat(64), fetchedAt: '2026-12-17T08:22:04.145Z',
  }
  const base = { after_evidence: after, deployment_id: '8626024678' }
  it('partial crawl with the source re-read is complete evidence', () => {
    expect(missingVerifiedEvidence({
      ...base,
      recrawl_result: { crawlRunId: 'c', crawlStatus: 'partial', findingObserved: false, sourceRefetched: true },
    })).toEqual([])
  })
  it('source not re-read, or a failed crawl, is not', () => {
    expect(missingVerifiedEvidence({
      ...base,
      recrawl_result: { crawlRunId: 'c', crawlStatus: 'partial', findingObserved: false, sourceRefetched: false },
    })).toEqual(['recrawl_result.confirmed'])
    expect(missingVerifiedEvidence({
      ...base,
      recrawl_result: { crawlRunId: 'c', crawlStatus: 'failed', findingObserved: false, sourceRefetched: true },
    })).toEqual(['recrawl_result.confirmed'])
  })
  it('legacy row without sourceRefetched still needs complete', () => {
    expect(missingVerifiedEvidence({
      ...base,
      recrawl_result: { crawlRunId: 'c', crawlStatus: 'partial', findingObserved: false },
    })).toEqual(['recrawl_result.confirmed'])
  })
})
