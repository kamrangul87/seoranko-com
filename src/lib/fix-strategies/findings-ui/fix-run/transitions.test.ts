import { describe, expect, it, beforeEach } from 'vitest'
import {
  ALLOWED_RUN_TRANSITIONS,
  assertRunTransition,
  checkRunTransition,
  IllegalRunTransitionError,
} from './transitions'
import { RUN_PHASES, type FixRun, type FixRunItem, type FixRunPhase } from './types'
import { classifyItemOutcome, buildOutcomeRows } from './outcomes'
import {
  getFixRunStore,
  resetMemoryFixRunStore,
  useMemoryFixRunStore,
} from './store'

const MERGED = { mergeSha: 'abc1234def', mergedAt: null }

describe('fix-run state machine', () => {
  it('covers every phase', () => {
    expect(Object.keys(ALLOWED_RUN_TRANSITIONS).sort()).toEqual([...RUN_PHASES].sort())
  })

  const allowed: Array<[FixRunPhase, FixRunPhase]> = []
  for (const from of RUN_PHASES) {
    for (const to of ALLOWED_RUN_TRANSITIONS[from]) allowed.push([from, to])
  }

  it.each(allowed)('allows %s → %s (with merge evidence where required)', (from, to) => {
    expect(checkRunTransition(from, to, MERGED)).toEqual({ ok: true })
    expect(() => assertRunTransition('run-1', from, to, MERGED)).not.toThrow()
  })

  it('allows staying in the same phase (idempotent re-save)', () => {
    for (const p of RUN_PHASES) {
      expect(checkRunTransition(p, p)).toEqual({ ok: true })
    }
  })

  it.each<[FixRunPhase, FixRunPhase]>([
    ['create_branch', 'merge'],
    ['apply_next', 'await_approval'],
    ['ensure_pr', 'merge'],
    ['wait_preview', 'merge'],
    ['verify_preview_next', 'merge'],
    ['recrawl', 'merge'],
    ['done', 'merge'],
    ['done', 'apply_next'],
    ['recrawl', 'verify_production_next'],
  ])('throws on illegal %s → %s', (from, to) => {
    expect(() => assertRunTransition('run-1', from, to, MERGED)).toThrow(
      IllegalRunTransitionError,
    )
  })

  it('never enters production verify or recrawl without merge evidence', () => {
    expect(checkRunTransition('merge', 'verify_production_next', {}).ok).toBe(false)
    expect(checkRunTransition('verify_production_next', 'recrawl', {}).ok).toBe(false)
    expect(() =>
      assertRunTransition('run-1', 'await_approval', 'verify_production_next', {}),
    ).toThrow(/requires a merge SHA/)
  })

  it('owner-merge recovery may enter production verify from an earlier phase', () => {
    expect(
      checkRunTransition('wait_preview', 'verify_production_next', {
        mergedAt: '2026-12-16T00:00:00Z',
      }),
    ).toEqual({ ok: true })
  })
})

describe('store enforces transitions + duplicate saves do not double-advance', () => {
  beforeEach(() => {
    resetMemoryFixRunStore()
    useMemoryFixRunStore()
  })

  it('rejects an illegal jump on save', async () => {
    const store = getFixRunStore()
    const run = await store.createRun({
      userId: 'u',
      siteId: 's',
      findingIds: ['f1'],
      branchName: 'b',
    })
    run.phase = 'merge'
    await expect(store.saveRun(run)).rejects.toThrow(IllegalRunTransitionError)
    const reread = await store.getRun(run.id, 'u')
    expect(reread?.phase).toBe('create_branch')
  })

  it('a replayed transition from a stale copy cannot move the run again', async () => {
    const store = getFixRunStore()
    const run = await store.createRun({
      userId: 'u',
      siteId: 's',
      findingIds: ['f1'],
      branchName: 'b',
    })
    // Advance legitimately to verify_production_next (merged).
    for (const p of ['apply_next', 'ensure_pr', 'wait_preview', 'verify_preview_next', 'await_approval', 'merge'] as FixRunPhase[]) {
      run.phase = p
      await store.saveRun(run)
    }
    run.mergeSha = 'deadbeef'
    run.phase = 'verify_production_next'
    await store.saveRun(run)
    // A duplicate "merged" event replays the merge → await_approval step from
    // an old copy: illegal from the current phase, so it throws and writes nothing.
    const stale = structuredClone(run)
    stale.phase = 'await_approval'
    await expect(store.saveRun(stale)).rejects.toThrow(IllegalRunTransitionError)
    expect((await store.getRun(run.id, 'u'))?.phase).toBe('verify_production_next')
  })
})

