/**
 * Re-scores stored findings with today's rules, from what the crawl kept: the
 * finding's own evidence. Page HTML is gone once a crawl has finished, so a
 * rule that changes after the crawl is applied here, on every read, and the
 * next crawl then stores the corrected result. Pure: nothing is written.
 *
 * A finding whose stored evidence can no longer support it is not shown.
 */
import { isNeverArticleUrl } from '../shared/page-type'
import { isDepthPage, isReportableDepth } from '../topic-45/reportable'
import { redirectEndsOnSamePage } from '../topic-42/same-page'
import { classifyFindingBucket } from './buckets'
import type { PersistedFindingRow } from './crawl/constants'
import { classifyFinding } from './finding-class'

export type NotShownReason =
  | 'not-a-search-issue'
  | 'within-normal-click-depth'
  | 'not-an-article-page'
  | 'link-already-names-the-final-page'
  | 'image-size-misread'

export type StoredFindingsScored<T> = { shown: T[]; notShown: Array<{ row: T; reason: NotShownReason }> }

/** Image evidence written since image files are cached as bytes (30 Dec 2026). */
export const IMAGE_SIZE_EVIDENCE_VERSION = 2

type Scorable = Pick<PersistedFindingRow, 'kind' | 'verdict' | 'topicId' | 'bucket' | 'pageUrl' | 'affectedUrlCount' | 'detail' | 'evidenceValues' | 'proposedDiff'>

function members(row: Scorable): string[] {
  const m = row.evidenceValues?.memberUrls
  const urls = Array.isArray(m) ? m.filter((u): u is string => typeof u === 'string' && u !== '') : []
  return urls.length > 0 ? urls : row.pageUrl ? [row.pageUrl] : []
}

/** The row for the pages that remain; null when none does. */
function keepPages<T extends Scorable>(row: T, keep: (url: string) => boolean): T | null {
  const all = members(row)
  const left = all.filter(keep)
  if (left.length === 0) return null
  if (left.length === all.length) return row
  return {
    ...row,
    pageUrl: row.pageUrl && left.includes(row.pageUrl) ? row.pageUrl : left[0]!,
    affectedUrlCount: left.length,
    evidenceValues: { ...row.evidenceValues, memberUrls: left },
  }
}

function scoreOne<T extends Scorable>(row: T): T | NotShownReason {
  const ev = row.evidenceValues ?? {}
  if (classifyFinding(row) === 'NOT_A_FINDING') return 'not-a-search-issue'

  switch (row.kind) {
    case 'internal-links/crawl-depth':
      if (!isReportableDepth(ev.depth as number | null)) return 'within-normal-click-depth'
      return keepPages(row, isDepthPage) ?? 'within-normal-click-depth'
    case 'structured-data/missing-article':
      return keepPages(row, (u) => !isNeverArticleUrl(u)) ?? 'not-an-article-page'
    case 'internal-link/points-at-redirect':
    case 'internal-links/through-redirects': {
      const to = ev.toUrl ?? ev.rewriteHref
      if (typeof ev.href === 'string' && typeof to === 'string' && redirectEndsOnSamePage(ev.href, to, row.pageUrl)) {
        return 'link-already-names-the-final-page'
      }
      return row
    }
    case 'performance/img-missing-dimensions':
      if (ev.sizeEvidence === IMAGE_SIZE_EVIDENCE_VERSION) return row
      if (/ratio/.test(row.verdict)) return 'image-size-misread'
      // The missing attributes are true; the size read from the file may not be.
      return { ...row, proposedDiff: null, evidenceValues: { ...ev, right: null } }
    case 'structured-data/deprecated-types': {
      if (typeof ev.typeName === 'string') return row
      const m = /(\w+) rich results withdrawn (.+?) \(/.exec(row.detail)
      const typeName = m?.[1] ?? (row.verdict.startsWith('d17-faq') ? 'FAQPage' : null)
      return typeName ? { ...row, evidenceValues: { ...ev, typeName, withdrawn: m?.[2] ?? null } } : row
    }
    default:
      return row
  }
}

export function scoreStoredFindings<T extends Scorable>(rows: readonly T[]): StoredFindingsScored<T> {
  const out: StoredFindingsScored<T> = { shown: [], notShown: [] }
  for (const row of rows) {
    const r = scoreOne(row)
    if (typeof r === 'string') out.notShown.push({ row, reason: r })
    // A row stored as actionable under an older classification.
    else if (r.bucket === 'actionable' && classifyFindingBucket(r) === 'informational') out.shown.push({ ...r, bucket: 'informational' })
    else out.shown.push(r)
  }
  return out
}
