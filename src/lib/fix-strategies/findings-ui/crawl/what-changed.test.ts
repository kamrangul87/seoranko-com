import { describe, expect, it } from 'vitest'
import {
  buildWhatChangedDigest,
  pickPreviousTerminalRunId,
} from './what-changed'
import type { PersistedFindingRow } from './constants'

function finding(
  overrides: Partial<PersistedFindingRow> & Pick<PersistedFindingRow, 'id'>,
): PersistedFindingRow {
  const now = '2026-09-28T12:00:00.000Z'
  const { id, ...rest } = overrides
  return {
    id,
    siteId: 'site-a',
    detectOrigin: null,
    userId: 'user-a',
    topicId: '19',
    kind: 'indexability/noindex-should-index',
    bucket: 'actionable',
    verdict: 'auto-add-canonical',
    severity: 'medium',
    rollupKey: `13|${id}`,
    declarationSite: null,
    affectedUrlCount: 1,
    pageUrl: 'https://example.com/page',
    detail: 'no canonical',
    autoFixable: true,
    reportOnly: false,
    surfaceClass: 'auto-fixable',
    proposedDiff: null,
    evidenceValues: null,
    sourceRows: [],
    sourcePath: null,
    sourceBlobSha: null,
    sourceResolvedAt: null,
    sourceUnresolvedReason: null,
    firstSeenRunId: 'run-cur',
    lastSeenRunId: 'run-cur',
    firstSeenAt: now,
    lastSeenAt: now,
    status: 'open',
    resolvedAt: null,
    fixedAt: null,
    verificationAt: null,
    postFixStatus: null,
    regressionObservedAt: null,
    acceptedAt: null,
    acceptedBy: null,
    acceptedFingerprint: null,
    ...rest,
  }
}

describe('pickPreviousTerminalRunId', () => {
  it('prefers prior scheduled terminal over manual', () => {
    const id = pickPreviousTerminalRunId(
      [
        {
          id: 'run-cur',
          status: 'partial',
          trigger: 'scheduled',
          createdAt: '2026-09-28T10:00:00.000Z',
        },
        {
          id: 'run-manual',
          status: 'complete',
          trigger: 'manual',
          createdAt: '2026-09-27T10:00:00.000Z',
        },
        {
          id: 'run-sched',
          status: 'complete',
          trigger: 'scheduled',
          createdAt: '2026-09-21T10:00:00.000Z',
        },
      ],
      'run-cur',
    )
    expect(id).toBe('run-sched')
  })

  it('falls back to any terminal when no prior scheduled', () => {
    expect(
      pickPreviousTerminalRunId(
        [
          {
            id: 'run-cur',
            status: 'complete',
            trigger: 'scheduled',
            createdAt: '2026-09-28T10:00:00.000Z',
          },
          {
            id: 'run-old',
            status: 'partial',
            trigger: 'manual',
            createdAt: '2026-09-20T10:00:00.000Z',
          },
        ],
        'run-cur',
      ),
    ).toBe('run-old')
  })
})

