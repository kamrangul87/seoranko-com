/**
 * What the Site overview and Audit screens say, worked out from the stored
 * findings and crawl row. View composition only: nothing here changes a
 * finding, a count or a status.
 */

import type { SiteSkipReason } from '@/lib/placeholder-sites'
import { cleanHref } from '@/lib/fix-strategies/topic-42/same-page'
import { jsOnlyEvidence, seenText } from '@/lib/fix-strategies/topic-75/copy'
import { affectedUrlsForFinding } from './affected-urls'
import { crawlCounters, isCompleteWithErrors } from './crawl/crawl-progress-ui'
import { isCurrentlyPresentFindingStatus } from './finding-status'
import { isReportOnlyOrInformational } from './list-groups'
import { evidenceUrl } from './page-status'
import type { FindingsListResponse, UiFinding, WhatChangedDigestUi } from './types'

type Crawl = NonNullable<FindingsListResponse['crawl']>
export type FindingTone = 'blocks' | 'needs' | 'live' | 'info'

export const TONE_LABEL: Record<FindingTone, string> = {
  blocks: 'Blocks indexing',
  needs: 'Needs you',
  live: 'Resolved',
  info: 'Informational',
}

/**
 * One status per finding, the same on every screen. The indexing class
 * decides first: a problem that blocks indexing stays "Blocks indexing" even
 * when SEORANKO can only report it, so the verdict never says "nothing is
 * blocking Google" while one is open.
 */
export function findingTone(f: UiFinding): FindingTone {
  if (!isCurrentlyPresentFindingStatus(f.status)) return 'live'
  if (f.acceptedAt) return 'info'
  if (f.bucket === 'actionable' && f.findingClass === 'BLOCKS_INDEXING') return 'blocks'
  if (isReportOnlyOrInformational(f)) return 'info'
  return 'needs'
}

export type Problem = {
  key: string
  tone: FindingTone
  /** Shown first; the others share its type. */
  lead: UiFinding
  findings: UiFinding[]
  title: string
  pages: string[]
  affected: number
}

export function affectedCount(f: UiFinding): number {
  return Math.max(f.affectedUrlCount || 0, affectedUrlsForFinding(f).length, 1)
}

const TONE_ORDER: FindingTone[] = ['blocks', 'needs', 'info', 'live']

/** Present findings grouped by type, worst first, then by pages affected. */
export function groupProblems(findings: UiFinding[]): Problem[] {
  const groups = new Map<string, Problem>()
  for (const f of findings) {
    if (!isCurrentlyPresentFindingStatus(f.status) || f.bucket === 'internal') continue
    const tone = findingTone(f)
    const title = f.title ?? f.ownerPlainEnglish ?? 'Problem found'
    const key = `${tone}|${f.acceptedAt ? 'accepted' : ''}|${title}`
    const cur = groups.get(key)
    if (cur) cur.findings.push(f)
    else groups.set(key, { key, tone, lead: f, findings: [f], title, pages: [], affected: 0 })
  }
  for (const g of Array.from(groups.values())) {
    g.pages = Array.from(new Set(g.findings.flatMap(affectedUrlsForFinding)))
    g.affected =
      g.findings.length === 1 ? affectedCount(g.lead) : Math.max(g.pages.length, ...g.findings.map(affectedCount))
  }
  return Array.from(groups.values()).sort(
    (a, b) => TONE_ORDER.indexOf(a.tone) - TONE_ORDER.indexOf(b.tone) || b.affected - a.affected,
  )
}

const n = (x: number) => x.toLocaleString('en-US')
const pages = (x: number) => `${n(x)} page${x === 1 ? '' : 's'}`

export type Verdict = {
  status: 'blocks' | 'needs' | 'working' | 'live' | 'info'
  statusLabel?: string
  verdict: string
  detail: string | null
  coverage: { checked: number; blocked: number; found: number } | null
}

/** Pages this crawl read, and pages it knows about. */
export function pageCounts(crawl: Crawl): { checked: number; found: number; missed: number } {
  const k = crawlCounters(crawl)
  return { checked: k.checked, found: k.found, missed: Math.max(0, k.found - k.checked) }
}

