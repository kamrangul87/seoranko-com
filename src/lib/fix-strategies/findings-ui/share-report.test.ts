import { describe, expect, it, beforeEach } from 'vitest'
import {
  createMemoryFindingsStore,
  resetMemoryFindingsStore,
  useMemoryFindingsStore,
} from './crawl/index'
import { crawledJobs } from './crawl/test-helpers'
import type { RolledPersistCandidate } from './crawl/run-detectors'
import {
  buildShareableReport,
  outcomeToLedgerEntry,
  renderReportText,
  type OutcomeLedgerRow,
  toPublicShareableReport,
} from './share-report'
import { BANNED_CLAIM_WORDS_RE } from '@/lib/copy-rules'

function makeFinding(
  overrides: Partial<RolledPersistCandidate> = {},
): RolledPersistCandidate {
  return {
    topicId: '49',
    kind: 'performance/img-missing-dimensions',
    verdict: 'auto-set-dimensions',
    severity: 'high',
    detail: 'missing width/height',
    pageUrl: 'https://example.com/page',
    declarationSite: null,
    rollupKey: '49|auto-set-dimensions|https://example.com/page',
    affectedUrlCount: 1,
    rolledUp: false,
    bucket: 'actionable' as const,
    autoFixable: true,
    reportOnly: false,
    surfaceClass: 'auto-fixable',
    proposedDiff: null,
    evidenceValues: null,
    sourceRows: [],
    ...overrides,
  }
}

function outcome(overrides: Partial<OutcomeLedgerRow> = {}): OutcomeLedgerRow {
  return {
    finding_id: null,
    finding_code: '49/performance/img-missing-dimensions',
    terminal_step: 'recrawl_confirmed',
    pr_url: 'https://github.com/org/repo/pull/34',
    pr_number: 34,
    merge_sha: '9ad64e0',
    production_verified_at: '2026-12-16T06:44:00Z',
    created_at: '2026-12-16T06:50:00Z',
    before_evidence: {
      url: 'https://example.com/page',
      status: 200,
      postconditionMet: false,
      detectorVerdict: 'auto-set-dimensions',
    },
    after_evidence: {
      url: 'https://example.com/page',
      status: 200,
      postconditionMet: true,
      detail: 'every <img> has width and height',
    },
    ...overrides,
  }
}

/** fix_outcomes rows for site "site-empty" / any site in these tests. */
const OUTCOMES: OutcomeLedgerRow[] = [
  outcome(),
  // Failed production verify — never listed as a fix applied.
  outcome({
    terminal_step: 'production_verify_failed',
    pr_number: 35,
    pr_url: 'https://github.com/org/repo/pull/35',
    before_evidence: { url: 'https://example.com/other', postconditionMet: false },
    after_evidence: { url: 'https://example.com/other', postconditionMet: false },
  }),
  // Abandoned before merge — no production verification.
  outcome({
    terminal_step: 'abandoned',
    production_verified_at: null,
    merge_sha: null,
    before_evidence: { url: 'https://example.com/third' },
    after_evidence: null,
  }),
]
const loadOutcomes = async () => OUTCOMES
const noOutcomes = async () => []

describe('outcomeToLedgerEntry', () => {
  it('maps a verified fix_outcomes row onto the report ledger entry', () => {
    expect(outcomeToLedgerEntry(OUTCOMES[0]!)).toEqual({
      page: 'https://example.com/page',
      topic: '49',
      verdict: 'auto-set-dimensions',
      fixDetail: 'every <img> has width and height',
      prUrl: 'https://github.com/org/repo/pull/34',
      prNumber: 34,
      mergeSha: '9ad64e0',
      productionVerifyOk: true,
      productionVerifyAt: '2026-12-16T06:44:00Z',
      fixedAt: '2026-12-16T06:44:00Z',
      outcome: 'recrawl_confirmed',
    })
  })

  it('never marks a row verified when the live postcondition failed', () => {
    expect(outcomeToLedgerEntry(OUTCOMES[1]!).productionVerifyOk).toBe(false)
  })
})

