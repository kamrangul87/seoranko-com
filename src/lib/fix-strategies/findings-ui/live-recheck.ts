/**
 * Live re-check for one finding: fetch the URL it is about once (crawler
 * identity, safe fetch) and say whether the condition is still there.
 *
 * Used for "May already be fixed: recrawl to confirm". It never resolves a
 * finding: only the next crawl does (same evidence rule as every finding).
 */

import { hasNoindexDirective } from '@/lib/fix-strategies/shared/response-signals'
import { findingTargetUrl } from './finding-guidance'

export type LiveRecheck = {
  checkedAt: string
  url: string
  /** HTTP status of the final response, null when the fetch failed. */
  status: number | null
  /** true = condition gone, false = still there, null = couldn't tell. */
  conditionGone: boolean | null
  /** Plain words: what the fetch saw. */
  observed: string
}

/** Re-use a stored result younger than this instead of fetching again. */
export const LIVE_RECHECK_TTL_MS = 10 * 60_000

const NOINDEX_KINDS = new Set([
  'broken-internal-link/200-noindex',
  'indexability/noindex-should-index',
])
const DEAD_KINDS = new Set(['broken-internal-link/404', 'broken-internal-link/410', 'sitemap/not-indexable'])

export function supportsLiveRecheck(kind: string): boolean {
  return NOINDEX_KINDS.has(kind) || DEAD_KINDS.has(kind)
}

type Fetcher = (url: string) => Promise<
  | { ok: true; status: number; text: string; headers: Headers }
  | { ok: false; error: string }
>

export async function recheckFindingLive(
  f: { kind: string; pageUrl: string | null; evidenceValues: Record<string, unknown> | null },
  fetcher: Fetcher,
  now: () => Date = () => new Date(),
): Promise<LiveRecheck | null> {
  if (!supportsLiveRecheck(f.kind)) return null
  const url = findingTargetUrl({ kind: f.kind, pageUrl: f.pageUrl, evidenceValues: f.evidenceValues })
  if (!url) return null
  const r = await fetcher(url)
  const checkedAt = now().toISOString()
  if (!r.ok) {
    return { checkedAt, url, status: null, conditionGone: null, observed: `Couldn't load the page (${r.error})` }
  }
  if (NOINDEX_KINDS.has(f.kind)) {
    if (r.status < 200 || r.status >= 300) {
      return { checkedAt, url, status: r.status, conditionGone: null, observed: `Page returned ${r.status}` }
    }
    const noindex = hasNoindexDirective(r.headers, r.text, r.headers.get('content-type'))
    return {
      checkedAt,
      url,
      status: r.status,
      conditionGone: !noindex,
      observed: noindex ? 'Still marked noindex' : 'No noindex any more (the page can be indexed)',
    }
  }
  const ok = r.status >= 200 && r.status < 300
  return {
    checkedAt,
    url,
    status: r.status,
    conditionGone: ok,
    observed: ok ? `Page now returns ${r.status}` : `Page still returns ${r.status}`,
  }
}

export function isFreshRecheck(r: LiveRecheck | null | undefined, now = Date.now()): boolean {
  return !!r && now - Date.parse(r.checkedAt) < LIVE_RECHECK_TTL_MS
}
