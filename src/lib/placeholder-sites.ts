/**
 * Placeholder sites and addresses: names that can never belong to a real
 * customer. Never crawled, monitored or emailed.
 *
 * Reserved top-level names (RFC 2606, RFC 6761) and example.com/.net/.org
 * (RFC 2606 section 3). Matched as whole labels: "test.co" is a real domain.
 */
const RESERVED_TLDS = new Set(['example', 'test', 'invalid', 'localhost'])
const RESERVED_DOMAINS = /(^|\.)example\.(com|net|org)$/

export function isPlaceholderDomain(domain: string | null | undefined): boolean {
  const host = (domain ?? '').trim().toLowerCase().replace(/\.+$/, '')
  if (!host) return false
  return RESERVED_TLDS.has(host.slice(host.lastIndexOf('.') + 1)) || RESERVED_DOMAINS.test(host)
}

export function isPlaceholderEmail(email: string | null | undefined): boolean {
  const at = (email ?? '').lastIndexOf('@')
  return at >= 0 && isPlaceholderDomain(email!.slice(at + 1))
}

/**
 * Why a site has no scheduled crawl. `not_in_plan` is worked out again when the
 * plan changes; `switched_off` is a decision about the site and outlives plans.
 */
export type SiteSkipReason = 'placeholder_domain' | 'does_not_resolve' | 'not_in_plan' | 'switched_off'
