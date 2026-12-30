import { describe, expect, it } from 'vitest'
import { classifyFinding, FINDING_CLASSIFICATION } from './finding-class'
import { findingTone } from './site-view'
import {
  isOwnerActionableFinding,
  isReportOnlyOrInformational,
  ownerFacingFindingCounts,
  partitionPresentFindings,
} from './list-groups'
import type { UiFinding } from './types'

function ui(overrides: Partial<UiFinding> & Pick<UiFinding, 'id'>): UiFinding {
  return {
    topicId: '58',
    kind: 'topic/58',
    verdict: 'in-crawl-not-in-gsc-weak',
    severity: 'low',
    detail: 'weak',
    pageUrl: 'https://example.com/x',
    declarationSite: null,
    affectedUrlCount: 1,
    rolledUp: false,
    bucket: 'actionable',
    surfaceClass: 'report-only',
    autoFixable: false,
    reportOnly: true,
    proposedDiff: null,
    evidenceValues: null,
    sources: [],
    internalEvidence: [],
    dossierSlug: null,
    ownerPlainEnglish: 'Our crawl found this URL',
    sourceTier: 'OBSERVED',
    primarySourceId: null,
    whyNotAutoFixed: 'SEORANKO reports this for awareness',
    status: 'open',
    resolvedAt: null,
    fixedAt: null,
    verificationAt: null,
    postFixStatus: null,
    regressionObservedAt: null,
    acceptedAt: null,
    acceptedBy: null,
    ...overrides,
  }
}

describe('list-groups', () => {
  it('treats report-only Topic 58 as informational, not actionable', () => {
    const f = ui({ id: 't58' })
    expect(isReportOnlyOrInformational(f)).toBe(true)
    expect(isOwnerActionableFinding(f)).toBe(false)
  })

  it('treats stale stored Topic 58 as informational even if bucket is still actionable', () => {
    const f = ui({
      id: 'stale-58',
      bucket: 'actionable',
      surfaceClass: 'finding',
      reportOnly: false,
      verdict: 'in-crawl-not-in-gsc-weak',
    })
    expect(isReportOnlyOrInformational(f)).toBe(true)
    expect(partitionPresentFindings([f]).needsYou).toHaveLength(0)
    expect(partitionPresentFindings([f]).info.map((x) => x.id)).toEqual(['stale-58'])
  })

  it('Needs you takes only problems that block indexing, for every code and verdict', () => {
    const verdicts = ['auto-fix', 'human-review', 'human-review-consent-missing', 'observation-x']
    for (const e of FINDING_CLASSIFICATION) {
      for (const verdict of [...verdicts, ...Object.keys(e.verdictClass ?? {}), ...Object.keys(e.verdictCopy ?? {})]) {
        for (const topicId of e.topicIds) {
          for (const bucket of ['actionable', 'informational'] as const) {
            const row = { id: `${e.kind}/${verdict}`, topicId, kind: e.kind, verdict, bucket, surfaceClass: 'human-review' as const, reportOnly: false }
            const f = ui({ ...row, findingClass: classifyFinding(row) })
            const wanted = classifyFinding(row) === 'BLOCKS_INDEXING' && bucket === 'actionable'
            expect(partitionPresentFindings([f]).needsYou.length, `${f.id} (${bucket})`).toBe(wanted ? 1 : 0)
            // The customer's Audit page: "Blocks indexing" and "Needs you".
            if (['blocks', 'needs'].includes(findingTone(f))) expect(f.findingClass, f.id).toBe('BLOCKS_INDEXING')
          }
        }
      }
    }
  })

  it('a privacy check is never a finding, even when stored as human-review', () => {
    const f = ui({ id: 't72', topicId: '72', kind: 'privacy/consent', verdict: 'human-review-consent-missing', surfaceClass: 'human-review', reportOnly: false })
    expect(classifyFinding(f)).toBe('NOT_A_FINDING')
    expect(partitionPresentFindings([f]).needsYou).toHaveLength(0)
    expect(findingTone(f)).toBe('info')
  })

  it('excludes report-only from Needs you and the actionable count', () => {
    const report = ui({ id: 't58' })
    const human = ui({
      id: 'noindex',
      topicId: '19',
      kind: 'indexability/noindex-should-index',
      verdict: 'human-review',
      surfaceClass: 'human-review',
      reportOnly: false,
    })
    const parts = partitionPresentFindings([report, human])
    expect(parts.needsYou.map((x) => x.id)).toEqual(['noindex'])
    expect(parts.info.map((x) => x.id)).toEqual(['t58'])
    expect(
      ownerFacingFindingCounts({
        counts: { actionable: 2, informational: 0, internal: 0 },
        findings: [report, human],
      }),
    ).toEqual({ actionable: 1, informational: 1, internal: 0 })
  })
})
