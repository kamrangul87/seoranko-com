/**
 * Regression (minsofurniture.co.uk, 28 Dec): noindex removed from a linked
 * category page between crawls. Topic 1 must judge the link target from the
 * current run's own fetch of it, and the finding must resolve in the run
 * that fetched the fixed page.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryFindingsStore, resetMemoryFindingsStore, useMemoryFindingsStore } from './index'
import { createCrawlEvidenceSource } from './crawl-evidence-source'
import { rollupAndClassify, runLinkStatusDetectorsTopic1 } from './run-detectors'
import { crawledJobs } from './test-helpers'

const O = 'https://shop.example.test'
const LINKER = `${O}/wardrobes/`
const TARGET = `${O}/wardrobes/hinged-wardrobes/`
const linkerHtml = `<html><body><a href="${TARGET}">Hinged wardrobes</a></body></html>`
const targetHtml = (robots: string) =>
  `<html><head><meta name="robots" content="${robots}"><title>Hinged</title></head><body><h1>Hinged</h1></body></html>`

const noNetwork = {
  fetch: vi.fn(async () => {
    throw new Error('no network in this test: the target must come from this run')
  }) as unknown as typeof fetch,
  sleep: async () => {},
  now: () => 0,
  config: { fallbackDelayMs: 1, maxAttempts: 1, maxRetryAfterMs: 1, timeoutMs: 100 },
}

async function crawlRun(robots: string) {
  const pages = [
    { url: LINKER, status: 200, html: linkerHtml },
    { url: TARGET, status: 200, html: targetHtml(robots) },
  ]
  const source = createCrawlEvidenceSource({
    pages,
    jobs: crawledJobs([LINKER, TARGET]),
    robotsRules: { disallows: [], allows: [] },
    deps: noNetwork as never,
    maxProbes: 0,
  })
  const emits = await runLinkStatusDetectorsTopic1({
    page: { url: LINKER, html: linkerHtml },
    evidenceFor: (u) => source.evidenceFor(u),
    deps: noNetwork as never,
  })
  return rollupAndClassify(emits)
}

describe('link-target verdicts come from the current run', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
  })

  it('run 1 target noindex → open; run 2 target index → resolved by run 2', async () => {
    const store = createMemoryFindingsStore()
    const site = { siteId: 'site-a', userId: 'user-a' }

    const run1 = await store.createRun({ ...site, origin: O })
    const r1 = await crawlRun('noindex, follow')
    const found = r1.findings.filter((f) => f.kind === 'broken-internal-link/200-noindex')
    expect(found).toHaveLength(1)
    await store.upsertFindings({ ...site, runId: run1.id, findings: r1.findings, internalEvidence: r1.internalEvidence })
    const [open] = await store.listFindings({ siteId: 'site-a', includeInformational: false })
    expect(open!.status).toBe('open')

    const run2 = await store.createRun({ ...site, origin: O })
    const r2 = await crawlRun('follow, index')
    expect(r2.findings.filter((f) => f.topicId === '1')).toEqual([])
    await store.upsertFindings({ ...site, runId: run2.id, findings: r2.findings, internalEvidence: r2.internalEvidence })
    await store.resolveAbsentFindings({
      ...site,
      runId: run2.id,
      crawlStatus: 'complete',
      jobs: crawledJobs([LINKER, TARGET]),
    })
    const rows = await store.listFindings({ siteId: 'site-a', includeInformational: true })
    const row = rows.find((f) => f.id === open!.id)!
    expect(row.status).toBe('resolved')
    expect(row.resolvedByRunId).toBe(run2.id)
    expect(noNetwork.fetch).not.toHaveBeenCalled()
  })

  it('run 2 did not fetch the target → "not re-checked", never resolved', async () => {
    const store = createMemoryFindingsStore()
    const site = { siteId: 'site-a', userId: 'user-a' }
    const run1 = await store.createRun({ ...site, origin: O })
    const r1 = await crawlRun('noindex, follow')
    await store.upsertFindings({ ...site, runId: run1.id, findings: r1.findings, internalEvidence: r1.internalEvidence })
    const [open] = await store.listFindings({ siteId: 'site-a', includeInformational: false })

    // Run 2 fetched only the linking page; the target's status is unknown,
    // so topic 1 emits no finding for it.
    const run2 = await store.createRun({ ...site, origin: O })
    const source = createCrawlEvidenceSource({
      pages: [{ url: LINKER, status: 200, html: linkerHtml }],
      jobs: crawledJobs([LINKER]),
      robotsRules: { disallows: [], allows: [] },
      deps: noNetwork as never,
      maxProbes: 0,
    })
    const emits = await runLinkStatusDetectorsTopic1({
      page: { url: LINKER, html: linkerHtml },
      evidenceFor: (u) => source.evidenceFor(u),
      deps: noNetwork as never,
    })
    const r2 = rollupAndClassify(emits)
    expect(r2.findings.filter((f) => f.topicId === '1')).toEqual([])
    await store.upsertFindings({ ...site, runId: run2.id, findings: r2.findings, internalEvidence: r2.internalEvidence })
    const res = await store.resolveAbsentFindings({ ...site, runId: run2.id, crawlStatus: 'complete', jobs: crawledJobs([LINKER]) })
    expect(res.resolvedCount).toBe(0)
    const rows = await store.listFindings({ siteId: 'site-a', includeInformational: true })
    expect(rows.find((f) => f.id === open!.id)!.status).toBe('open')
  })
})
