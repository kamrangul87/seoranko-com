import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createSupabaseSsrClient } from '@/lib/supabase/ssr-client'

/**
 * Middleware half of the owner-only page gate. Returns a real HTTP 404 to
 * anyone who is not the owner (MASTER_EMAIL), signed in or not, so the page's
 * existence is not revealed. The page's server layout repeats the check
 * (src/lib/auth/admin-page-gate.ts) as a second layer.
 */
export async function isOwnerRequest(request: NextRequest): Promise<boolean> {
  const masterEmail = process.env.MASTER_EMAIL?.trim()
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!masterEmail || !url || !anon) return false
  const hasSessionCookie = request.cookies
    .getAll()
    .some((c) => c.name.startsWith('sb-') && c.name.includes('-auth-token'))
  if (!hasSessionCookie) return false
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
    return Boolean(user?.email && user.email === masterEmail)
  } catch {
    return false
  }
}

/**
 * Real HTTP 404 from middleware: rewrite to a path no route matches so Next
 * renders its not-found page with status 404, instead of a bare text body.
 * (notFound() inside a streamed layout renders the page but keeps status 200.)
 */
export function middlewareNotFound(
  request: NextRequest,
  tag: string,
  reason: string,
): NextResponse {
  console.info(`[${tag}] 404`, { route: request.nextUrl.pathname, reason })
  return NextResponse.rewrite(new URL('/__not-found', request.url), { status: 404 })
}

export function adminRouteNotFound(request: NextRequest, reason: string): NextResponse {
  return middlewareNotFound(request, 'admin-page-gate', reason)
}
