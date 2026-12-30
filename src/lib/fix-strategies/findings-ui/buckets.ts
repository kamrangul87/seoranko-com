/**
 * Classify detector verdicts into the three UI buckets.
 * Matches consolidation-audit / detector convention — no detector changes.
 */

import type { FindingBucket, FindingSurfaceClass } from './types'
import { classifyFinding, type FindingClass } from './finding-class'

function isInternalVerdict(verdict: string): boolean {
  return (
    verdict.startsWith('suppress-') ||
    verdict.startsWith('skip-') ||
    verdict === 'ok' ||
    verdict.startsWith('ok-') ||
    verdict.startsWith('ok/') ||
    verdict.startsWith('route-') ||
    // Transport-unreachable peer (TLS/DNS) — evidence only, not a finding.
    verdict === 'variant-not-reachable'
  )
}

function isInformationalVerdict(verdict: string): boolean {
  return (
    verdict.startsWith('informational-') ||
    verdict === 'informational' ||
    verdict.startsWith('report-sitewide') ||
    verdict.startsWith('metric-') ||
    verdict === 'client_only-limited' ||
    verdict === 'report-client-only-graph' ||
    verdict === 'informational-generated-only' ||
    // Topic 58 weak direction: absence from GSC top rows is not a defect.
    verdict === 'in-crawl-not-in-gsc-weak'
  )
}

/**
 * Detector verdicts outside the `auto-*` / `human-review*` families whose topic
 * dossier marks the case auto-fixable or human-review. Verdict → dossier slug
 * (docs/fix-strategies/<slug>.md). A test asserts every slug exists and its
 * "## verdict" section says auto-fixable or human-review.
 *
 * Only these, `auto-*` (fixable), `human-review` / `human-review-*` and
 * `observation-*` (human-review) are actionable. Everything else that is not
 * internal is informational — including verdicts no rule recognises.
 */
