/** Every number the site monitor depends on. */

/** A break is checked again after this long before anyone is told. */
export const CONFIRM_AFTER_MS = 10 * 60_000
/** A confirmation that could not reach the site is tried this many times. */
export const CONFIRM_MAX_ATTEMPTS = 3
/** Alert when a sitemap lists this much less than its baseline. */
export const SITEMAP_DROP_FRACTION = 0.3
/** Different UTC days in a row without an answer before the one notice. */
export const UNREACHABLE_DAYS = 3
/** One reminder while an incident stays open. */
export const REMINDER_AFTER_MS = 3 * 86_400_000
export const TLS_WARN_DAYS = 14
export const TLS_URGENT_DAYS = 3

/** Homepage + 9 pages + robots.txt + certificate leaves room for 3 sitemaps. */
export const MAX_REQUESTS_PER_CHECK = 15
export const FETCH_TIMEOUT_MS = 10_000
/** Pause between two requests to the same site. */
export const REQUEST_GAP_MS = 300

export const MAX_SITES_PER_BATCH = 12
/** No new site is started after this. */
export const BATCH_BUDGET_MS = 150_000
/** Longer than the route's maxDuration (300 s), so two batches never overlap. */
export const LEASE_SECONDS = 360
/** pg_cron runs every 15 minutes, so a day has 96 starting times. */
export const SCHEDULE_SLOT_MINUTES = 15
export const MANUAL_CHECK_GAP_MS = 10 * 60_000

/**
 * Resend free plan: 100 emails a day (UTC day) and 3,000 a month, counted for
 * the whole account. Checked 2026-12-28:
 * https://resend.com/docs/knowledge-base/account-quotas-and-limits
 */
export const EMAIL_DAILY_LIMIT = 100
export const EMAIL_MONTHLY_LIMIT = 3000
/** Above this share, non-critical alerts wait for the daily digest. */
export const EMAIL_PRESSURE_FRACTION = 0.8
export const DIGEST_HOUR_UTC = 8
/** An alert still unsent after this is recorded as unsent, not sent late. */
export const ALERT_MAX_AGE_MS = 48 * 3_600_000

export const ALERT_FROM = 'SEORANKO <alerts@seoranko.com>'

/** The search crawler a robots.txt verdict is about (as in the audit). */
export const SEARCH_CRAWLER = 'Googlebot'

/**
 * AI crawlers checked in robots.txt: the documented user-agent token and the
 * vendor page that states it (all read 2026-12-28).
 */
export const AI_CRAWLERS = [
  { token: 'GPTBot', source: 'https://developers.openai.com/api/docs/bots' },
  {
    token: 'ClaudeBot',
    source:
      'https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler',
  },
  { token: 'PerplexityBot', source: 'https://docs.perplexity.ai/docs/resources/perplexity-crawlers' },
  { token: 'Google-Extended', source: 'https://developers.google.com/crawling/docs/google-extended' },
  { token: 'CCBot', source: 'https://commoncrawl.org/ccbot' },
] as const
