/**
 * The stored findings of a site as every customer screen shows them: scored
 * with today's rules, counted from the same rows, each with its HTTP status.
 */
import type { PersistedFindingRow } from './crawl/constants'
import type { FindingsStore } from './crawl/store'
import { isCurrentlyPresentFindingStatus } from './finding-status'
import { isReportOnlyOrInformational } from './list-groups'
import { fillMissingPageStatus } from './page-status'
import { scoreStoredFindings, type StoredFindingsScored } from './stored-finding-rules'

type Scope = { siteId?: string | null; detectOrigin?: string | null; userId?: string }

export type ShownFindings = {
  /** Every row a customer may see, informational ones included. */
  rows: PersistedFindingRow[]
  notShown: StoredFindingsScored<PersistedFindingRow>['notShown']
  counts: { actionable: number; informational: number }
}

export async function loadShownFindings(store: FindingsStore, scope: Scope): Promise<ShownFindings> {
  const scored = scoreStoredFindings(await store.listFindings({ ...scope, includeInformational: true }))
  const present = scored.shown.filter((f) => isCurrentlyPresentFindingStatus(f.status))
  const statuses = new Map((await fillMissingPageStatus(store, present)).map((f) => [f.id, f]))
  const informational = present.filter((f) => isReportOnlyOrInformational(f)).length
  return {
    rows: scored.shown.map((f) => statuses.get(f.id) ?? f),
    notShown: scored.notShown,
    counts: { actionable: present.length - informational, informational },
  }
}
