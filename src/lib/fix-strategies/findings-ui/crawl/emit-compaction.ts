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


/**
 * After a run finishes, "left alone" (internal) emits are kept aggregated
 * only: one row per (check, verdict) with the number of pages and up to five
 * sample pages. Rolled-up findings and their evidence are stored separately,
 * so nothing a finding or proof page shows depends on the per-page rows.
 * Run 0f13283c: 6,453 internal rows (about 3.4 MB) → one row per verdict.
 */
export const AGGREGATED_SAMPLE_PAGES = 5

export function aggregateInternalEmits(emits: DetectorEmit[]): DetectorEmit[] {
  const groups = new Map<string, { first: DetectorEmit; pages: Set<string>; samples: string[]; extraPages: number }>()
  for (const e of emits) {
    if (e.bucket !== 'internal') continue
    const key = `${e.topicId}\u0001${e.verdict}`
    let g = groups.get(key)
    if (!g) {
      g = { first: e, pages: new Set(), samples: [], extraPages: 0 }
      groups.set(key, g)
    }
    const ev = (e.evidenceValues ?? {}) as { aggregated?: boolean; pages?: number; samplePages?: string[] }
    if (ev.aggregated) {
      g.extraPages += ev.pages ?? 0
      for (const p of ev.samplePages ?? []) {
        if (g.samples.length < AGGREGATED_SAMPLE_PAGES && !g.samples.includes(p)) g.samples.push(p)
      }
      continue
    }
    const page = e.pageUrl ?? ''
    if (!g.pages.has(page)) {
      g.pages.add(page)
      if (page && g.samples.length < AGGREGATED_SAMPLE_PAGES) g.samples.push(page)
    }
  }
  return Array.from(groups.values()).map(({ first, pages, samples, extraPages }) => {
    const n = pages.size + extraPages
    return {
      ...first,
      pageUrl: '',
      detail: `${n} page${n === 1 ? '' : 's'} left alone (${first.verdict})`,
      evidenceValues: { aggregated: true, pages: n, samplePages: samples },
      bucket: 'internal' as const,
    }
  })
}
