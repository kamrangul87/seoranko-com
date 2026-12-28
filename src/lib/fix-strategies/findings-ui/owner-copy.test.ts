import { describe, expect, it } from 'vitest'
import {
  OWNER_PLAIN_ENGLISH,
  WHY_NOT_FIXED,
  ownerPlainEnglish,
  ownerFacingVerdictTitle,
  humanizeVerdictCode,
  whyNotFixed,
  whyNotFixedOrFallback,
  sourceTierForTopic,
  primarySourceIdForTopic,
  whyFindingNotAutoFixed,
} from './owner-copy'
import { classifyVerdictBucket } from './buckets'
import { aggregateLeftAlone, persistedToUiFinding } from './map-persisted'
import { buildDemoFindings } from './demo-run'
import type { PersistedFindingRow } from './crawl/constants'
import { BANNED_CLAIM_WORDS_RE } from '@/lib/copy-rules'
import { HOMEPAGE_COPY } from '@/lib/homepage-copy'
import { DASHBOARD_OVERVIEW_COPY } from '@/lib/dashboard-overview-copy'
import { NAV_ITEMS } from '@/lib/dashboard-nav-items'

describe('owner-copy plain English', () => {
  it('shows human-readable titles instead of raw kebab ids', () => {
    expect(ownerFacingVerdictTitle('human-review-section-missing-rights')).toMatch(
      /missing your rights/i,
    )
    expect(humanizeVerdictCode('human-review-section-missing-rights')).toBe(
      'Human review section missing rights',
    )
    expect(ownerFacingVerdictTitle('totally-unknown-verdict-xyz')).toBe(
      'Totally unknown verdict xyz',
    )
  })

  it('covers user tone examples without ranking claims', () => {
    expect(ownerPlainEnglish('auto-set-dimensions')).toBe(
      'Your page may visibly jump around while images load.',
    )
    expect(ownerPlainEnglish('finding-absent-duplicates-proven')).toMatch(
      /two different things/,
    )
    expect(ownerPlainEnglish('auto-remove-confirmed-4xx')).toMatch(
      /no longer exists/,
    )
    expect(ownerPlainEnglish('d17-faq-markup-not-visible')).toMatch(
      /cannot see/,
    )
    for (const s of Object.values(OWNER_PLAIN_ENGLISH)) {
      expect(s).not.toMatch(BANNED_CLAIM_WORDS_RE)
    }
    for (const s of Object.values(WHY_NOT_FIXED)) {
      expect(s).not.toMatch(BANNED_CLAIM_WORDS_RE)
    }
  })

  it('maps every suppress/route/skip/ok in WHY_NOT_FIXED', () => {
    for (const v of Object.keys(WHY_NOT_FIXED)) {
      expect(classifyVerdictBucket(v)).toBe('internal')
      expect(whyNotFixed(v)).toBeTruthy()
    }
    expect(whyNotFixedOrFallback('suppress-brand-new-unknown')).toMatch(
      /left it alone/,
    )
    expect(whyNotFixedOrFallback('route-topic-99-example')).toMatch(/Routed/)
  })

  it('assigns source tiers and primary ids for shipped topics', () => {
    expect(sourceTierForTopic('49')).toBe('STANDARD')
    expect(primarySourceIdForTopic('49')).toBe(92)
    expect(sourceTierForTopic('38')).toBe('VENDOR-DOCUMENTED')
    expect(sourceTierForTopic('999')).toBe('SEORANKO PRODUCT DECISION')
  })

  it('explains why non-auto findings were not fixed', () => {
    expect(
      whyFindingNotAutoFixed({
        autoFixable: true,
        reportOnly: false,
        surfaceClass: 'auto-fixable',
      }),
    ).toBeNull()
    expect(
      whyFindingNotAutoFixed({
        autoFixable: false,
        reportOnly: true,
        surfaceClass: 'human-review',
      }),
    ).toMatch(/judgment/)
    expect(
      whyFindingNotAutoFixed({
        autoFixable: false,
        reportOnly: false,
        surfaceClass: 'human-review',
        verdict: 'human-review-jurisdiction-not-set',
      }),
    ).toMatch(/jurisdiction/)
  })
})