export function siteVerdict(crawl: Crawl | null, problems: Problem[]): Verdict {
  if (!crawl?.status) {
    return {
      status: 'info',
      statusLabel: 'Not checked yet',
      verdict: "We haven't checked this site yet.",
      detail: 'Run the first crawl to see whether anything stops Google indexing it.',
      coverage: null,
    }
  }
  const { checked, found, missed } = pageCounts(crawl)
  if (crawl.status === 'queued' || crawl.status === 'running') {
    return {
      status: 'working',
      statusLabel: 'Checking now',
      verdict: 'We are checking your site now.',
      detail: 'This page updates when the crawl finishes. You can leave and come back.',
      coverage: null,
    }
  }
  const blocking = problems.filter((p) => p.tone === 'blocks')
  const needs = problems.filter((p) => p.tone === 'needs')
  const blockedPages = Math.min(checked, new Set(blocking.flatMap((p) => p.pages)).size)
  const coverage = checked > 0 ? { checked, blocked: blockedPages, found } : null
  const gap =
    missed > 0
      ? ` ${pages(missed)} we found ${missed === 1 ? "wasn't" : "weren't"} fully checked, so ${missed === 1 ? "it isn't" : "they aren't"} part of this answer.`
      : ''
  if (blocking.length > 0) {
    const affected = Math.max(blockedPages, ...blocking.map((p) => p.affected))
    return {
      status: 'blocks',
      verdict: `${n(blocking.length)} problem${blocking.length === 1 ? ' stops' : 's stop'} Google indexing your site properly.`,
      detail: `${blocking.length === 1 ? 'It affects' : 'They affect'} ${n(affected)} of the ${pages(checked)} we checked.${gap}`,
      coverage,
    }
  }
  if (checked === 0) {
    return {
      status: 'needs',
      statusLabel: 'Needs another crawl',
      verdict: "The last crawl couldn't read your site.",
      detail: 'No pages were checked, so there is no answer yet. Run the crawl again.',
      coverage: null,
    }
  }
  if (needs.length > 0) {
    return {
      status: 'needs',
      verdict: `Nothing is blocking Google, but ${n(needs.length)} item${needs.length === 1 ? ' needs' : 's need'} your decision.`,
      detail: `Based on the ${pages(checked)} we checked.${gap}`,
      coverage,
    }
  }
  return {
    status: 'live',
    statusLabel: 'Nothing blocking',
    verdict: `Nothing is blocking Google on the ${pages(checked)} we checked.`,
    detail: gap.trim() || null,
    coverage,
  }
}

