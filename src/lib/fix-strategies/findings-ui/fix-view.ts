/** How a fix is shown: one status per item, and the six steps of the proof page. */

import type { StatusTone } from '@/design/tokens'
import { fullDateTime } from './site-view'

export function fixItemTone(status: string): StatusTone {
  switch (status) {
    case 'verified_live':
      return 'live'
    case 'failed':
      return 'needs'
    case 'noop':
      return 'info'
    default:
      return 'working'
  }
}

export type FixProgressInput = {
  status: string
  runCreatedAt: string | null
  prNumber: number | null
  prUrl: string | null
  mergeSha: string | null
  prOpenedAt?: string | null
  /** Merge time when recorded, else the approval that started the merge. */
  mergedAt: string | null
  approvedAt: string | null
  previewVerifiedAt: string | null
  productionVerifiedAt: string | null
  recrawl: { finishedAt?: string | null; findingObserved?: boolean | null } | null
}

export type FixProgressStep = {
  label: string
  state: 'done' | 'current' | 'failed' | 'todo'
  at: string | null
  detail?: string
}

/**
 * Proposed → PR opened → Preview checked → Merged → Live checked → Recrawl
 * confirmed. A step without a stored time says so; none is ever estimated.
 */
export function fixSteps(f: FixProgressInput): FixProgressStep[] {
  const live = Boolean(f.productionVerifiedAt) || f.status === 'verified_live'
  const merged = Boolean(f.mergedAt || f.mergeSha) || live
  const recrawled = f.recrawl?.findingObserved === false
  const steps: Array<{ label: string; done: boolean; at: string | null; detail?: string }> = [
    { label: 'Proposed', done: true, at: f.runCreatedAt },
    {
      label: 'PR opened',
      done: Boolean(f.prNumber || f.prUrl),
      at: f.prOpenedAt ?? null,
      detail: f.prNumber ? `Pull request #${f.prNumber}` : undefined,
    },
    { label: 'Preview checked', done: Boolean(f.previewVerifiedAt), at: f.previewVerifiedAt },
    {
      label: 'Merged',
      done: merged,
      at: f.mergedAt,
      detail: !f.mergedAt && merged && f.approvedAt ? `Approved ${fullDateTime(f.approvedAt)}` : undefined,
    },
    { label: 'Live checked', done: live, at: f.productionVerifiedAt },
    { label: 'Recrawl confirmed', done: recrawled, at: recrawled ? f.recrawl?.finishedAt ?? null : null },
  ]
  const lastDone = steps.map((s) => s.done).lastIndexOf(true)
  return steps.map((s, i) => {
    let state: FixProgressStep['state'] = s.done ? 'done' : 'todo'
    if (!s.done && i === lastDone + 1) {
      if (f.status === 'failed') state = 'failed'
      else if (i === 5 && f.recrawl?.findingObserved === true) state = 'failed'
      else if (i < 5) state = 'current'
    }
    const skipped = !s.done && i < lastDone
    return {
      label: s.label,
      state,
      at: s.done ? s.at : null,
      detail:
        s.detail ??
        (skipped
          ? 'Not recorded'
          : i === 5 && f.recrawl?.findingObserved === true
            ? 'The problem was still there'
            : undefined),
    }
  })
}

/** What each automatic fix did, in the past tense. */
const FIX_TITLE: Record<string, string> = {
  'auto-unwrap-origin-prefix': 'Repaired a link to another site that had your own domain added in front of it',
  'auto-remove-confirmed-4xx': 'Removed a page that no longer exists from the sitemap',
  'auto-replace-single-hop-redirect': 'Replaced a redirecting address in the sitemap with its final address',
  'auto-collapse-redundant': 'Removed a duplicate canonical tag',
  'auto-rewrite': 'Pointed an internal link straight at its final address',
  'auto-self-canonical': 'Made the page name itself as its preferred address (canonical tag)',
  'auto-remove-crawl-delay': 'Removed a crawl-delay line from robots.txt',
  'auto-set-dimensions': 'Added width and height to images, so the page stays still while it loads',
  'auto-strip-spa-shell-canonical': 'Removed a canonical tag that pointed every page at the homepage',
}

export function fixTitle(verdict: string | null | undefined, fallback: string): string {
  return FIX_TITLE[verdict ?? ''] ?? fallback.replace(/\.$/, '')
}
