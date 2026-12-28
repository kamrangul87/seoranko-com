import type { GooglesViewReasonKind } from './types'

export function reasonRowWhatToDo(opts: {
  kind: GooglesViewReasonKind
  problem: boolean
  coverageState: string
}): string {
  const { kind, problem } = opts
  if (kind === 'page_with_redirect') {
    return problem
      ? 'Fix redirect issues (sitemap, internal links, chains, or final status).'
      : 'These are old addresses that correctly point to your real pages. Google indexes the destination. No action needed.'
  }
  if (kind === 'alternate_canonical') {
    return problem
      ? 'The declared canonical target does not load, or names another page as canonical. Fix the canonical tag or the target page.'
      : 'These URLs correctly declare another page as canonical. Google indexes the canonical. No action needed.'
  }
  if (kind === 'not_found_404') {
    return problem
      ? 'Remove the URL from the sitemap and/or fix internal links pointing at it.'
      : 'Google recorded a 404. The URL is not a live indexing problem for your site. No action needed.'
  }
  if (kind === 'crawled_not_indexed' || kind === 'discovered_not_indexed') {
    return "This is Google's choice, not a technical error. SEORANKO can't force indexing."
  }
  return problem
    ? `Review the pages Google lists as “${opts.coverageState}”.`
    : `Google reports “${opts.coverageState}”. Open the row to see the pages.`
}

export const GOOGLES_VIEW_FRAMING =
  "Why Google lists pages as not indexed. Most reasons are normal. Only rows marked Yes need anything from you."