function item(partial: Partial<FixRunItem>): FixRunItem {
  return {
    id: 'i1',
    runId: 'r1',
    findingId: 'f1',
    position: 0,
    status: 'pending',
    commitSha: null,
    path: null,
    previewVerifiedAt: null,
    productionVerifiedAt: null,
    failureReason: null,
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    ...partial,
  }
}

function run(partial: Partial<FixRun> = {}): FixRun {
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
    mergeSha: null,
    approvedAt: null,
    autoMergeAttempted: false,
    autoMergeBlockedReason: null,
    itemCursor: 0,
    errorDetail: null,
    summary: null,
    prevContents: {},
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    items: [],
    ...partial,
  }
}

describe('outcome classification (one terminal step + reason per item)', () => {
  const recrawl = (observed: boolean, crawlStatus = 'complete') => ({
    crawlRunId: 'c1',
    crawlStatus,
    findingObserved: { f1: observed },
    finishedAt: null,
    detail: '',
  })

  it.each([
    [item({ status: 'verified_live' }), run({ mergeSha: 'm' }), recrawl(false), 'recrawl_confirmed', 'finding_absent_after_recrawl'],
    [item({ status: 'verified_live' }), run({ mergeSha: 'm' }), recrawl(true), 'recrawl_not_confirmed', 'finding_still_detected'],
    [item({ status: 'verified_live' }), run({ mergeSha: 'm' }), recrawl(false, 'partial'), 'recrawl_not_confirmed', 'recrawl_partial'],
    [item({ status: 'verified_live' }), run({ mergeSha: 'm' }), null, 'recrawl_not_confirmed', 'recrawl_not_run'],
    [item({ status: 'noop', failureReason: 'already fixed' }), run(), null, 'noop', 'already fixed'],
    [item({ status: 'failed', failureReason: 'x' }), run(), null, 'apply_failed', 'x'],
    [item({ status: 'failed', commitSha: 'c', failureReason: 'y' }), run(), null, 'preview_verify_failed', 'y'],
    [item({ status: 'failed', commitSha: 'c', previewVerifiedAt: 't', failureReason: 'z' }), run({ mergeSha: 'm' }), null, 'production_verify_failed', 'z'],
    [item({ status: 'preview_verified' }), run({ autoMergeBlockedReason: 'multi-file' }), null, 'merge_blocked', 'awaiting_owner_merge: multi-file'],
    [item({ status: 'committed' }), run({ closedByCustomer: true }), null, 'abandoned', 'pr_closed_by_owner'],
    [item({ status: 'committed' }), run({ errorDetail: 'No progress for 15 minutes' }), null, 'abandoned', 'No progress for 15 minutes'],
  ] as const)('%#: %s', (it_, run_, rc, step, reason) => {
    expect(classifyItemOutcome(run_, it_, rc)).toEqual({ step, reason })
  })

  it('builds one row per item with flow id = run item id', () => {
    const r = run({ items: [item({ id: 'a', status: 'noop' }), item({ id: 'b', status: 'failed' })] })
    const rows = buildOutcomeRows(r, new Map(), null)
    expect(rows.map((x) => x.run_item_id)).toEqual(['a', 'b'])
    expect(rows.every((x) => x.run_id === 'r1' && x.site_id === 's' && x.user_id === 'u')).toBe(true)
  })
})
