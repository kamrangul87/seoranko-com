/**
 * Per-site jurisdiction for topic 72. Explicit owner setting — never a silent
 * country default, and never auto-written legal text.
 */

import { ISO_3166_1 } from './iso-3166'

/** Stored value: the ISO code, except the United Kingdom, stored as 'UK' since before this list. */
export const SITE_JURISDICTION_OPTIONS: ReadonlyArray<{ value: string; label: string }> = ISO_3166_1.map(
  ([code, label]) => ({ value: code === 'GB' ? 'UK' : code, label }),
)

/** 'EU' was an option before the country list. Saved values stay valid; new choices are countries. */
export const LEGACY_JURISDICTION_LABELS: Record<string, string> = { EU: 'European Union' }

export type SiteJurisdiction = string

const ALLOWED = new Set<string>([
  ...SITE_JURISDICTION_OPTIONS.map((o) => o.value),
  ...Object.keys(LEGACY_JURISDICTION_LABELS),
])

export function normalizeSiteJurisdiction(
  raw: string | null | undefined,
): SiteJurisdiction | null {
  const upper = (raw ?? '').trim().toUpperCase()
  if (!upper) return null
  if (upper === 'GB' || upper === 'UNITED KINGDOM') return 'UK'
  if (upper === 'UNITED STATES' || upper === 'USA') return 'US'
  if (upper === 'EUROPEAN UNION' || upper === 'EEA') return 'EU'
  return ALLOWED.has(upper) ? upper : null
}

export function jurisdictionSettingsHref(siteId?: string | null): string {
  const hash = siteId ? `site-jurisdiction-${siteId}` : 'site-jurisdiction'
  return `/dashboard/settings#${hash}`
}

export const JURISDICTION_NOT_SET_VERDICT = 'human-review-jurisdiction-not-set'
