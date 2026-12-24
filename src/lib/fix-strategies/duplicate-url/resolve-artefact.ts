/**
 * Resolve which artefact controls URL-form routing (topic 8).
 *
 * Prefer an inventory of real repo files when available. Otherwise infer from
 * served HTML: Next.js → next.config.js; WordPress → its permalink settings;
 * Shopify → its URL handling; anything else → the web server / hosting
 * config. HTML never proves the host, so a static or Vite page is NOT assumed
 * to be on Vercel (that came from tuning on one Vite + Vercel site).
 */

export const GENERIC_SERVER_CONFIG = 'server-config'

export function resolveDuplicateUrlArtefactPath(opts?: {
  repoFiles?: string[] | null
  /** Served HTML samples from the crawl (detect Next vs static/Vite). */
  htmlSamples?: string[] | null
}): string {
  const files = (opts?.repoFiles ?? []).map((f) => f.replace(/\\/g, '/'))
  if (files.length > 0) {
    const next = files.find((f) =>
      /(^|\/)next\.config\.(js|mjs|cjs|ts)$/i.test(f),
    )
    if (next) {
      const base = next.split('/').pop()
      return base ?? 'next.config.js'
    }
    const vercel = files.find((f) => /(^|\/)vercel\.json$/i.test(f))
    if (vercel) return 'vercel.json'
  }

  const html = (opts?.htmlSamples ?? []).join('\n')
  if (/__NEXT_DATA__|\/_next\//i.test(html)) return 'next.config.js'
  if (/\/wp-content\/|\/wp-includes\/|\/wp-json\//i.test(html)) return 'wordpress:permalink-settings'
  if (/cdn\.shopify\.com|Shopify\.theme|ShopifyAnalytics/i.test(html)) return 'shopify:url-settings'
  if (html.trim().length > 0) return GENERIC_SERVER_CONFIG
  // No inventory and no HTML (legacy callers / unit fixtures only — the
  // crawler always passes HTML samples): historical default.
  return 'next.config.js'
}
