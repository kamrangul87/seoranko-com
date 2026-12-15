import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appendOutcomeRecordLocal, defaultOutcomeRecordRoot, isTestRuntime } from './outcome-record'

describe('outcome record under tests', () => {
  it('never writes the tracked ledger: default root is a temp dir', () => {
    expect(isTestRuntime()).toBe(true)
    const root = realpathSync(defaultOutcomeRecordRoot())
    expect(root.startsWith(realpathSync(tmpdir()))).toBe(true)
    expect(root).not.toBe(realpathSync(process.cwd()))

    const r = appendOutcomeRecordLocal({
      origin: 'https://example.com',
      topicId: '1',
      verdict: 'example-verdict',
      pageUrl: 'https://example.com/',
      detectedAt: '2026-01-01T00:00:00Z',
      fixedAt: '2026-01-02T00:00:00Z',
      prUrl: 'https://github.com/o/r/pull/1',
      prNumber: 1,
      autoMerged: false,
      productionVerify: 'OK',
      productionVerifyDetail: 'ok',
      productionVerifiedAt: '2026-01-02T00:00:00Z',
      outcome: 'closed',
    })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.path).not.toBe(resolve(process.cwd(), 'docs/fix-strategies/FIX_VERIFY_OUTCOME_RECORD.md'))
    }
  })
})
