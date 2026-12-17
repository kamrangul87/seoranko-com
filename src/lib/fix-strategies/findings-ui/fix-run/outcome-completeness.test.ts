import { describe, expect, it } from 'vitest'
import type { FixRun, FixRunItem } from './types'
import {
  OUTCOME_KEYS,
  OUTCOME_TERMINAL_STEPS,
  buildLiveEvidence,
  buildOutcomeRows,
  enforceOutcomeCompleteness,
  missingVerifiedEvidence,
  type FixOutcomeRow,
  type RecrawlResult,
} from './outcomes'

const AFTER = buildLiveEvidence({
  url: 'https://seoranko-fixture.vercel.app/robots.txt',
  status: 200,
  body: 'User-agent: *\nAllow: /\n',
  postconditionMet: true,
  detail: 'crawl-delay absent from live robots.txt',
  fetchedAt: '2026-12-17T10:00:00.000Z',
})

const RECRAWL: RecrawlResult = {
  crawlRunId: 'crawl-1',
  crawlStatus: 'complete',
  findingObserved: { f1: false },
  finishedAt: '2026-12-17T10:05:00.000Z',
  detail: '1/1 fixed findings absent from the recrawl',
}

function item(partial: Partial<FixRunItem> = {}): FixRunItem {
  return {
    id: 'item-1',
    runId: 'r1',
    findingId: 'f1',
    position: 0,
    status: 'verified_live',
    commitSha: 'c1',
    path: 'public/robots.txt',
    previewVerifiedAt: '2026-12-17T09:50:00.000Z',
    productionVerifiedAt: '2026-12-17T10:00:00.000Z',
    failureReason: null,
    createdAt: '2026-12-17T09:00:00.000Z',
    updatedAt: '2026-12-17T10:00:00.000Z',
    ...partial,
  }
}

function run(prev: Record<string, string>, partial: Partial<FixRun> = {}): FixRun {
  return {
    id: 'r1',
    userId: 'u',
    siteId: 's',
    status: 'complete',
    phase: 'done',
    branchName: 'b',
    prNumber: 7,
    prUrl: 'https://github.com/o/r/pull/7',
    previewUrl: null,
    mergeSha: 'm1',
    approvedAt: null,
    autoMergeAttempted: false,
    autoMergeBlockedReason: null,
    itemCursor: 0,
    errorDetail: null,
    summary: null,
    prevContents: prev,
    createdAt: '2026-12-17T09:00:00.000Z',
    updatedAt: '2026-12-17T10:05:00.000Z',
    items: [item()],
    ...partial,
  }
}

const COMPLETE_PREV = {
  [OUTCOME_KEYS.after('item-1')]: JSON.stringify(AFTER),
  [OUTCOME_KEYS.productionDeploymentId]: '4123456789',
}

