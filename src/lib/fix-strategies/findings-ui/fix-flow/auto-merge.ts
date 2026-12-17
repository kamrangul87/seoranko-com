/**
 * Opt-in auto-merge gates used by the fix run (fix-run/tick.ts, await_approval):
 * - connected site has auto_merge_enabled (default OFF)
 * - finding is auto-fixable (not human-review / report-only)
 * - single-file blast radius (blast-radius.ts), checked by the caller
 * The merge, production verify and outcome record happen in the fix run.
 */

import type { UiFinding, FindingSurfaceClass } from '../types'
import type { PersistedFindingRow } from '../crawl/constants'
import { canOfferFix } from '../buckets'
import { createServiceRoleClient } from '@/lib/supabase/service-role'
import { findOwnedSiteConnection } from '@/lib/site-connection-lookup'
import { normaliseDomain } from '@/lib/connected-sites'

export type AutoMergeGateResult =
  | { allowed: true }
  | { allowed: false; reason: string }

export function evaluateAutoMergeVerdictGate(
  finding: Pick<
    UiFinding | PersistedFindingRow,
    'surfaceClass' | 'autoFixable' | 'reportOnly' | 'verdict'
  > & {
    topicId?: string
    evidenceValues?: Record<string, unknown> | null
  },
): AutoMergeGateResult {
  if (finding.evidenceValues?.neverAutoMerge === true) {
    return {
      allowed: false,
      reason: 'never auto-merge — human approval is required',
    }
  }
  // Topic 72 privacy/consent is human-review only — never auto-merge.
  if (finding.topicId === '72') {
    return {
      allowed: false,
      reason: 'topic 72 privacy/consent is human-review only — never auto-merge',
    }
  }
  if (finding.reportOnly) {
    return { allowed: false, reason: 'report-only findings never auto-merge' }
  }
  if (!finding.autoFixable) {
    return { allowed: false, reason: 'finding is not auto-fixable' }
  }
  if (!canOfferFix(finding.surfaceClass as FindingSurfaceClass)) {
    return {
      allowed: false,
      reason: `surfaceClass=${finding.surfaceClass} — only auto-fixable may auto-merge`,
    }
  }
  if (
    finding.verdict.startsWith('human-review') ||
    finding.verdict.startsWith('report-')
  ) {
    return {
      allowed: false,
      reason: `verdict ${finding.verdict} is not auto-merge eligible`,
    }
  }
  // Footer/nav + Related articles + SPA shell canonical strip are
  // approval-required PRs — never auto-merge.
  if (
    finding.verdict === 'auto-add-nav-link' ||
    finding.verdict === 'auto-add-related-articles' ||
    finding.verdict === 'auto-strip-spa-shell-canonical'
  ) {
    return {
      allowed: false,
      reason: `${finding.verdict} requires human approval — never auto-merge`,
    }
  }
  return { allowed: true }
}

/** Read auto_merge_enabled for the finding's site (default false). */
export async function resolveSiteAutoMergeEnabled(input: {
  userId: string
  siteId?: string | null
  pageUrl?: string | null
  /** Test / operator override — still requires every other gate. */
  override?: boolean | null
}): Promise<{ enabled: boolean; source: string }> {
  if (input.override === true) {
    return { enabled: true, source: 'override' }
  }
  if (input.override === false) {
    return { enabled: false, source: 'override' }
  }

  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ||
    !process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  ) {
    return { enabled: false, source: 'default-off-no-db' }
  }

  try {
    const supabase = createServiceRoleClient()

    if (input.siteId) {
      const { data } = await supabase
        .from('connected_sites')
        .select('auto_merge_enabled, domain')
        .eq('id', input.siteId)
        .eq('user_id', input.userId)
        .maybeSingle()
      if (data) {
        return {
          enabled: Boolean(data.auto_merge_enabled),
          source: `connected_sites:${data.domain}`,
        }
      }
    }

    if (input.pageUrl) {
      const owned = await findOwnedSiteConnection(
        supabase,
        input.userId,
        input.pageUrl,
      )
      if (owned) {
        const { data } = await supabase
          .from('connected_sites')
          .select('auto_merge_enabled, domain')
          .eq('id', owned.siteId)
          .maybeSingle()
        if (data) {
          return {
            enabled: Boolean(data.auto_merge_enabled),
            source: `connected_sites:${data.domain}`,
          }
        }
      }

      // Detect-only crawls have null siteId — still honour domain setting.
      try {
        const host = normaliseDomain(new URL(input.pageUrl).hostname)
        const { data } = await supabase
          .from('connected_sites')
          .select('auto_merge_enabled, domain')
          .eq('user_id', input.userId)
          .ilike('domain', host)
          .maybeSingle()
        if (data) {
          return {
            enabled: Boolean(data.auto_merge_enabled),
            source: `connected_sites:${data.domain}`,
          }
        }
      } catch {
        /* ignore */
      }
    }
  } catch {
    return { enabled: false, source: 'default-off-lookup-error' }
  }

  return { enabled: false, source: 'default-off' }
}
