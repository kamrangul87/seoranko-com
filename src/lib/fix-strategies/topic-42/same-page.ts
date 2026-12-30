/**
 * Is a redirect's end the page the link already names? Stray quotes, a
 * trailing slash and http → https don't make it a different page, so such a
 * redirect is not worth reporting.
 */
function pageKey(raw: string, base?: string): string | null {
  try {
    const u = new URL(cleanHref(raw), base)
    const path = u.pathname.replace(/%22|%27/gi, '').replace(/\/{2,}/g, '/').replace(/\/+$/, '')
    return `${u.host.toLowerCase()}${path}${u.search}`
  } catch {
    return null
  }
}

/** An href without the escaped or literal quotes that belong to the markup around it. */
export function cleanHref(raw: string): string {
  return raw.trim().replace(/^(?:\\+["']|["'])+/, '').replace(/(?:\\+["']|["'])+$/, '').trim()
}

export function redirectEndsOnSamePage(href: string, finalUrl: string, pageUrl?: string | null): boolean {
  const from = pageKey(href, pageUrl ?? undefined)
  return from != null && from === pageKey(finalUrl, pageUrl ?? undefined)
}