describe('outcome completeness: verified needs after-evidence, deployment ID and recrawl', () => {
  it('keeps recrawl_confirmed when all three are present', () => {
    const [row] = buildOutcomeRows(run(COMPLETE_PREV), new Map(), RECRAWL)
    expect(row.terminal_step).toBe('recrawl_confirmed')
    expect(row.reason).toBe('finding_absent_after_recrawl')
    expect(row.deployment_id).toBe('4123456789')
    expect(row.after_evidence).toMatchObject({
      url: AFTER.url,
      status: 200,
      postconditionMet: true,
      detail: AFTER.detail,
      fetchedAt: AFTER.fetchedAt,
    })
    expect(String(row.after_evidence?.bodySha256)).toMatch(/^[0-9a-f]{64}$/)
    expect(row.recrawl_result).toMatchObject({ crawlStatus: 'complete', findingObserved: false })
  })

  it('missing deployment ID → evidence_incomplete (production readiness assumed by timeout)', () => {
    const prev = { [OUTCOME_KEYS.after('item-1')]: JSON.stringify(AFTER) }
    const [row] = buildOutcomeRows(run(prev), new Map(), RECRAWL)
    expect(row.terminal_step).toBe('evidence_incomplete')
    expect(row.reason).toBe('missing_evidence:deployment_id')
  })

  it('missing after-evidence → evidence_incomplete', () => {
    const prev = { [OUTCOME_KEYS.productionDeploymentId]: '4123456789' }
    const [row] = buildOutcomeRows(run(prev), new Map(), RECRAWL)
    expect(row.terminal_step).toBe('evidence_incomplete')
    expect(row.reason).toBe('missing_evidence:after_evidence')
  })

  it('all missing → every missing field is named in the reason', () => {
    const r = run({})
    const base = buildOutcomeRows(r, new Map(), RECRAWL)[0]
    const row = enforceOutcomeCompleteness({
      ...base,
      terminal_step: 'recrawl_confirmed',
      reason: 'finding_absent_after_recrawl',
      recrawl_result: null,
    })
    expect(row.terminal_step).toBe('evidence_incomplete')
    expect(row.reason).toBe('missing_evidence:after_evidence,deployment_id,recrawl_result')
  })

  it.each([
    ['status', { status: null }, 'after_evidence.status'],
    ['non-2xx status', { status: 404 }, 'after_evidence.status'],
    ['url', { url: '' }, 'after_evidence.url'],
    ['assertion not met', { postconditionMet: false }, 'after_evidence.value'],
    ['asserted value', { detail: '' }, 'after_evidence.value'],
    ['hash', { bodySha256: null }, 'after_evidence.bodySha256'],
    ['time', { fetchedAt: 'not a date' }, 'after_evidence.fetchedAt'],
  ])('incomplete after-evidence (%s) → never verified', (_label, patch, field) => {
    const prev = {
      ...COMPLETE_PREV,
      [OUTCOME_KEYS.after('item-1')]: JSON.stringify({ ...AFTER, ...patch }),
    }
    const [row] = buildOutcomeRows(run(prev), new Map(), RECRAWL)
    expect(row.terminal_step).toBe('evidence_incomplete')
    expect(row.reason).toBe(`missing_evidence:${field}`)
  })

  it('a recrawl that is not a confirmation is flagged by missingVerifiedEvidence', () => {
    expect(
      missingVerifiedEvidence({
        after_evidence: { ...AFTER },
        deployment_id: 'd',
        recrawl_result: { crawlRunId: 'c', crawlStatus: 'complete', findingObserved: true },
      }),
    ).toEqual(['recrawl_result.confirmed'])
    expect(
      missingVerifiedEvidence({
        after_evidence: { ...AFTER },
        deployment_id: 'd',
        recrawl_result: { crawlRunId: null, crawlStatus: 'complete', findingObserved: false },
      }),
    ).toEqual(['recrawl_result.confirmed'])
  })

  it('leaves non-verified outcomes untouched (no evidence is required to record a failure)', () => {
    const rows = buildOutcomeRows(
      run({}, { items: [item({ status: 'failed', failureReason: 'x', commitSha: null, previewVerifiedAt: null })] }),
      new Map(),
      null,
    )
    expect(rows[0].terminal_step).toBe('apply_failed')
    const passthrough: FixOutcomeRow = { ...rows[0], terminal_step: 'noop', reason: 'n' }
    expect(enforceOutcomeCompleteness(passthrough)).toBe(passthrough)
  })

  it('evidence_incomplete is a known terminal step (DB CHECK lists it too)', () => {
    expect(OUTCOME_TERMINAL_STEPS).toContain('evidence_incomplete')
  })

  it('no row built by the ledger is ever verified without all three', () => {
    // Every combination of present/absent evidence: only the full set verifies.
    const combos = [0, 1, 2, 3, 4, 5, 6, 7]
    for (const mask of combos) {
      const prev: Record<string, string> = {}
      if (mask & 1) prev[OUTCOME_KEYS.after('item-1')] = JSON.stringify(AFTER)
      if (mask & 2) prev[OUTCOME_KEYS.productionDeploymentId] = '4123456789'
      const [row] = buildOutcomeRows(run(prev), new Map(), mask & 4 ? RECRAWL : null)
      const verified = row.terminal_step === 'recrawl_confirmed'
      expect(verified).toBe(mask === 7)
      if (verified) {
        expect(row.after_evidence).not.toBeNull()
        expect(row.deployment_id).not.toBeNull()
        expect(row.recrawl_result).not.toBeNull()
      }
    }
  })
})
