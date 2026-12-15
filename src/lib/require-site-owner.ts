/**
 * Site-ownership gate for API routes that take a `siteId` from the caller.
 *
 * - No session            → 401
 * - Missing / malformed id → 404
 * - Site does not exist    → 404
 * - Site owned by another  → 404 (never 403, so siteIds cannot be probed)
 *
 * Every denial logs exactly one line: route, reason, siteId, user id or "anon".
 * Builds on requireSignedInUser — do not add a second session helper.
 */

import { NextResponse } from 'next/server'
import type { User } from '@supabase/supabase-js'
import { requireSignedInUser } from '@/lib/require-signed-in-user'
import { createServiceRoleClient } from '@/lib/supabase/service-role'

export type OwnedSite = {
  id: string
  user_id: string
  domain: string
}

export type SiteOwnerAuth =
  | { ok: true; user: User; site: OwnedSite }
  | { ok: false; response: NextResponse }

export type SiteOwnerDenialReason =
  | 'no_session'
  | 'invalid_site_id'
  | 'site_missing'
  | 'not_owner'
  | 'lookup_failed'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function routeOf(req: Request): string {
  try {
    return new URL(req.url).pathname
  } catch {
    return 'unknown'
  }
}

export function logSiteOwnerDenial(input: {
  route: string
  reason: SiteOwnerDenialReason
  siteId: string
  userId: string | null
  detail?: string
}): void {
  console.warn(
    `[requireSiteOwner] denied route=${input.route} reason=${input.reason} siteId=${
      input.siteId || '(none)'
    } user=${input.userId ?? 'anon'}${input.detail ? ` detail=${JSON.stringify(input.detail)}` : ''}`,
  )
}

function notFound(): NextResponse {
  return NextResponse.json({ error: 'Site not found' }, { status: 404 })
}

export async function requireSiteOwner(
  req: Request,
  siteId: string | null | undefined,
): Promise<SiteOwnerAuth> {
  const route = routeOf(req)
  const id = (siteId ?? '').trim()

  const auth = await requireSignedInUser()
  if (!auth.ok) {
    logSiteOwnerDenial({ route, reason: 'no_session', siteId: id, userId: null })
    return { ok: false, response: auth.response }
  }
  const user = auth.user

  if (!UUID_RE.test(id)) {
    logSiteOwnerDenial({ route, reason: 'invalid_site_id', siteId: id, userId: user.id })
    return { ok: false, response: notFound() }
  }

  let site: OwnedSite | null = null
  try {
    const { data, error } = await createServiceRoleClient()
      .from('connected_sites')
      .select('id, user_id, domain')
      .eq('id', id)
      .maybeSingle()
    if (error) throw new Error(error.message)
    site = (data as OwnedSite | null) ?? null
  } catch (err) {
    // Fail closed: still a 404 to the caller; the cause goes in the one log line.
    logSiteOwnerDenial({
      route,
      reason: 'lookup_failed',
      siteId: id,
      userId: user.id,
      detail: err instanceof Error ? err.message : String(err),
    })
    return { ok: false, response: notFound() }
  }

  if (!site) {
    logSiteOwnerDenial({ route, reason: 'site_missing', siteId: id, userId: user.id })
    return { ok: false, response: notFound() }
  }
  if (site.user_id !== user.id) {
    logSiteOwnerDenial({ route, reason: 'not_owner', siteId: id, userId: user.id })
    return { ok: false, response: notFound() }
  }
  return { ok: true, user, site }
}
