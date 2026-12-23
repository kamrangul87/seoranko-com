/**
 * Findings crawl identity + robots politeness.
 *
 * Product decision (launch 1.3): UA must be SEORANKOBot/1.0 with a public
 * contact URL at /bot explaining the crawler and how to block it.
 */

/** Identifies SEORANKO crawls; contact URL for operators. */
export const SEORANKO_CRAWLER_USER_AGENT =
  'SEORANKOBot/1.0 (+https://seoranko.com/bot)'

export const SEORANKO_CRAWLER_HEADERS: HeadersInit = {
  'User-Agent': SEORANKO_CRAWLER_USER_AGENT,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
}

export type RobotsRules = {
  /** Path patterns disallowed for our user-agent (`*` and `$` per RFC 9309). */
  disallows: string[]
  allows: string[]
  /** Crawl-delay for the chosen group (seconds), when the site sets one. */
  crawlDelaySeconds?: number | null
}

/**
 * Parse robots.txt for SEORANKOBot / * groups.
 * Only Disallow/Allow directives are considered (Sitemap handled elsewhere).
 */
export function parseRobotsForCrawler(robotsText: string): RobotsRules {
  const lines = robotsText.split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trim())
  type Group = {
    agents: string[]
    disallows: string[]
    allows: string[]
    crawlDelaySeconds: number | null
  }
  const groups: Group[] = []
  let current: Group | null = null

  for (const line of lines) {
    if (!line) continue
    const m = line.match(/^(user-agent|disallow|allow|crawl-delay)\s*:\s*(.*)$/i)
    if (!m) continue
    const key = m[1]!.toLowerCase()
    const val = m[2]!.trim()
    if (key === 'user-agent') {
      if (
        !current ||
        current.disallows.length > 0 ||
        current.allows.length > 0 ||
        current.crawlDelaySeconds != null
      ) {
        current = {
          agents: [val.toLowerCase()],
          disallows: [],
          allows: [],
          crawlDelaySeconds: null,
        }
        groups.push(current)
      } else {
        current.agents.push(val.toLowerCase())
      }
    } else if (current) {
      if (key === 'disallow') current.disallows.push(val)
      else if (key === 'allow') current.allows.push(val)
      else {
        const n = Number.parseFloat(val)
        if (Number.isFinite(n) && n > 0) current.crawlDelaySeconds = n
      }
    }
  }

  const ua = SEORANKO_CRAWLER_USER_AGENT.toLowerCase()
  const specific = groups.find((g) =>
    g.agents.some(
      (a) =>
        a !== '*' &&
        (ua.includes(a) || a.includes('seorankobot') || a.includes('seoranko')),
    ),
  )
  const star = groups.find((g) => g.agents.includes('*'))
  const chosen = specific ?? star
  if (!chosen) return { disallows: [], allows: [], crawlDelaySeconds: null }
  return {
    disallows: chosen.disallows.filter((d) => d.length > 0),
    allows: chosen.allows.filter((a) => a.length > 0),
    crawlDelaySeconds: chosen.crawlDelaySeconds,
  }
}

/**
 * RFC 9309 / Google robots matching: `*` matches any sequence, a trailing
 * `$` anchors the end, everything else is a literal prefix. Matched against
 * path + query (WooCommerce robots files rely on `/*?*add-to-cart=`).
 */
export function robotsPatternMatches(pattern: string, pathAndQuery: string): boolean {
  if (pattern === '') return false
  const anchored = pattern.endsWith('$')
  const body = anchored ? pattern.slice(0, -1) : pattern
  const re = new RegExp(
    '^' +
      body
        .split('*')
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*') +
      (anchored ? '$' : ''),
  )
  return re.test(pathAndQuery)
}

/** Length used for longest-match precedence (wildcards count as one char). */
function patternSpecificity(pattern: string): number {
  return pattern.length
}

/** True when robots.txt forbids fetching this URL path for our crawler. */
export function isDisallowedByRobots(url: string, rules: RobotsRules): boolean {
  let target: string
  try {
    const u = new URL(url)
    target = (u.pathname || '/') + u.search
  } catch {
    return true
  }

  const matches = (pattern: string) => robotsPatternMatches(pattern, target)
  const bySpecificity = (a: string, b: string) =>
    patternSpecificity(b) - patternSpecificity(a)

  const allowHit = rules.allows.filter(matches).sort(bySpecificity)[0]
  const disallowHit = rules.disallows.filter(matches).sort(bySpecificity)[0]

  if (!disallowHit) return false
  // Equal length → Allow wins (least restrictive, RFC 9309 §2.2.2).
  if (allowHit && patternSpecificity(allowHit) >= patternSpecificity(disallowHit)) {
    return false
  }
  return true
}