export const DOSSIER_ACTIONABLE_VERDICTS: Readonly<Record<string, string>> = {
  // Topic 13 — canonical tag absent
  'finding-absent-duplicates-proven': 'canonical__tag_absent',
  'finding-body-misplaced': 'canonical__tag_absent',
  // Topic 14 — canonical points to non-200
  'finding-canonical-chain': 'canonical__points_to_non_200',
  'finding-dead-4xx': 'canonical__points_to_non_200',
  'finding-soft-404': 'canonical__points_to_non_200',
  // Topic 15 — canonical points to noindexed
  'report-layout-cascade-source': 'canonical__points_to_noindexed',
  // Topics 8/10/11 — duplicate URL forms
  'finding-duplicate': 'duplicate-url__trailing_slash',
  // Topic 20 — meta robots vs X-Robots-Tag
  'finding-header-noindex-surprise': 'indexability__meta_robots_x_robots_disagree',
  'finding-meta-stricter': 'indexability__meta_robots_x_robots_disagree',
  'finding-nofollow-conflict': 'indexability__meta_robots_x_robots_disagree',
  // Topic 22 — robots.txt invalid or unreachable
  'critical-5xx-complete-disallow': 'robots__syntax_invalid_or_unreachable',
  // Topic 25 — sitemap XML invalid
  'critical-not-utf8': 'sitemap__xml_invalid',
  'critical-wrong-namespace': 'sitemap__xml_invalid',
  'critical-xml-unparseable': 'sitemap__xml_invalid',
  'high-index-over-limit': 'sitemap__xml_invalid',
  'high-loc-too-long': 'sitemap__xml_invalid',
  'high-over-size-limit': 'sitemap__xml_invalid',
  'high-over-url-limit': 'sitemap__xml_invalid',
  'moderate-bulk-identical-lastmod': 'sitemap__xml_invalid',
  'moderate-out-of-scope': 'sitemap__xml_invalid',
  // Topic 27 — indexable URLs absent from the sitemap
  'report-omission': 'sitemap__indexable_urls_absent',
  'report-omission-orphaned': 'sitemap__indexable_urls_absent',
  // Topic 29 — head tags outside <head>
  'critical-canonical-casualty': 'head__tags_outside_head',
  'critical-hreflang-casualty': 'head__tags_outside_head',
  'high-description-casualty': 'head__tags_outside_head',
  'low-robots-casualty': 'head__tags_outside_head',
  'moderate-og-casualty': 'head__tags_outside_head',
  // Topic 34 — missing or wrong lang
  'high-book-missing-inlanguage': 'head__missing_or_wrong_lang',
  'high-invalid-bcp47': 'head__missing_or_wrong_lang',
  'low-lang': 'head__missing_or_wrong_lang',
  'low-lang-inlanguage-disagree': 'head__missing_or_wrong_lang',
  'moderate-book-not-iso6391': 'head__missing_or_wrong_lang',
  'moderate-invalid-inlanguage': 'head__missing_or_wrong_lang',
  // Topic 36 — structured-data URLs don't resolve
  'high-dead-required-url': 'structured-data__urls_dont_resolve',
  'moderate-dead-recommended': 'structured-data__urls_dont_resolve',
  // Topic 37 — invalid or mismatched JSON-LD type
  'critical-jsonld-parse-failure': 'structured-data__invalid_or_mismatched_type',
  // Topic 38 — structured data contradicts the visible page (FAQ markup not visible)
  'd17-faq-markup-not-visible': 'structured-data__contradicts_visible_page',
  // Topic 43 — orphan pages (editorial choice of source page → human-review)
  'finding-link-graph-orphan': 'internal-links__orphan_pages',
  'finding-orphan-in-sitemap-lower': 'internal-links__orphan_pages',
  'finding-orphan-onclick-only': 'internal-links__orphan_pages',
  // Topic 46 — hreflang return links
  'finding-conflicting-return-target': 'hreflang__missing_return_links',
  'finding-hreflang-with-media': 'hreflang__missing_return_links',
  'finding-method-cluster-divergence': 'hreflang__missing_return_links',
  'finding-missing-return': 'hreflang__missing_return_links',
  'finding-missing-self-reference': 'hreflang__missing_return_links',
  // Topic 47 — invalid hreflang codes
  'finding-invalid-code': 'hreflang__invalid_language_region_codes',
  // Topic 48 — hreflang target non-200
  'finding-target-5xx-route-topic-3': 'hreflang__non_200_or_noindexed',
  // Topic 49 — images missing width/height
  'finding-srcset-ratio-mismatch': 'performance__images_missing_width_height',
  'finding-wrong-ratio': 'performance__images_missing_width_height',
  // Topics 4/5/7 — redirects
  'hard-failure-over-10': 'redirect__chains',
  'finding-loop': 'redirect__loops_and_self_redirects',
  'finding-missing-location': 'redirect__loops_and_self_redirects',
  'finding-self-redirect': 'redirect__loops_and_self_redirects',
  'finding-soft-404-injected': 'redirect__target_not_200',
  'finding-terminal-4xx': 'redirect__target_not_200',
}

function isActionableVerdict(verdict: string): boolean {
  return (
    verdict.startsWith('auto-') ||
    verdict === 'human-review' ||
    verdict.startsWith('human-review-') ||
    verdict.startsWith('observation-') ||
    Object.prototype.hasOwnProperty.call(DOSSIER_ACTIONABLE_VERDICTS, verdict)
  )
}

/** True when an explicit rule (internal, informational or actionable) matches. */
export function isRecognisedVerdict(verdict: string): boolean {
  return isInternalVerdict(verdict) || isInformationalVerdict(verdict) || isActionableVerdict(verdict)
}

export function classifyVerdictBucket(verdict: string): FindingBucket {
  if (isInternalVerdict(verdict)) return 'internal'
  if (isInformationalVerdict(verdict)) return 'informational'
  if (isActionableVerdict(verdict)) return 'actionable'
  // Unrecognised: never inflate the actionable list. Logged by
  // logUnrecognisedVerdicts() once per (run, kind, verdict).
  return 'informational'
}

/**
 * Bucket for one finding, from its verdict AND its finding code. Only
 * BLOCKS_INDEXING findings can be actionable (docs/FINDINGS-CLASSIFICATION.md);
 * QUALITY / ENHANCEMENT are informational; TOOL_LIMITATION (counted in the
 * run's coverage note) and NOT_A_FINDING are internal, never site findings.
 */