/** "8 min 25 s", "42 s", "1 h 4 min". */
export function plainDuration(startedAt?: string | null, finishedAt?: string | null): string | null {
  const a = startedAt ? Date.parse(startedAt) : NaN
  const b = finishedAt ? Date.parse(finishedAt) : NaN
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null
  const s = Math.floor((b - a) / 1000)
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 60)} h`
}

/** "Checked 167 of 167 pages · 8 min 25 s · finished 28 Dec, 07:54". */
export function crawlLine(crawl: Crawl): string {
  const { checked, found } = pageCounts(crawl)
  const took = plainDuration(crawl.startedAt, crawl.finishedAt)
  const parts = [`Checked ${n(checked)} of ${pages(found)}`]
  if (took) parts.push(took)
  if (crawl.finishedAt) {
    const word = crawl.status === 'cancelled' ? 'cancelled' : crawl.status === 'failed' ? 'stopped' : 'finished'
    parts.push(`${word} ${shortDateTime(crawl.finishedAt)}`)
  }
  if (isCompleteWithErrors(crawl)) parts.push('some site-wide checks missing')
  return parts.join(' · ')
}

export function shortDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** The stored schedule in words: the scheduler's own date, or why there is none. Null while it is being worked out. */
export function nextCrawlText(
  nextCrawlAt: string | null | undefined,
  skipReason?: SiteSkipReason | null,
  nowMs: number = Date.now(),
): string | null {
  if (skipReason === 'not_in_plan') return 'The free plan has no automatic crawls. Start a new crawl whenever you want one.'
  if (skipReason === 'switched_off') return 'Automatic crawls are off for this site.'
  if (!nextCrawlAt) return null
  const at = new Date(nextCrawlAt)
  // The scheduler runs every 15 minutes, a few sites at a time.
  if (at.getTime() <= nowMs) return 'Next automatic crawl: starting soon.'
  const when = at.toLocaleString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
  return `Next automatic crawl: ${when}.`
}

export type ChangeLine = { key: 'new' | 'back' | 'resolved' | 'unchecked'; count: number; label: string; help: string }

/** Counts from the stored states only; null when there is no earlier crawl to compare. */
export function sinceLastCrawl(w: WhatChangedDigestUi | null | undefined): ChangeLine[] | null {
  if (!w?.previousRunId) return null
  return [
    { key: 'new', count: w.newFindings.length, label: 'New', help: 'Problems seen for the first time.' },
    { key: 'back', count: w.regressedFindings.length, label: 'Came back', help: 'Fixed earlier, now seen again.' },
    { key: 'resolved', count: w.resolvedFindings.length, label: 'Resolved', help: 'Checked again and no longer there.' },
    {
      key: 'unchecked',
      count: w.notRecheckedCount ?? 0,
      label: 'Not re-checked',
      help: "Their pages couldn't be read this time, so they stay open.",
    },
  ]
}

// ── Evidence ────────────────────────────────────────────────────────────────

const CHECKED_BY_AREA: Record<string, string> = {
  'broken-internal-link': 'Where the internal link leads',
  canonical: 'Canonical tag (the URL the page asks Google to index)',
  content: 'Page text before and after JavaScript runs',
  crawl: 'Page before and after JavaScript runs',
  crawlability: 'Links in the page HTML',
  'duplicate-url': 'Other URLs that show the same page',
  gsc: 'What Google Search Console last recorded',
  head: 'Tags in the page head',
  hreflang: 'Language tags (hreflang)',
  indexability: 'Robots settings (the page tag and the HTTP header)',
  'internal-link': 'Where the internal link leads',
  'internal-links': 'Internal links between pages',
  pagination: 'Links between numbered pages',
  performance: 'Image sizes in the HTML',
  privacy: 'Privacy page and consent',
  redirect: 'Redirect and where it ends',
  robots: 'robots.txt',
  sitemap: 'Sitemap',
  'soft-404': 'Whether the page looks like an error page',
  status: 'HTTP status of the page',
  'structured-data': 'Structured data in the page',
}

const INTERNAL_WORDS_RE =
  /\btopics?\b|\bregister\b|rollup|human-review|classify via|[a-z]+_[a-z]+|\bN\d+\b|\bH\d+\b|dossier|detector|GENERATED|\bmode\b|repoint|artefact|\bprior\b|approval required|\bmaster\b|never |do not |not a new one|\dT\d\d:/i

/** Stored detail in customer words, or null when it is written for engineers. */
export function cleanDetail(detail: string | null | undefined): string | null {
  const s = (detail ?? '')
    .replace(/^\d+ pages? inherit \S+ from \S+\.\s*Report once \([^)]*\)\.\s*/i, '')
    .replace(/\s*\((?:[A-Z]{1,2}\d+(?:,\s*)?)+\)/g, '')
    .replace(/\s*\((?:P|topic )\d+\)/gi, '')
    .replace(/\s*\((assumed root [^)]*)\)/gi, '')
    .trim()
  if (!s || INTERNAL_WORDS_RE.test(s)) return null
  return s
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

function statusFrom(f: UiFinding): number | null {
  if (f.liveRecheck?.status != null) return f.liveRecheck.status
  const ev = f.evidenceValues ?? {}
  const diag = ev.indexDiagnosis as { httpStatus?: unknown } | null | undefined
  for (const v of [ev.httpStatus, ev.status, ev.targetStatus, diag?.httpStatus]) {
    if (typeof v === 'number') return v
  }
  // The finding code itself records what the server answered.
  if (/\/404$/.test(f.kind)) return 404
  if (/\/410$/.test(f.kind)) return 410
  if (/^broken-internal-link\/(200-noindex|soft-404)$/.test(f.kind)) return 200
  const m = /^(?:Confirmed|Single-hop|Terminal status) (\d{3})\b/.exec(f.detail ?? '')
  if (m) return Number(m[1])
  return typeof ev.pageStatus === 'number' ? ev.pageStatus : null
}

function fullUrl(href: string, base: string | null): string {
  try {
    return new URL(cleanHref(href), base ?? undefined).href
  } catch {
    return href
  }
}

function seen(f: UiFinding): string {
  const js = jsOnlyEvidence(f.kind, f.evidenceValues)
  if (js) return seenText(js.examples[0]!)
  if (f.liveRecheck?.observed) return f.liveRecheck.observed
  const ev = f.evidenceValues ?? {}
  const href = str(ev.href)
  switch (f.kind) {
    case 'broken-internal-link/404':
    case 'broken-internal-link/410':
      return `A link to ${href ?? 'this URL'}, which returns ${f.kind.slice(-3)}`
    case 'broken-internal-link/200-noindex':
      return `A link to ${href ?? 'this URL'}, which is marked noindex`
    case 'broken-internal-link/soft-404':
      return `A link to ${href ?? 'this URL'}, which loads but looks like an error page`
    case 'internal-link/points-at-redirect':
    case 'internal-links/through-redirects':
      if (href) {
        const to = str(ev.toUrl) ?? str(ev.rewriteHref)
        return `A link to ${fullUrl(href, f.pageUrl)}${to ? `, which redirects to ${fullUrl(to, f.pageUrl)}` : ''}`
      }
      break
    case 'structured-data/deprecated-types':
      if (str(ev.typeName)) {
        const more = affectedCount(f) - 1
        return `${ev.typeName} markup on ${f.pageUrl ?? 'this page'}${more > 0 ? ` and ${pages(more).replace('page', 'more page')}` : ''}${str(ev.withdrawn) ? `. Google stopped showing it on ${ev.withdrawn}` : ''}`
      }
      break
    case 'indexability/noindex-should-index':
      return 'noindex'
  }
  if (str(ev.canonicalUrl)) {
    return `Canonical: ${ev.canonicalUrl}${str(ev.selfCanonical) ? `. This page: ${ev.selfCanonical}` : ''}`
  }
  if (str(ev.coverageState)) return `Google's status: ${ev.coverageState}`
  if (Array.isArray(ev.crawlDelayLines)) return ev.crawlDelayLines.join(', ')
  if (ev.left != null && ev.right != null) {
    return `${ev.leftLabel ?? 'Found'}: ${ev.left}. ${ev.rightLabel ?? 'Expected'}: ${ev.right}`
  }
  return cleanDetail(f.detail) ?? f.title ?? 'The problem described above'
}