describe('buildShareableReport', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
  })

  it('lists findings currently in fix_strategies_findings under detected', async () => {
    const store = createMemoryFindingsStore()
    const run = await store.createRun({
      siteId: 'site-a',
      userId: 'user-a',
      origin: 'https://example.com',
    })
    await store.upsertFindings({
      siteId: 'site-a',
      userId: 'user-a',
      runId: run.id,
      findings: [makeFinding()],
      internalEvidence: [],
    })

    const report = await buildShareableReport({
      siteId: 'site-a',
      origin: 'https://example.com',
      store,
      loadOutcomes,
    })
    expect(report.detected.length).toBe(1)
    expect(report.detected[0]!.finding.pageUrl).toBe('https://example.com/page')
  })

  it('lists a production-verified fix_outcomes row under fixesApplied even with zero matching rows in fix_strategies_findings', async () => {
    const store = createMemoryFindingsStore() // deliberately never seeded — matches production autodun today
    const report = await buildShareableReport({
      siteId: 'site-empty',
      origin: 'https://example.com',
      store,
      loadOutcomes,
    })
    expect(report.detected.length).toBe(0)
    expect(report.fixesApplied.length).toBe(1) // only the live-verified outcome
    const first = report.fixesApplied.find((f) => f.page === 'https://example.com/page')
    expect(first).toBeTruthy()
    expect(first!.ledger.prUrl).toBe('https://github.com/org/repo/pull/34')
    expect(first!.plainEnglish).toBeTruthy()
    expect(first!.plainEnglish).not.toMatch(BANNED_CLAIM_WORDS_RE)
  })

  it('excludes failed and abandoned outcomes from fixesApplied', async () => {
    const store = createMemoryFindingsStore()
    const report = await buildShareableReport({
      siteId: 'site-empty',
      origin: 'https://example.com',
      store,
      loadOutcomes,
    })
    expect(report.fixesApplied.some((f) => f.page === 'https://example.com/other')).toBe(false)
    expect(report.fixesApplied.some((f) => f.page === 'https://example.com/third')).toBe(false)
  })

  it('separates resolved from regressed, and both from still-open findings', async () => {
    const store = createMemoryFindingsStore()
    const run1 = await store.createRun({ siteId: 'site-b', userId: 'user-a', origin: 'https://example.com' })
    await store.upsertFindings({
      siteId: 'site-b', userId: 'user-a', runId: run1.id,
      findings: [makeFinding()], internalEvidence: [],
    })
    const run2 = await store.createRun({ siteId: 'site-b', userId: 'user-a', origin: 'https://example.com' })
    await store.upsertFindings({ siteId: 'site-b', userId: 'user-a', runId: run2.id, findings: [], internalEvidence: [] })
    await store.resolveAbsentFindings({
      siteId: 'site-b', userId: 'user-a', runId: run2.id,
      crawlStatus: 'complete', jobs: crawledJobs(['https://example.com/page']),
    })

    const report = await buildShareableReport({ siteId: 'site-b', origin: 'https://example.com', store, loadOutcomes })
    expect(report.resolved.length).toBe(1)
    expect(report.regressed.length).toBe(0)
  })

  it('lists a human-review finding with no ledger entry under notFixed, with its reason', async () => {
    const store = createMemoryFindingsStore()
    const run = await store.createRun({ siteId: 'site-c', userId: 'user-a', origin: 'https://example.com' })
    await store.upsertFindings({
      siteId: 'site-c', userId: 'user-a', runId: run.id,
      findings: [
        makeFinding({
          verdict: 'human-review-blast-radius',
          surfaceClass: 'human-review',
          autoFixable: false,
          pageUrl: 'https://example.com/needs-review',
        }),
      ],
      internalEvidence: [],
    })

    const report = await buildShareableReport({ siteId: 'site-c', origin: 'https://example.com', store, loadOutcomes })
    expect(report.notFixed.length).toBe(1)
    expect(report.notFixed[0]!.finding.whyNotAutoFixed).toBeTruthy()
  })
})

describe('toPublicShareableReport', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
  })

  it('carries no siteId, finding id or user id — only what the share page renders', async () => {
    const SITE = '9f1c2b7a-1234-4abc-8def-0123456789ab'
    const USER = '0a0b0c0d-1111-4222-8333-444455556666'
    const store = createMemoryFindingsStore()
    const run = await store.createRun({ siteId: SITE, userId: USER, origin: 'https://example.com' })
    await store.upsertFindings({
      siteId: SITE,
      userId: USER,
      runId: run.id,
      findings: [makeFinding()],
      internalEvidence: [],
    })
    const raw = await buildShareableReport({ siteId: SITE, origin: 'https://example.com', store, loadOutcomes: noOutcomes })
    expect(raw.detected.length).toBe(1)
    // The internal shape does carry the id; the projection is what removes it.
    expect(JSON.stringify(raw)).toContain(SITE)

    const pub = toPublicShareableReport(raw)
    const json = JSON.stringify(pub)
    expect(json).not.toContain(SITE)
    expect(json).not.toContain(USER)
    expect(json).not.toContain(run.id)
    expect(json).not.toMatch(/"siteId"|"acceptedBy"|"proposedDiff"|"internalEvidence"/)
    expect(pub.detected[0]!.finding.pageUrl).toBe('https://example.com/page')
    expect(renderReportText(pub)).not.toContain(SITE)
  })
})

describe('renderReportText', () => {
  it('produces banned-word-free, section-labelled plain text', async () => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    const store = createMemoryFindingsStore()
    const run = await store.createRun({ siteId: 'site-d', userId: 'user-a', origin: 'https://example.com' })
    await store.upsertFindings({
      siteId: 'site-d', userId: 'user-a', runId: run.id,
      findings: [makeFinding()], internalEvidence: [],
    })
    const report = await buildShareableReport({ siteId: 'site-d', origin: 'https://example.com', store, loadOutcomes })
    const text = renderReportText(report)
    expect(text).toMatch(/confirmed by recrawl/)

    expect(text).toMatch(/Findings detected/)
    expect(text).toMatch(/Fixes applied/)
    expect(text).toMatch(/Resolved/)
    expect(text).toMatch(/Regressed/)
    expect(text).toMatch(/Deliberately not fixed/)
    expect(text).not.toMatch(BANNED_CLAIM_WORDS_RE)
  })
})