export function classifyFindingBucket(input: {
  verdict: string
  kind?: string | null
  topicId?: string | null
}): FindingBucket {
  const byVerdict = classifyVerdictBucket(input.verdict)
  if (byVerdict === 'internal') return 'internal'
  const cls: FindingClass = classifyFinding(input)
  if (cls === 'TOOL_LIMITATION' || cls === 'NOT_A_FINDING') return 'internal'
  if (cls !== 'BLOCKS_INDEXING') return 'informational'
  return byVerdict
}

const loggedUnknown = new Set<string>()

/**
 * Log one warning per run for each (detector kind, verdict) that no bucket
 * rule recognises (it was classified informational). Returns the keys logged
 * by this call. Bounded so a long-lived instance cannot grow without limit.
 */
export function logUnrecognisedVerdicts(
  items: ReadonlyArray<{ kind: string; verdict: string; topicId?: string }>,
  runId?: string | null,
): string[] {
  const logged: string[] = []
  for (const item of items) {
    if (isRecognisedVerdict(item.verdict)) continue
    const key = `${runId ?? 'no-run'}|${item.kind}|${item.verdict}`
    if (loggedUnknown.has(key)) continue
    if (loggedUnknown.size > 5000) loggedUnknown.clear()
    loggedUnknown.add(key)
    logged.push(key)
    console.warn('[findings-buckets] unrecognised verdict → informational', {
      runId: runId ?? null,
      topicId: item.topicId ?? null,
      kind: item.kind,
      verdict: item.verdict,
    })
  }
  return logged
}

export function classifySurfaceClass(
  verdict: string,
  opts?: {
    autoFixable?: boolean
    reportOnly?: boolean
    /** Bucket from classifyFindingBucket — wins over the verdict-only bucket. */
    bucket?: FindingBucket
  },
): FindingSurfaceClass {
  const bucket = opts?.bucket ?? classifyVerdictBucket(verdict)
  if (bucket === 'internal') return 'internal'
  if (bucket === 'informational') return 'informational'
  if (verdict.startsWith('human-review-') || verdict.startsWith('observation-')) {
    return 'human-review'
  }
  // Exact `human-review` (topic 1, no hyphen suffix) is no-action / report-only.
  // `startsWith('human-review-')` above does not match this verdict; PR #274
  // then stopped passing reportOnly for non-informational rows, so it fell
  // through to `finding` and broke Fix Agent e2e crawl_compare.
  if (verdict === 'human-review') {
    return opts?.autoFixable ? 'auto-fixable' : 'report-only'
  }
  if (
    verdict.startsWith('auto-') ||
    (opts?.autoFixable === true && !opts?.reportOnly)
  ) {
    return 'auto-fixable'
  }
  if (opts?.reportOnly) return 'report-only'
  if (
    verdict.startsWith('finding-') ||
    verdict.startsWith('d17-') ||
    verdict.startsWith('low-') ||
    verdict.startsWith('moderate-') ||
    verdict.startsWith('high-') ||
    verdict.startsWith('critical-') ||
    verdict.startsWith('report-')
  ) {
    return opts?.autoFixable ? 'auto-fixable' : 'finding'
  }
  return opts?.autoFixable ? 'auto-fixable' : 'finding'
}

/** List filter: actionable by default; informational only when toggled on. */
export function isListVisible(
  bucket: FindingBucket,
  opts: { includeInformational: boolean },
): boolean {
  if (bucket === 'internal') return false
  if (bucket === 'informational') return opts.includeInformational
  return true
}

/**
 * Fix button only for auto-fixable (not human-review, not report-only).
 * When `paused` is true (circuit breaker), returns false.
 */
export function canOfferFix(
  surfaceClass: FindingSurfaceClass,
  opts?: { paused?: boolean },
): boolean {
  if (opts?.paused) return false
  return surfaceClass === 'auto-fixable'
}

export const FIX_TYPE_PAUSED_OWNER_COPY =
  'Automatic fix paused while we fix a problem with it.'
