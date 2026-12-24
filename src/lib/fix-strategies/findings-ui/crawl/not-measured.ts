import { classifyVerdictBucket } from '../buckets'
import { classifyFinding, findingCopy } from '../finding-class'
import type { CoverageNote } from './constants'
import type { DetectorEmit } from './run-detectors'

/**
 * TOOL_LIMITATION emits → one coverage note per (code, verdict): what
 * SEORANKO couldn't measure and on how many pages. Never a site finding.
 */
export function toolLimitationNotes(emits: readonly DetectorEmit[]): CoverageNote[] {
  const groups = new Map<string, { kind: string; verdict: string; topicId: string; pages: Set<string>; n: number }>()
  for (const e of emits) {
    if (classifyVerdictBucket(e.verdict) === 'internal') continue
    if (classifyFinding({ kind: e.kind, verdict: e.verdict, topicId: e.topicId }) !== 'TOOL_LIMITATION') continue
    const key = `${e.kind}|${e.verdict}`
    const g = groups.get(key) ?? { kind: e.kind, verdict: e.verdict, topicId: e.topicId, pages: new Set<string>(), n: 0 }
    const ev = e.evidenceValues as { aggregated?: boolean; pages?: number } | null
    if (ev?.aggregated && typeof ev.pages === 'number') g.n += ev.pages
    else if (e.pageUrl) g.pages.add(e.pageUrl)
    groups.set(key, g)
  }
  return Array.from(groups.values()).map((g) => ({
    code: 'not_measured' as const,
    detail: toolLimitationLine(g.verdict, g.kind, g.topicId, g.pages.size + g.n),
  }))
}

function toolLimitationLine(verdict: string, kind: string, topicId: string, pages: number): string {
  const on = `${pages} page${pages === 1 ? '' : 's'}`
  switch (verdict) {
    case 'human-review-unreadable-dimensions':
      return `Couldn't read the size of some image files (${on}), so image width/height wasn't checked there`
    case 'client_only-limited':
    case 'report-client-only-graph':
      return `Some pages build their links in JavaScript (${on}), so the orphan-page check is incomplete`
    case 'indeterminate-generateMetadata':
      return `Couldn't tell where the noindex comes from on ${on}`
    case 'human-review-indeterminate':
      return `Couldn't confirm whether canonical targets are noindexed (${on})`
    default: {
      const copy = findingCopy({ kind, verdict, topicId })
      return `${copy?.title ?? 'A check'}: couldn't be measured on ${on}`
    }
  }
}

/** Replace a run's not_measured notes with the current ones. */
export function mergeToolLimitationNotes(
  existing: readonly CoverageNote[] | null | undefined,
  next: readonly CoverageNote[] | null | undefined,
): CoverageNote[] {
  return [...(existing ?? []).filter((n) => n.code !== 'not_measured'), ...(next ?? [])]
}