describe('buildWhatChangedDigest', () => {
  it('summarizes new / resolved / regressed vs previous run', () => {
    const digest = buildWhatChangedDigest({
      currentRunId: 'run-cur',
      previousRunId: 'run-prev',
      nowIso: '2026-09-28T12:00:00.000Z',
      findings: [
        finding({
          id: 'f-new',
          firstSeenRunId: 'run-cur',
          lastSeenRunId: 'run-cur',
          status: 'open',
        }),
        finding({
          id: 'f-resolved',
          firstSeenRunId: 'run-prev',
          lastSeenRunId: 'run-prev',
          status: 'resolved',
          resolvedAt: '2026-09-28T11:00:00.000Z',
          resolvedByRunId: 'run-cur',
        }),
        finding({
          id: 'f-regressed',
          firstSeenRunId: 'run-prev',
          lastSeenRunId: 'run-cur',
          status: 'regressed',
          resolvedAt: '2026-09-21T11:00:00.000Z',
          regressionObservedAt: '2026-09-28T11:30:00.000Z',
    acceptedAt: null,
    acceptedBy: null,
    acceptedFingerprint: null,
        }),
        finding({
          id: 'f-still',
          firstSeenRunId: 'run-prev',
          lastSeenRunId: 'run-cur',
          status: 'open',
        }),
        finding({
          id: 'f-internal',
          bucket: 'internal',
          firstSeenRunId: 'run-cur',
          lastSeenRunId: 'run-cur',
          status: 'open',
        }),
      ],
    })

    expect(digest.previousRunId).toBe('run-prev')
    expect(digest.newFindings.map((f) => f.id)).toEqual(['f-new'])
    expect(digest.resolvedFindings.map((f) => f.id)).toEqual(['f-resolved'])
    expect(digest.regressedFindings.map((f) => f.id)).toEqual(['f-regressed'])
    expect(digest.stillOpenCount).toBe(3) // new + regressed + still
    expect(digest.summaryLine).toContain('1 new finding')
    expect(digest.summaryLine).toContain('1 resolved')
    expect(digest.summaryLine).toContain('1 regression')
  })

  it('does not count informational or report-only rows as new findings', () => {
    const digest = buildWhatChangedDigest({
      currentRunId: 'run-cur',
      previousRunId: 'run-prev',
      findings: [
        finding({
          id: 'f-info-1',
          topicId: '58',
          kind: 'gsc/indexed-vs-crawl-mismatch',
          verdict: 'in-crawl-not-in-gsc-weak',
          bucket: 'informational',
          reportOnly: true,
          surfaceClass: 'report-only',
          autoFixable: false,
          pageUrl: 'https://example.com/a',
          firstSeenRunId: 'run-cur',
          lastSeenRunId: 'run-cur',
          status: 'open',
        }),
        finding({
          id: 'f-info-2',
          topicId: '58',
          kind: 'gsc/indexed-vs-crawl-mismatch',
          verdict: 'in-crawl-not-in-gsc-weak',
          bucket: 'actionable',
          reportOnly: true,
          surfaceClass: 'report-only',
          autoFixable: false,
          pageUrl: 'https://example.com/b',
          firstSeenRunId: 'run-cur',
          lastSeenRunId: 'run-cur',
          status: 'open',
        }),
        finding({
          id: 'f-real',
          firstSeenRunId: 'run-cur',
          lastSeenRunId: 'run-cur',
          status: 'open',
        }),
      ],
    })
    expect(digest.newFindings.map((f) => f.id)).toEqual(['f-real'])
    expect(digest.summaryLine).toContain('1 new finding')
    expect(digest.summaryLine).not.toMatch(/3 new/)
    expect(digest.newInformationalGroups).toHaveLength(1)
    expect(digest.newInformationalGroups[0]!.count).toBe(2)
    expect(digest.newInformationalGroups[0]!.pageUrls).toEqual([
      'https://example.com/a',
      'https://example.com/b',
    ])
  })

  it('groups identical-title new findings with a count and URLs', () => {
    const digest = buildWhatChangedDigest({
      currentRunId: 'run-cur',
      previousRunId: 'run-prev',
      findings: [
        finding({
          id: 'f-a',
          verdict: 'auto-remove-noindex',
          pageUrl: 'https://example.com/one',
          firstSeenRunId: 'run-cur',
          lastSeenRunId: 'run-cur',
          status: 'open',
        }),
        finding({
          id: 'f-b',
          verdict: 'auto-remove-noindex',
          pageUrl: 'https://example.com/two',
          firstSeenRunId: 'run-cur',
          lastSeenRunId: 'run-cur',
          status: 'open',
        }),
      ],
    })
    expect(digest.newFindingGroups).toHaveLength(1)
    expect(digest.newFindingGroups[0]!.count).toBe(2)
    expect(digest.newFindingGroups[0]!.pageUrls).toEqual([
      'https://example.com/one',
      'https://example.com/two',
    ])
    expect(digest.newFindingGroups[0]!.representativeId).toBe('f-a')
  })

  it('reports no changes when lifecycle is unchanged', () => {
    const digest = buildWhatChangedDigest({
      currentRunId: 'run-cur',
      previousRunId: 'run-prev',
      findings: [
        finding({
          id: 'f1',
          firstSeenRunId: 'run-prev',
          lastSeenRunId: 'run-cur',
          status: 'open',
        }),
      ],
    })
    expect(digest.summaryLine).toBe('No changes — 1 still open')
  })

  it('Phase 4: counts only findings this run resolved with evidence, and reports not re-checked', () => {
    const digest = buildWhatChangedDigest({
      currentRunId: 'run-cur',
      previousRunId: 'run-prev',
      findings: [
        // Resolved long ago (pre-Phase-4, no evidence) — not "since the previous crawl".
        finding({ id: 'old', status: 'resolved', lastSeenRunId: 'run-0', resolvedAt: '2026-09-01T00:00:00.000Z' }),
        finding({ id: 'now', status: 'resolved', lastSeenRunId: 'run-prev', resolvedAt: '2026-09-28T11:00:00.000Z', resolvedByRunId: 'run-cur' }),
        finding({ id: 'nr', status: 'open', lastSeenRunId: 'run-prev', lastRecheckRunId: 'run-cur', lastRecheckState: 'not_rechecked' }),
      ],
    })
    expect(digest.resolvedFindings.map((f) => f.id)).toEqual(['now'])
    expect(digest.notRecheckedCount).toBe(1)
    expect(digest.summaryLine).toContain('1 not re-checked')
  })
})