describe('map-persisted owner fields', () => {
  it('attaches plain English, tier, and why-not-fixed on evidence', () => {
    const row: PersistedFindingRow = {
      id: 'f1',
      siteId: 's1',
      detectOrigin: null,
      userId: 'u1',
      topicId: '49',
      kind: 'performance/img-missing-dimensions',
      verdict: 'auto-set-dimensions',
      severity: 'high',
      detail: 'missing width/height',
      pageUrl: 'https://example.com/',
      declarationSite: null,
      rollupKey: 'k',
      affectedUrlCount: 1,
      bucket: 'actionable',
      autoFixable: true,
      reportOnly: false,
      surfaceClass: 'auto-fixable',
      proposedDiff: null,
      evidenceValues: null,
      sourceRows: [],
    sourcePath: null,
    sourceBlobSha: null,
    sourceResolvedAt: null,
    sourceUnresolvedReason: null,
      firstSeenRunId: 'r1',
      lastSeenRunId: 'r1',
      firstSeenAt: '2026-01-01T00:00:00Z',
      lastSeenAt: '2026-01-01T00:00:00Z',
      status: 'open',
      resolvedAt: null,
      fixedAt: null,
      verificationAt: null,
      postFixStatus: null,
      regressionObservedAt: null,
    acceptedAt: null,
    acceptedBy: null,
    acceptedFingerprint: null,
    }
    const ui = persistedToUiFinding(row, [
      {
        id: 'e1',
        findingId: 'f1',
        runId: 'r1',
        topicId: '49',
        verdict: 'skip-svg-viewbox',
        detail: 'svg exempt',
        pageUrl: null,
      },
    ])
    expect(ui.ownerPlainEnglish).toMatch(/jump/)
    expect(ui.sourceTier).toBe('STANDARD')
    // Primary source = the Google source mapped to this finding code.
    expect(ui.sources[0]?.url).toMatch(/^https:\/\/developers\.google\.com\/search\//)
    expect(ui.primarySourceId).toBe(ui.sources[0]!.sourceId)
    expect(ui.whyNotAutoFixed).toBeNull()
    expect(ui.internalEvidence[0]!.whyNotFixed).toMatch(/viewBox/)
    expect(aggregateLeftAlone([ui])[0]!.verdict).toBe('skip-svg-viewbox')
  })

  it('demo findings carry owner fields and never list internals', () => {
    const all = buildDemoFindings()
    expect(all.every((f) => f.ownerPlainEnglish)).toBe(true)
    expect(all.every((f) => f.sourceTier)).toBe(true)
    expect(all.every((f) => f.bucket !== 'internal')).toBe(true)
    const withEvidence = all.find((f) => f.internalEvidence.length > 0)!
    expect(withEvidence.internalEvidence.every((e) => e.whyNotFixed)).toBe(
      true,
    )
  })
})

/** Every string leaf in an arbitrarily nested object/array of copy. */
function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value)
  } else if (Array.isArray(value)) {
    for (const v of value) collectStrings(v, out)
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectStrings(v, out)
  }
  return out
}

describe('homepage claim discipline (docs/POSITIONING.md)', () => {
  it('no homepage copy claims rankings, traffic, position, visibility, or penalty avoidance', () => {
    const strings = collectStrings(HOMEPAGE_COPY)
    expect(strings.length).toBeGreaterThan(10) // guards against the object silently going empty
    for (const s of strings) {
      expect(s).not.toMatch(BANNED_CLAIM_WORDS_RE)
    }
  })

  it('the "in your code" scope is stated honestly — GitHub fixes, other platforms audit-only', () => {
    const strings = collectStrings(HOMEPAGE_COPY).join(' ')
    expect(strings).toMatch(/GitHub/)
    expect(strings).toMatch(/WordPress.*Shopify.*Wix|audit only/i)
  })

  it('"proves the fix is live" differentiator is present and distinct from a build/merge claim', () => {
    const strings = collectStrings(HOMEPAGE_COPY).join(' ')
    expect(strings).toMatch(/re-fetch|actually (shipped|live)|confirms? the (fix|change)/i)
  })
})

describe('dashboard-focus claim discipline', () => {
  it('NAV_ITEMS labels and descriptions avoid banned claim words and legacy content labels', () => {
    const strings = NAV_ITEMS.flatMap((i) => [i.label, i.description])
    // every nav item has a label and a description
    expect(strings.length).toBe(NAV_ITEMS.length * 2)
    expect(strings.every((x) => typeof x === 'string' && x.length > 0)).toBe(true)
    for (const s of strings) {
      expect(s).not.toMatch(BANNED_CLAIM_WORDS_RE)
    }
    const joined = strings.join(' ')
    expect(joined).not.toMatch(/\b(Write|Keywords|Rankings|Briefs|AI Visibility|Sitemap|Home|Articles)\b/)
    expect(joined).toMatch(/Sites/)
    expect(joined).toMatch(/Audit/)
    expect(joined).toMatch(/Fixes/)
    expect(joined).toMatch(/Billing/)
    expect(joined).toMatch(/Settings/)
    expect(joined).not.toMatch(/Diagnostics|Experiments|Google status/)
    expect(joined).not.toMatch(/\bFindings\b/)
  })

  it('Overview checklist copy avoids ranking / RANKO / legacy content language', () => {
    const strings = collectStrings(DASHBOARD_OVERVIEW_COPY)
    expect(strings.length).toBeGreaterThan(8)
    for (const s of strings) {
      expect(s).not.toMatch(BANNED_CLAIM_WORDS_RE)
      expect(s).not.toMatch(/RANKO|Page 1|What do you want to rank/i)
    }
    const joined = strings.join(' ')
    expect(joined).toMatch(/Add your site/)
    expect(joined).toMatch(/Connect GitHub/)
    expect(joined).toMatch(/first crawl/)
    expect(joined).toMatch(/Review findings/)
  })
})
