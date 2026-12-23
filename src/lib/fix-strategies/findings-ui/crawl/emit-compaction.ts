/**
 * Internal ("left alone") detector emits — suppressed / ok audit rows — are
 * 99.7 % of staged emits: run 2079b93d (minsofurniture.co.uk, 167 pages) had
 * 50,544 run_emits, 49,185 internal (~303 rows per page; topic 74
 * "not_origin_prefixed_external" alone 22,393). Every post-crawl read and the
 * rollup paid for all of them.
 *
 * Internal emits are collapsed to one row per (topic, verdict, page) carrying
 * the count; actionable and informational emits are kept as they are.
 * Measured on that run: 49,185 → 5,926 internal rows (~303 → ~44 per page).
 */

import type { DetectorEmit } from './run-detectors'

export function compactInternalEmits(emits: DetectorEmit[]): DetectorEmit[] {
  const out: DetectorEmit[] = []
  const groups = new Map<string, { emit: DetectorEmit; count: number }>()
  for (const e of emits) {
    if (e.bucket !== 'internal') {
      out.push(e)
      continue
    }
    const key = `${e.topicId}\u0001${e.verdict}\u0001${e.pageUrl ?? ''}`
    const g = groups.get(key)
    if (g) g.count++
    else groups.set(key, { emit: e, count: 1 })
  }
  for (const { emit, count } of groups.values()) {
    out.push(
      count === 1
        ? emit
        : {
            ...emit,
            detail: `${emit.detail} (+${count - 1} more like this on the page)`,
            evidenceValues: { ...(emit.evidenceValues ?? {}), compactedCount: count },
          },
    )
  }
  return out
}
