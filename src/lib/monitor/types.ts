export type Severity = 'critical' | 'warning' | 'info'

export type IncidentKind =
  | 'site-down'
  | 'page-error'
  | 'redirect'
  | 'noindex'
  | 'canonical'
  | 'robots-blocks'
  | 'robots-error'
  | 'sitemap-error'
  | 'sitemap-shrunk'
  | 'tls-14'
  | 'tls-3'
  | 'tls-expired'
  | 'ai-blocked'
  | 'not-readable'
  | 'unreachable'

export type PageValue = {
  url: string
  /** null = we couldn't check (network error, rate limit, bot challenge). */
  status: number | null
  error?: string
  /** A redirect loop or chain that never reaches a page. */
  brokenRedirect?: string
  finalUrl?: string
  /** The robots rules as the page states them. */
  robots?: string
  noindex?: boolean
  canonical?: string | null
  /** Words and internal links in the HTML, before any JavaScript. */
  words?: number
  links?: number
}

export type RobotsValue = {
  url: string
  status: number | null
  state: 'ok' | 'missing' | 'error' | 'unknown'
  hash: string
  /** Watched pages the search crawler may not fetch. */
  blocked: Array<{ url: string; rule: string }>
  /** AI crawlers kept out of pages the search crawler may fetch. */
  ai: Array<{ bot: string; rule: string }>
}

export type SitemapValue = {
  url: string
  status: number | null
  /** URLs listed, or child sitemaps for an index. */
  count?: number
  index?: boolean
  invalid?: boolean
  /** Named by robots.txt or found by the crawl, not listed inside an index. */
  root?: boolean
  /** Redirects to another sitemap already checked. */
  alias?: boolean
  error?: string
}

export type TlsValue = { host: string; validTo?: string; error?: string }

export type SiteValues = {
  robots?: RobotsValue
  sitemaps?: SitemapValue[]
  pages?: PageValue[]
  tls?: TlsValue
}

export type Baseline = {
  robots?: Pick<RobotsValue, 'state' | 'hash'> & { blocked: string[]; ai: string[] }
  sitemaps: Record<string, { count: number; root?: boolean; alias?: boolean }>
  pages: Record<string, PageValue>
}

export type Evidence = { url: string; before: string; after: string }

export type Verdict = Evidence & { kind: IncidentKind; severity: Severity; state: 'break' | 'ok' }

/** A break waiting for its second check. */
export type PendingBreak = Evidence & { kind: IncidentKind; severity: Severity; firstSeenAt: string }

export type MonitorSite = {
  site_id: string
  user_id: string
  domain: string
  next_check_at: string
  confirm_at: string | null
  confirm_attempts: number
  pending: PendingBreak[]
  baseline: Baseline | null
  baseline_at: string | null
  last_outcome?: string | null
  unreachable_days: number
  last_unreachable_day: string | null
}

export type Incident = {
  id: string
  site_id: string
  user_id: string
  kind: IncidentKind
  severity: Severity
  subject: string
  evidence: Evidence[]
  first_seen_at: string
  confirmed_at: string
  last_seen_at: string
  closed_at: string | null
  resolution: 'recovered' | 'accepted' | 'superseded' | null
  recovery: Evidence[] | null
}
