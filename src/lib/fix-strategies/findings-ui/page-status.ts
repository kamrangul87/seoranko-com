/**
 * The HTTP status shown with a finding's evidence. It is copied into the
 * finding when the finding is stored, so it doesn't depend on what the crawl
 * keeps afterwards; findings stored before that read it from the crawl's page
 * list.
 */
import { normalizeFixStrategyUrl } from '@/lib/fix-strategies/shared/url-normalize'
import { jsOnlyEvidence } from '@/lib/fix-strategies/topic-75/copy'
import type { PersistedFindingRow } from './crawl/constants'
import type { FindingsStore } from './crawl/store'
import { findingTargetUrl } from './finding-guidance'

type HasUrl = { kind: string; pageUrl: string | null; evidenceValues: Record<string, unknown> | null }

/** The URL the evidence is about: the one the status belongs to. */
export function evidenceUrl(f: HasUrl): string | null {
  return jsOnlyEvidence(f.kind, f.evidenceValues)?.examples[0]!.url ?? findingTargetUrl(f)
}

export function pageStatusKey(url: string): string {
  return (normalizeFixStrategyUrl(url) ?? url).replace(/\/$/, '')
}

function withStatus<T extends HasUrl>(f: T, statuses: ReadonlyMap<string, number>): T {
  const url = evidenceUrl(f)
  const status = url ? statuses.get(pageStatusKey(url)) : undefined
  return status == null ? f : { ...f, evidenceValues: { ...f.evidenceValues, pageStatus: status } }
}

/** Findings of one crawl, each with the status that crawl got for its URL. */
export async function attachPageStatus<T extends HasUrl>(store: FindingsStore, runId: string, findings: T[]): Promise<T[]> {
  const urls = findings.map(evidenceUrl).filter((u): u is string => !!u)
  if (urls.length === 0) return findings
  const statuses = await store.pageStatuses(runId, Array.from(new Set(urls)))
  return findings.map((f) => withStatus(f, statuses))
}

/** Same, for stored findings: each is read from the crawl that last saw it. */
export async function fillMissingPageStatus(store: FindingsStore, rows: PersistedFindingRow[]): Promise<PersistedFindingRow[]> {
  const byRun = new Map<string, PersistedFindingRow[]>()
  for (const r of rows) {
    if (typeof r.evidenceValues?.pageStatus === 'number' || !r.lastSeenRunId) continue
    byRun.set(r.lastSeenRunId, [...(byRun.get(r.lastSeenRunId) ?? []), r])
  }
  if (byRun.size === 0) return rows
  const filled = new Map<string, PersistedFindingRow>()
  await Promise.all(
    Array.from(byRun.entries()).map(async ([runId, list]) => {
      try {
        for (const f of await attachPageStatus(store, runId, list)) filled.set(f.id, f)
      } catch (err) {
        // The finding is still true without its status; the page says "Not recorded".
        console.error('[findings] page status unreadable', { runId, error: err instanceof Error ? err.message : String(err) })
      }
    }),
  )
  return rows.map((r) => filled.get(r.id) ?? r)
}
