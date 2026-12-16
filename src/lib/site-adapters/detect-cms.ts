// src/lib/site-adapters/detect-cms.ts
// The one CMS / platform detector. Probes a domain's homepage once (a single
// GET) and reads platform fingerprints from the response headers and HTML, so
// the user never has to know or select their own platform.
//
// Every outcome is explicit: a detected platform, `unknown` (fetched fine, no
// fingerprint), or a failure with a reason code and the HTTP status. A failure
// is never reported as "no fingerprint found".

import { isSafePublicUrl } from '../fetch-page-content'
import { SEORANKO_CRAWLER_USER_AGENT } from '../fix-strategies/findings-ui/crawl/crawler-identity'

/** Outbound timeout for the detection GET. The UA is the crawler's (one place). */
export const DETECT_CMS_TIMEOUT_MS = 15_000

/** Max HTML characters inspected — fingerprints live in the head / first markup. */
const MAX_HTML_CHARS = 500_000

export type DetectedPlatform = 'wordpress' | 'shopify' | 'webflow' | 'nextjs' | 'unknown'

export type DetectFailureReason =
  | 'invalid_domain'
  | 'unsafe_url'
  | 'timeout'
  | 'blocked'
  | 'http_error'
  | 'network_error'

export type DetectCmsResult =
  | {
      ok: true
      domain: string
      platform: DetectedPlatform
      /** Hosting fingerprint when visible in headers (e.g. 'vercel'), else null. */
      hosting: 'vercel' | null
      httpStatus: number
      /** Which fingerprints matched — evidence for the verdict. */
      signals: string[]
    }
  | {
      ok: false
      domain: string
      reason: DetectFailureReason
      httpStatus: number | null
      message: string
    }

export const PLATFORM_LABELS: Record<DetectedPlatform, string> = {
  wordpress: 'WordPress',
  shopify: 'Shopify',
  webflow: 'Webflow',
  nextjs: 'Next.js',
  unknown: 'Unknown platform',
}

/** Pure fingerprinting of an already-fetched response. Exported for tests. */
export function fingerprintPlatform(
  html: string,
  headers: Headers,
): { platform: DetectedPlatform; hosting: 'vercel' | null; signals: string[] } {
  const signals: string[] = []
  const has = (label: string, hit: boolean) => {
    if (hit) signals.push(label)
    return hit
  }

  const hosting =
    has('header:x-vercel-id', headers.get('x-vercel-id') !== null) ||
    has('header:server=Vercel', /vercel/i.test(headers.get('server') || ''))
      ? 'vercel'
      : null

  // Shopify first — a Shopify store can mention "wp-content" in a blog post
  // body, but these headers / CDN markers are unambiguous.
  const shopify = [
    has('header:x-shopify-stage', headers.get('x-shopify-stage') !== null),
    has('header:x-shopid', headers.get('x-shopid') !== null),
    has('html:cdn.shopify.com', html.includes('cdn.shopify.com')),
    has('html:Shopify.theme', html.includes('Shopify.theme')),
  ].some(Boolean)
  if (shopify) return { platform: 'shopify', hosting, signals }

  const webflow = [
    has('meta:generator=Webflow', /<meta[^>]+name=["']generator["'][^>]+content=["']Webflow/i.test(html)),
    has('html:website-files.com', html.includes('assets.website-files.com') || html.includes('assets-global.website-files.com')),
  ].some(Boolean)
  if (webflow) return { platform: 'webflow', hosting, signals }

  const wordpress = [
    has('meta:generator=WordPress', /<meta[^>]+name=["']generator["'][^>]+content=["']WordPress/i.test(html)),
    has('html:/wp-content/', html.includes('/wp-content/')),
    has('html:/wp-json/', html.includes('/wp-json/')),
    has('html:/wp-includes/', html.includes('/wp-includes/')),
    has('header:link=api.w.org', /api\.w\.org/.test(headers.get('link') || '')),
  ].some(Boolean)
  if (wordpress) return { platform: 'wordpress', hosting, signals }

  const nextjs = [
    has('html:__NEXT_DATA__', html.includes('__NEXT_DATA__')),
    has('html:/_next/static/', html.includes('/_next/static/')),
    has('header:x-powered-by=Next.js', /next\.js/i.test(headers.get('x-powered-by') || '')),
  ].some(Boolean)
  if (nextjs) return { platform: 'nextjs', hosting, signals }

  return { platform: 'unknown', hosting, signals }
}

function cleanDomainOf(input: string): string {
  return input
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .toLowerCase()
}

function fail(
  domain: string,
  reason: DetectFailureReason,
  httpStatus: number | null,
  message: string,
): DetectCmsResult {
  // One line per failure so a blocked or slow site is visible in logs.
  console.warn('[detect-cms] detection failed', { domain, status: httpStatus, reason })
  return { ok: false, domain, reason, httpStatus, message }
}

/**
 * Detect the platform behind `domain` with exactly one GET to its homepage.
 * `fetchImpl` is injectable for tests; production uses global fetch.
 */
export async function detectCMS(
  domain: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DetectCmsResult> {
  const cleanDomain = cleanDomainOf(domain)
  if (!cleanDomain || !/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/.test(cleanDomain)) {
    return fail(cleanDomain || domain, 'invalid_domain', null, 'Enter a domain such as example.com.')
  }
  const url = `https://${cleanDomain}/`
  // This fetches a caller-supplied host — same guard as the other outbound calls.
  if (!isSafePublicUrl(url)) {
    return fail(cleanDomain, 'unsafe_url', null, 'That address is not a public website.')
  }

  let res: Response
  try {
    res = await fetchImpl(url, {
      method: 'GET',
      signal: AbortSignal.timeout(DETECT_CMS_TIMEOUT_MS),
      headers: {
        'User-Agent': SEORANKO_CRAWLER_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
      },
      redirect: 'follow',
      cache: 'no-store',
    })
  } catch (err) {
    const name = err instanceof Error ? err.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') {
      return fail(cleanDomain, 'timeout', null, `No response within ${DETECT_CMS_TIMEOUT_MS / 1000}s.`)
    }
    return fail(cleanDomain, 'network_error', null, 'Could not connect to the site.')
  }

  if (res.status === 401 || res.status === 403 || res.status === 429) {
    return fail(cleanDomain, 'blocked', res.status, `The site refused our request (HTTP ${res.status}).`)
  }
  if (res.status >= 400) {
    return fail(cleanDomain, 'http_error', res.status, `The homepage returned HTTP ${res.status}.`)
  }

  let html = ''
  try {
    html = (await res.text()).slice(0, MAX_HTML_CHARS)
  } catch {
    return fail(cleanDomain, 'network_error', res.status, 'The response could not be read.')
  }

  const { platform, hosting, signals } = fingerprintPlatform(html, res.headers)
  return { ok: true, domain: cleanDomain, platform, hosting, httpStatus: res.status, signals }
}
