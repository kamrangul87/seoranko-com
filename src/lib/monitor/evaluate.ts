/**
 * Compares a site's values with its healthy baseline. A subject we could not
 * read gets no verdict at all: neither broken nor recovered.
 */
import { canonicalUrlsEquivalent } from '@/lib/index-diagnosis/canonical-equivalence'
import { isSelfCanonical } from '@/lib/fix-strategies/shared/response-signals'
import { MIN_EXTRA_RENDERED_WORDS, MIN_RENDERED_INTERNAL_LINKS, RAW_WORDS_MIN_SHARE } from '@/lib/crawl-render/page-facts'
import { AI_CRAWLERS, SITEMAP_DROP_FRACTION, TLS_URGENT_DAYS, TLS_WARN_DAYS } from './constants'
import type { Baseline, IncidentKind, PageValue, Severity, SiteValues, Verdict } from './types'

const finalOf = (p: PageValue) => p.finalUrl ?? p.url
const isDown = (p: PageValue) => p.brokenRedirect != null || (p.status ?? 0) >= 400
const isKnown = (p: PageValue) => p.status != null || p.brokenRedirect != null

function samePage(a: string, b: string): boolean {
  return isSelfCanonical(a, b) || canonicalUrlsEquivalent(a, b)
}

function sameHostname(a: string, b: string): boolean {
  try {
    return new URL(a).hostname.toLowerCase() === new URL(b).hostname.toLowerCase()
  } catch {
    return false
  }
}

/** Same rule as the audit's "canonical points elsewhere", plus another host. */
export function canonicalPointsAway(p: PageValue): boolean {
  if (!p.canonical) return false
  return !sameHostname(p.canonical, finalOf(p)) || !samePage(finalOf(p), p.canonical)
}

/** The page's HTML lost its text or links, as when a deploy moves rendering to the browser. */
function lostItsContent(was: PageValue, p: PageValue): boolean {
  const [before, after] = [was.words ?? 0, p.words ?? 0]
  const text = before - after >= MIN_EXTRA_RENDERED_WORDS && after < before * RAW_WORDS_MIN_SHARE
  return text || ((was.links ?? 0) >= MIN_RENDERED_INTERNAL_LINKS && p.links === 0)
}

const htmlHas = (p: PageValue) =>
  `${(p.words ?? 0).toLocaleString('en')} words and ${(p.links ?? 0).toLocaleString('en')} internal links in the HTML`

