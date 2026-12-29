import { describe, expect, it } from 'vitest'
import { fixItemTone, fixSteps, fixTitle, type FixProgressInput } from './fix-view'

const base: FixProgressInput = {
  status: 'proposed',
  runCreatedAt: '2026-12-28T07:47:00Z',
  prNumber: null,
  prUrl: null,
  mergeSha: null,
  mergedAt: null,
  approvedAt: null,
  previewVerifiedAt: null,
  productionVerifiedAt: null,
  recrawl: null,
}

describe('fix view', () => {
  it('always shows the six steps in order', () => {
    expect(fixSteps(base).map((s) => s.label)).toEqual([
      'Proposed',
      'PR opened',
      'Preview checked',
      'Merged',
      'Live checked',
      'Recrawl confirmed',
    ])
    expect(fixSteps(base).map((s) => s.state)).toEqual(['done', 'current', 'todo', 'todo', 'todo', 'todo'])
  })
  it('never makes up a time that was not stored', () => {
    const steps = fixSteps({ ...base, status: 'verified_live', prNumber: 62, mergeSha: 'abc' })
    const timed = fixSteps({ ...base, prNumber: 62, prOpenedAt: '2026-12-28T09:00:00Z', mergedAt: '2026-12-28T09:05:00Z' })
    expect([timed[1].at, timed[3].at]).toEqual(['2026-12-28T09:00:00Z', '2026-12-28T09:05:00Z'])
    expect(steps[1]).toMatchObject({ state: 'done', at: null, detail: 'Pull request #62' })
    expect(steps[3]).toMatchObject({ state: 'done', at: null })
  })
  it('confirms the recrawl only when the problem was gone', () => {
    const live = { ...base, status: 'verified_live', prNumber: 1, productionVerifiedAt: '2026-12-28T08:00:00Z' }
    expect(fixSteps({ ...live, recrawl: { finishedAt: 'x', findingObserved: true } })[5].state).toBe('failed')
    expect(fixSteps({ ...live, recrawl: { finishedAt: 'x', findingObserved: false } })[5].state).toBe('done')
    expect(fixSteps(live)[5].state).toBe('todo')
  })
  it('uses green for verified live only', () => {
    expect(fixItemTone('verified_live')).toBe('live')
    for (const s of ['failed', 'noop', 'merged', 'pr_open']) expect(fixItemTone(s)).not.toBe('live')
  })
  it('titles a fix by what it did', () => {
    expect(fixTitle('auto-self-canonical', 'x')).toMatch(/canonical/)
    expect(fixTitle('unknown', 'Something changed.')).toBe('Something changed')
  })
})
