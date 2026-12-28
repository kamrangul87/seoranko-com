/**
 * Sites page: audit vs automatic fixes, in plain words.
 *
 * The audit works on any public site with no connection. Automatic fixes ship
 * today only as GitHub pull requests (every fixer transforms repo files; the
 * WordPress / Shopify / Webflow write paths are not available), so the fixes
 * state is one of:
 *   - "Connected via GitHub"
 *   - "Not connected: connect to let SEORANKO open fix PRs"
 *   - "Not available for <platform> yet"
 * The platform comes from the site's connection when there is one, else from
 * the HTML SEORANKO already fetched for the site's homepage (no new request).
 */

export const AUDIT_LABEL = 'Audit: works on any public site, no connection needed'

export type SitePlatform = 'wordpress' | 'shopify' | 'webflow' | 'wix' | 'squarespace'

const PLATFORM_NAMES: Record<SitePlatform, string> = {
  wordpress: 'WordPress',
  shopify: 'Shopify',
  webflow: 'Webflow',
  wix: 'Wix',
  squarespace: 'Squarespace',
}

/** Fingerprints in served HTML (and headers) of hosted CMS platforms. */
export function detectPlatformFromHtml(html: string, headers?: Headers | null): SitePlatform | null {
  const link = headers?.get('link') ?? ''
  if (/rel="https:\/\/api\.w\.org\/"/i.test(link)) return 'wordpress'
  if (
    /<meta[^>]+name=["']generator["'][^>]+content=["']WordPress/i.test(html) ||
    /\/wp-content\/|\/wp-includes\/|\/wp-json\//i.test(html)
  ) {
    return 'wordpress'
  }
  if (/cdn\.shopify\.com|Shopify\.theme|shopify-section/i.test(html)) return 'shopify'
  if (/data-wf-site=|<meta[^>]+content=["']Webflow/i.test(html)) return 'webflow'
  if (/static\.wixstatic\.com|<meta[^>]+content=["']Wix\.com/i.test(html)) return 'wix'
  if (/static1\.squarespace\.com|<!-- This is Squarespace/i.test(html)) return 'squarespace'
  return null
}

export type FixesState =
  | { kind: 'github'; label: 'Connected via GitHub' }
  | { kind: 'not_connected'; label: string }
  | { kind: 'unsupported'; label: string; platform: SitePlatform }

export const NOT_CONNECTED_LABEL = 'Not connected: connect to let SEORANKO open fix PRs'

function asPlatform(v: string | null | undefined): SitePlatform | null {
  const k = (v ?? '').toLowerCase()
  return k in PLATFORM_NAMES ? (k as SitePlatform) : null
}

export function fixesStateFor(input: {
  /** Active site_connections.cms_type, if any. */
  connectionCmsType: string | null
  /** Platform seen in the site's crawled homepage HTML, if any. */
  detectedPlatform: SitePlatform | null
}): FixesState {
  const cms = (input.connectionCmsType ?? '').toLowerCase()
  if (cms === 'github') return { kind: 'github', label: 'Connected via GitHub' }
  const platform = asPlatform(cms) ?? input.detectedPlatform
  if (platform) {
    return {
      kind: 'unsupported',
      platform,
      label: `Not available for ${PLATFORM_NAMES[platform]} yet`,
    }
  }
  return { kind: 'not_connected', label: NOT_CONNECTED_LABEL }
}

export type FixMySiteCard =
  | { kind: 'ready'; message: null; showButton: true }
  | { kind: 'nothing_to_fix'; message: string; showButton: false }
  | { kind: 'platform_unsupported'; message: string; showButton: false; platform: SitePlatform }
  | { kind: 'connect_github'; message: string; showButton: false }

export const NOTHING_TO_FIX_MESSAGE = 'Nothing to fix automatically right now.'
export const CONNECT_GITHUB_MESSAGE =
  'Connect GitHub for this site in Settings so Fix my site can open a pull request.'

export function platformUnsupportedMessage(platform: SitePlatform): string {
  return `Automatic fixes aren't available for ${PLATFORM_NAMES[platform]} sites yet. SEORANKO audits this site and shows you what to change.`
}

/**
 * Audit page "Fix my site" card. Follows the site: a hosted CMS (detected
 * from its HTML or its connection) is never told to connect GitHub; only a
 * GitHub-hostable site (static, Next.js and the like) that isn't connected
 * is. With nothing fixable there is no disabled "0 fixes" button.
 */
export function fixMySiteCard(input: {
  connectionCmsType: string | null
  detectedPlatform: string | null
  readyCount: number
}): FixMySiteCard {
  const state = fixesStateFor({
    connectionCmsType: input.connectionCmsType,
    detectedPlatform: asPlatform(input.detectedPlatform),
  })
  if (state.kind === 'unsupported') {
    return {
      kind: 'platform_unsupported',
      platform: state.platform,
      message: platformUnsupportedMessage(state.platform),
      showButton: false,
    }
  }
  if (state.kind === 'not_connected') {
    return { kind: 'connect_github', message: CONNECT_GITHUB_MESSAGE, showButton: false }
  }
  if (input.readyCount <= 0) {
    return { kind: 'nothing_to_fix', message: NOTHING_TO_FIX_MESSAGE, showButton: false }
  }
  return { kind: 'ready', message: null, showButton: true }
}