export type FindingEvidence = {
  url: string | null
  httpStatus: number | null
  /** Google knows the URL but this crawl never asked for it, so there is no status. */
  notRequested?: boolean
  checked: string
  seen: string
  when: string | null
}

export function findingEvidence(f: UiFinding, crawledAt?: string | null): FindingEvidence {
  return {
    url: jsOnlyEvidence(f.kind, f.evidenceValues) ? evidenceUrl(f) : (f.liveRecheck?.url ?? evidenceUrl(f)),
    httpStatus: statusFrom(f),
    ...(f.verdict === 'in-gsc-not-in-crawl' ? { notRequested: true } : {}),
    checked: CHECKED_BY_AREA[f.kind.split('/')[0] ?? ''] ?? 'This page',
    seen: seen(f),
    when: f.liveRecheck?.checkedAt ?? f.lastSeenAt ?? crawledAt ?? null,
  }
}

// ── Pages the crawl didn't fully check ──────────────────────────────────────

const GAP_LABEL: Record<string, string> = {
  fetch_failure: "Couldn't be loaded",
  detector_failed: 'Loaded, but the checks ran out of time',
  client_only: 'No readable HTML (the page needs JavaScript)',
  crawler_backoff: 'Your server asked us to slow down',
  stream_incomplete: 'The page stopped loading part-way',
  render_failed: "Couldn't be opened in a browser",
  discovery_cap: 'More pages exist than this crawl can list',
  time_limit: 'The crawl ran out of time',
}

export function gapLabel(code: string): string {
  return GAP_LABEL[code] ?? 'Not checked'
}

const LEFT_ALONE: Record<string, string> = {
  ok: 'Checks that passed.',
  external: 'Links to other websites.',
  'healthy-200': 'Internal links that work.',
  'scheme-filter': "Links that aren't web pages, such as email and phone links.",
  'deliberate-utility-noindex': 'Links to pages kept out of Google on purpose, such as the cart or account pages.',
  'non-actionable': 'Links whose answer needed no change.',
  'status-301': 'Links that go through a permanent redirect.',
  has_outbound_internal: 'Pages that already link to other pages on the site.',
  not_content_page: "Pages where related links don't apply, such as contact or legal pages.",
}

const NO_REASON = 'SEORANKO checked this and left it alone.'

export function leftAloneText(row: { verdict: string; whyNotFixed: string }): string {
  return LEFT_ALONE[row.verdict] ?? cleanDetail(row.whyNotFixed) ?? NO_REASON
}

/** "28 Dec 2026, 07:54" in the reader's own locale. */
export function fullDateTime(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return 'Not recorded'
  return d.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}