export function evaluate(input: {
  values: SiteValues
  baseline: Baseline | null
  homepage: string
  now: number
}): Verdict[] {
  const { values, baseline, homepage, now } = input
  const out: Verdict[] = []
  const add = (
    kind: IncidentKind,
    severity: Severity,
    url: string,
    broken: boolean,
    before: string,
    after: string,
  ) => out.push({ kind, severity, url, state: broken ? 'break' : 'ok', before, after })

  const home = values.pages?.find((p) => p.url === homepage)
  const homeServerError = (home?.status ?? 0) >= 500

  for (const p of values.pages ?? []) {
    if (!isKnown(p)) continue
    const was = baseline?.pages[p.url]
    const isHome = p.url === homepage
    const down = isDown(p)
    const wasUp = was != null && !isDown(was)
    const answer = p.brokenRedirect ?? `HTTP ${p.status}`
    const answered = was ? (was.brokenRedirect ?? `HTTP ${was.status}`) : ''
    // The whole site failing is one problem, not one per page.
    const withSite = isHome || (homeServerError && (p.status ?? 0) >= 500)
    add('site-down', 'critical', p.url, down && wasUp && withSite, answered, answer)
    if (!isHome) add('page-error', 'warning', p.url, down && wasUp && !withSite, answered, answer)
    if (down) continue

    const moved = was != null && wasUp && !samePage(finalOf(was), finalOf(p))
    add('redirect', 'warning', p.url, moved, was ? finalOf(was) : '', finalOf(p))
    if (moved) continue // The page we would judge next is a different one.

    add(
      'noindex',
      isHome ? 'critical' : 'warning',
      p.url,
      p.noindex === true && wasUp && was.noindex !== true,
      was?.robots ?? 'No noindex rule',
      p.robots ?? 'No noindex rule',
    )
    add(
      'canonical',
      'warning',
      p.url,
      canonicalPointsAway(p) && wasUp && !canonicalPointsAway(was),
      was?.canonical ?? 'No canonical',
      p.canonical ?? 'No canonical',
    )
    // Baselines saved before this check have no word count: no verdict yet.
    if (p.words != null && was?.words != null) {
      add('not-readable', 'info', p.url, wasUp && lostItsContent(was, p), htmlHas(was), htmlHas(p))
    }
  }

  const robots = values.robots
  const robotsWas = baseline?.robots
  if (robots && robots.state !== 'unknown') {
    const failed = robots.state === 'error'
    // Part of the site being down, when it is.
    if (!(failed && homeServerError)) {
      add(
        'robots-error',
        'critical',
        robots.url,
        failed && robotsWas != null && robotsWas.state !== 'error',
        robotsWas?.state === 'missing' ? 'No robots.txt' : 'robots.txt loaded',
        `HTTP ${robots.status}`,
      )
    }
    if (!failed) {
      // Only a changed file can newly block something.
      const changed = robotsWas != null && robotsWas.hash !== robots.hash
      const homeBlocked = robots.blocked.some((b) => b.url === homepage)
      for (const url of new Set([...Object.keys(baseline?.pages ?? {}), ...(values.pages ?? []).map((p) => p.url)])) {
        const rule = robots.blocked.find((b) => b.url === url)?.rule
        const wasOpen = baseline?.pages[url] != null && !robotsWas?.blocked.includes(url)
        // A homepage block is critical, and so is every page blocked with it.
        add('robots-blocks', homeBlocked ? 'critical' : 'warning', url, rule != null && changed && wasOpen, 'Allowed', rule ?? 'Allowed')
      }
      // With the homepage blocked for search, the AI crawlers are the same problem.
      if (!homeBlocked) {
        for (const { token } of AI_CRAWLERS) {
          const rule = robots.ai.find((a) => a.bot === token)?.rule
          const wasOpen = robotsWas != null && !robotsWas.ai.includes(token)
          add('ai-blocked', 'info', token, rule != null && changed && wasOpen, 'Allowed', rule ?? 'Allowed')
        }
      }
    }
  }

  for (const s of values.sitemaps ?? []) {
    if (s.status == null || s.alias) continue
    if (homeServerError && s.status >= 500) continue
    const was = baseline?.sitemaps[s.url]
    const bad = s.status >= 400 || s.invalid === true
    const before = was ? `${was.count.toLocaleString('en')} listed` : ''
    add('sitemap-error', 'warning', s.url, bad && was != null, before, s.invalid ? 'Not a valid sitemap' : `HTTP ${s.status}`)
    if (bad) continue
    const count = s.count ?? 0
    add(
      'sitemap-shrunk',
      'warning',
      s.url,
      was != null && count < was.count * (1 - SITEMAP_DROP_FRACTION),
      before,
      `${count.toLocaleString('en')} listed`,
    )
  }

  if (values.tls?.validTo) {
    const { host, validTo } = values.tls
    const days = (Date.parse(validTo) - now) / 86_400_000
    const stage = days <= 0 ? 'tls-expired' : days <= TLS_URGENT_DAYS ? 'tls-3' : days <= TLS_WARN_DAYS ? 'tls-14' : null
    const after = `Certificate valid until ${validTo.slice(0, 10)}`
    for (const kind of ['tls-14', 'tls-3', 'tls-expired'] as const) {
      add(kind, kind === 'tls-expired' ? 'critical' : 'warning', host, stage === kind, `Must be valid for more than ${TLS_WARN_DAYS} days`, after)
    }
  }
  return out
}

/** The baseline after a check: healthy values replace it, broken ones never do. */
export function nextBaseline(baseline: Baseline | null, values: SiteValues, verdicts: Verdict[]): Baseline {
  const next: Baseline = {
    robots: baseline?.robots,
    sitemaps: { ...baseline?.sitemaps },
    pages: { ...baseline?.pages },
  }
  const broken = (kinds: IncidentKind[], url?: string) =>
    verdicts.some((v) => v.state === 'break' && kinds.includes(v.kind) && (url == null || v.url === url))

  for (const p of values.pages ?? []) {
    if (!isKnown(p)) continue
    if (!broken(['site-down', 'page-error', 'redirect', 'noindex', 'canonical', 'not-readable'], p.url)) next.pages[p.url] = p
  }
  const r = values.robots
  if (r && r.state !== 'unknown' && !broken(['robots-error', 'robots-blocks', 'ai-blocked']) && !(r.state === 'error' && next.robots)) {
    next.robots = { state: r.state, hash: r.hash, blocked: r.blocked.map((b) => b.url), ai: r.ai.map((a) => a.bot) }
  }
  for (const s of values.sitemaps ?? []) {
    if (s.status == null) continue
    if (s.alias) next.sitemaps[s.url] = { count: 0, root: true, alias: true }
    else if (s.status < 400 && !s.invalid) {
      // Growth raises the bar; a slow shrink still adds up to an alert.
      const was = baseline?.sitemaps[s.url]
      next.sitemaps[s.url] = {
        count: Math.max(s.count ?? 0, was?.count ?? 0),
        ...(s.root || was?.root ? { root: true } : {}),
      }
    }
  }
  return next
}
