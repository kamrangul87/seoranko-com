/**
 * Auto-merge gates + blast-radius.
 */

import { describe, expect, it } from 'vitest'
import {
  assessSingleFileBlastRadius,
  isBlockedAutoMergePath,
} from './blast-radius'
import { evaluateAutoMergeVerdictGate } from './auto-merge'

describe('blast-radius', () => {
  it('allows a single content HTML file', () => {
    const r = assessSingleFileBlastRadius([
      'public/blog/mot-advisories-explained-uk.html',
    ])
    expect(r.ok).toBe(true)
  })

  it('blocks multi-file PRs', () => {
    const r = assessSingleFileBlastRadius(['a.html', 'b.html'])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/single-file/)
  })

  it('blocks site-wide config and shared layouts', () => {
    for (const p of [
      'vercel.json',
      'next.config.mjs',
      'public/robots.txt',
      'app/sitemap.ts',
      'app/layout.tsx',
      'middleware.ts',
      'components/SiteLayout.tsx',
    ]) {
      expect(isBlockedAutoMergePath(p), p).toBe(true)
    }
  })
})

describe('evaluateAutoMergeVerdictGate', () => {
  it('allows auto-fixable only', () => {
    expect(
      evaluateAutoMergeVerdictGate({
        surfaceClass: 'auto-fixable',
        autoFixable: true,
        reportOnly: false,
        verdict: 'auto-set-dimensions',
      }).allowed,
    ).toBe(true)
  })

  it('refuses findings marked neverAutoMerge', () => {
    expect(
      evaluateAutoMergeVerdictGate({
        surfaceClass: 'auto-fixable',
        autoFixable: true,
        reportOnly: false,
        verdict: 'auto-fixable',
        evidenceValues: { neverAutoMerge: true },
      }).allowed,
    ).toBe(false)
  })

  it('refuses human-review and report-only', () => {
    expect(
      evaluateAutoMergeVerdictGate({
        surfaceClass: 'human-review',
        autoFixable: false,
        reportOnly: false,
        verdict: 'human-review-no-height-auto',
      }).allowed,
    ).toBe(false)
    expect(
      evaluateAutoMergeVerdictGate({
        surfaceClass: 'report-only',
        autoFixable: false,
        reportOnly: true,
        verdict: 'report-omission',
      }).allowed,
    ).toBe(false)
  })
})
