/**
 * Acceptance: "resolved" requires the finding's evidence source re-fetched in
 * the new run; otherwise "not re-checked" (same evidence rule as #296).
 */
import { describe, expect, it } from 'vitest'
import { decideFindingResolution } from './resolution'
import { crawledJobs } from './test-helpers'

const page = 'https://shop.example.test/sofas/'
const finding = { id: 'f1', topicId: '13', kind: 'canonical/tag-absent', pageUrl: page }

describe('Phase 4 resolution rule', () => {
  it('resolved when the page was re-fetched 2xx and not re-emitted', () => {
    const d = decideFindingResolution({
      finding,
      runId: 'r2',
      crawlStatus: 'partial',
      jobs: crawledJobs([page]),
      sitemapInspection: null,
    })
    expect(d.state).toBe('resolved')
    expect(d.evidence).toMatchObject({ runId: 'r2', source: 'page', httpStatus: 200 })
  })

  it('not re-checked when the page was not fetched in the new run', () => {
    const d = decideFindingResolution({
      finding,
      runId: 'r2',
      crawlStatus: 'complete',
      jobs: crawledJobs(['https://shop.example.test/other/']),
      sitemapInspection: null,
    })
    expect(d.state).toBe('not_rechecked')
  })

  it('not re-checked when the re-fetch failed (404 / fetch error) — absence proves nothing', () => {
    for (const jobs of [
      crawledJobs([page], { status: 'failed', httpStatus: 404 }),
      crawledJobs([page], { status: 'failed', httpStatus: null as unknown as number }),
    ]) {
      const d = decideFindingResolution({ finding, runId: 'r2', crawlStatus: 'complete', jobs, sitemapInspection: null })
      expect(d.state).toBe('not_rechecked')
    }
  })

  it('not re-checked when a rendered-DOM detector needed a render that failed', () => {
    const d = decideFindingResolution({
      finding: { ...finding, topicId: '30', kind: 'head/missing-or-malformed-title' },
      runId: 'r2',
      crawlStatus: 'complete',
      jobs: crawledJobs([page], { renderMode: 'render_failed' }),
      sitemapInspection: null,
    })
    expect(d.state).toBe('not_rechecked')
    // A raw-HTML detector on the same page still re-checked it.
    const raw = decideFindingResolution({
      finding: { ...finding, topicId: '2b', kind: 'indexability/potential-soft-404' },
      runId: 'r2',
      crawlStatus: 'complete',
      jobs: crawledJobs([page], { renderMode: 'render_failed' }),
      sitemapInspection: null,
    })
    expect(raw.state).toBe('resolved')
  })

  it('robots/* needs robots.txt re-read; site-level needs a complete run', () => {
    const robots = { id: 'r', topicId: '19', kind: 'robots/syntax-invalid', pageUrl: null }
    expect(
      decideFindingResolution({ finding: robots, runId: 'r2', crawlStatus: 'complete', jobs: [], sitemapInspection: null }).state,
    ).toBe('not_rechecked')
    expect(
      decideFindingResolution({
        finding: robots,
        runId: 'r2',
        crawlStatus: 'partial',
        jobs: [],
        sitemapInspection: { robots: { url: 'https://shop.example.test/robots.txt', status: 200, fetchStatus: 'ok' } },
      }).state,
    ).toBe('resolved')
    const site = { id: 's', topicId: '45', kind: 'internal-links/excessive-depth', pageUrl: null }
    expect(decideFindingResolution({ finding: site, runId: 'r2', crawlStatus: 'partial', jobs: [], sitemapInspection: null }).state).toBe('not_rechecked')
    expect(decideFindingResolution({ finding: site, runId: 'r2', crawlStatus: 'complete', jobs: [], sitemapInspection: null }).state).toBe('resolved')
  })
})
