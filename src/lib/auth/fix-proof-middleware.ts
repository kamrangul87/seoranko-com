import type { NextRequest, NextResponse } from 'next/server'
import { createSupabaseSsrClient } from '@/lib/supabase/ssr-client'

/**
 * Middleware gate for the fix proof page (/dashboard/receipts/<itemId>).
 *
 * notFound() inside the page's server layout renders the not-found UI but the
 * response is already streaming, so the HTTP status stays 200. Middleware runs
 * before rendering and can return a real 404 (same rewrite the owner-only
 * pages use, see admin-route-middleware.ts).
 *
 * Ownership is read with the signed-in user's own session: RLS on
 * fix_strategies_run_items only returns rows whose run belongs to auth.uid(),
 * so a non-owner and a missing item look the same (no row) and no service-role
 * key is needed here.
 */

const PROOF_PATH = /^\/dashboard\/receipts\/([^/]+)\/?$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The item segment of a proof-page path, or null for any other path. */
export function fixProofPathSegment(pathname: string): string | null {
  const m = PROOF_PATH.exec(pathname)
  return m ? decodeURIComponent(m[1]) : null
}

export function isValidFixProofItemId(segment: string): boolean {
  return UUID.test(segment)
}

export type FixProofOwnerCheck = (request: NextRequest, itemId: string) => Promise<boolean>

/** True only when the session's user can read this run item through RLS. */
export const isFixProofOwnerRequest: FixProofOwnerCheck = async (request, itemId) => {
  if (!isValidFixProofItemId(itemId)) return false
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !anon) return false
  try {
    const supabase = createSupabaseSsrClient(url, anon, {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll() {
          // Read-only check: token refresh is left to the page's own client.
        },
      },
    })
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return false
    const { data, error } = await supabase
      .from('fix_strategies_run_items')
      .select('id')
      .eq('id', itemId)
      .maybeSingle()
    if (error) {
      console.error('[fix-proof] owner check failed', { itemId, error: error.message })
      return false
    }
    return Boolean(data)
  } catch (err) {
    console.error('[fix-proof] owner check threw', {
      itemId,
      error: err instanceof Error ? err.message : String(err),
    })
    return false
  }
}

/**
 * Proof-page decision for middleware. Returns a response to send (real 404),
 * or null to let the request continue. Signed-out visitors are left to the
 * normal signed-in redirect (/login), which every /dashboard/receipts/* path
 * gets regardless of whether the item exists, so it reveals nothing.
 */
export async function fixProofGate(
  request: NextRequest,
  opts: {
    isAuthenticated: boolean
    notFound: (request: NextRequest, tag: string, reason: string) => NextResponse
    isOwner?: FixProofOwnerCheck
  },
): Promise<NextResponse | null> {
  const segment = fixProofPathSegment(request.nextUrl.pathname)
  if (segment == null || !opts.isAuthenticated) return null
  if (!isValidFixProofItemId(segment)) {
    return opts.notFound(request, 'fix-proof', 'invalid-id')
  }
  const isOwner = opts.isOwner ?? isFixProofOwnerRequest
  if (!(await isOwner(request, segment))) {
    return opts.notFound(request, 'fix-proof', 'not-owner-or-missing')
  }
  return null
}
