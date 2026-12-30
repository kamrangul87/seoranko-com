/**
 * The fixture e2e compares a crawl of the seed site with expected.json
 * exactly. This replays the stored detector emits of seed crawl b4ad9cf0
 * (e2e 7162885a, passed 24 Dec) through today's classification and rollup,
 * applies the source-resolve promotion production applies (registered
 * auto-* transform + resolved file → auto-fixable, actionable rows only),
 * and checks the result against expected.json with the e2e's own compare.
 */
import { describe, expect, it } from 'vitest'
import emits from './__fixtures__/seed-run-b4ad9cf0-emits.json'
import { compareFindingsExact, loadExpectedFindings } from './compare'
import { classifyFindingBucket } from '@/lib/fix-strategies/findings-ui/buckets'
import { rollupAndClassify, type DetectorEmit } from '@/lib/fix-strategies/findings-ui/crawl/run-detectors'
import { isReportableDepth } from '@/lib/fix-strategies/topic-45/reportable'
import { isTransformRegistered } from '@/lib/fix-strategies/findings-ui/fix-run/apply-registry'

function observedFromSeedEmits() {
  const input = (emits as Array<Omit<DetectorEmit, 'bucket'>>).map((e) => ({
    ...e,
    bucket: classifyFindingBucket({ verdict: e.verdict, kind: e.kind, topicId: e.topicId }),
  })) as DetectorEmit[]
  // Click depth is no longer emitted up to 4 clicks (topic-45/reportable.ts).
  const emitted = input.filter((e) => e.topicId !== '45' || isReportableDepth(e.evidenceValues?.depth as number | undefined))
  const { findings } = rollupAndClassify(emitted)
  return findings.map((f) => {
    const promote = f.bucket === 'actionable' && /^auto-/.test(f.verdict) && isTransformRegistered(f.topicId, f.verdict)
    const members = (f.evidenceValues?.memberUrls as string[] | undefined) ?? undefined
    return {
      topicId: f.topicId,
      verdict: f.verdict,
      pageUrl: f.pageUrl,
      surfaceClass: promote ? 'auto-fixable' : f.surfaceClass,
      autoFixable: promote ? true : f.autoFixable,
      bucket: f.bucket,
      ...(members && members.length > 1 ? { memberUrls: members } : {}),
    }
  })
}

describe('fixture expected.json under the findings classification', () => {
  it('seed crawl emits roll up to exactly expected.json', () => {
    const observed = observedFromSeedEmits()
    const r = compareFindingsExact(observed, loadExpectedFindings())
    if (!r.ok) console.log(JSON.stringify(observed, null, 1))
    expect(r).toEqual({ ok: true })
  })

  it('only indexing blockers are offered as fixes', () => {
    const fixable = loadExpectedFindings().filter((f) => f.autoFixable)
    expect(fixable.map((f) => `${f.topicId}/${f.verdict}`).sort()).toEqual([
      '14/auto-self-canonical',
      '17/auto-collapse-redundant',
      '26/auto-remove-confirmed-4xx',
      '26/auto-replace-single-hop-redirect',
    ])
  })
})
