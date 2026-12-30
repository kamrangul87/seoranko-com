/**
 * Checks SEORANKO still runs but never shows as findings (legal compliance,
 * and stored findings today's rules no longer support). SEORANKO's own
 * engineers see them in the engineering view; customers don't.
 */
import type { PersistedFindingRow } from './crawl/constants'
import type { FindingsStore } from './crawl/store'
import { ENGINEERING_ONLY_TOPICS } from './finding-class'
import { isCurrentlyPresentFindingStatus } from './finding-status'
import { aggregateLeftAlone } from './map-persisted'
import type { NotShownReason } from './stored-finding-rules'
import type { LeftAloneItem, UiFinding } from './types'

const WHY: Record<NotShownReason, string> = {
  'not-a-search-issue': 'Checked, but not something Google Search asks for.',
  'within-normal-click-depth': 'A normal number of clicks from the home page, or not a page.',
  'not-an-article-page': 'Not an article page.',
  'link-already-names-the-final-page': 'The link already names the page the redirect ends on.',
  'image-size-misread': 'The image size was misread by an earlier version of this check.',
}

export async function leftAloneForViewer(input: {
  store: FindingsStore
  runId: string | null
  findings: UiFinding[]
  notShown: Array<{ row: PersistedFindingRow; reason: NotShownReason }>
  engineer: boolean
}): Promise<LeftAloneItem[]> {
  const items = [...input.findings]
  if (!input.engineer) return aggregateLeftAlone(items)

  const hidden = input.notShown.filter(({ row }) => isCurrentlyPresentFindingStatus(row.status))
  const [attached, loose] = await Promise.all([
    input.store.listEvidenceForFindingIds(input.notShown.filter(({ row }) => ENGINEERING_ONLY_TOPICS.includes(row.topicId)).map(({ row }) => row.id)),
    input.runId ? input.store.listUnattachedEvidence(input.runId, [...ENGINEERING_ONLY_TOPICS]) : [],
  ])
  return aggregateLeftAlone([
    ...items,
    ...hidden.map(({ row, reason }) => ({
      topicId: row.topicId,
      internalEvidence: [{ verdict: row.verdict, detail: row.detail, pageUrl: row.pageUrl, whyNotFixed: WHY[reason] }],
    })),
    ...[...attached.filter((e) => e.runId === input.runId), ...loose].map((e) => ({
      topicId: e.topicId,
      internalEvidence: [{ verdict: e.verdict, detail: e.detail, pageUrl: e.pageUrl, whyNotFixed: WHY['not-a-search-issue'] }],
    })),
  ])
}
