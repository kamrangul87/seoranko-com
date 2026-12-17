import { NextResponse, type NextRequest } from 'next/server'
import { isLegacyDashboardPath } from '@/lib/legacy-dashboard-routes'
import { isAdminOnlyDashboardPath, isSignedInDashboardPath } from '@/lib/dashboard-routes'
import {
  adminRouteNotFound,
  isOwnerRequest,
  middlewareNotFound,
} from '@/lib/auth/admin-route-middleware'
import { fixProofGate } from '@/lib/auth/fix-proof-middleware'
import { redirectAuthCodeIfNeeded } from '@/lib/auth/auth-callback-middleware'

// Public routes — never require auth
const PUBLIC_PATHS = [
  '/',
  '/pricing',
  '/about',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/blog',
  '/tools',
]

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Auth code safety net — before any other routing (Site URL fallback lands
  // recovery links on /?code=…).
  const codeRedirect = redirectAuthCodeIfNeeded(request)
  if (codeRedirect) return codeRedirect

  // Always allow public paths and API auth routes
  if (
    PUBLIC_PATHS.includes(pathname) ||
    pathname.startsWith('/tools') ||
    pathname.startsWith('/about') ||
    pathname.startsWith('/case-studies') ||
    pathname.startsWith('/privacy') ||
    pathname.startsWith('/terms') ||
    pathname.startsWith('/bot') ||
    pathname.startsWith('/login') ||
    pathname.startsWith('/signup') ||
    pathname.startsWith('/forgot-password') ||
    pathname.startsWith('/reset-password') ||
    pathname.startsWith('/auth/callback') ||
    pathname.startsWith('/api/auth') ||
    pathname.startsWith('/api/public') ||
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon')
  ) {
    return NextResponse.next()
  }

  // Check Supabase session cookie.
  // Large sessions are split by @supabase/ssr into chunked cookies named
  // `sb-<ref>-auth-token.0`, `.1`, … so match with includes(), not endsWith().
  const isAuthenticated = request.cookies.getAll().some(
    (c) => c.name.startsWith('sb-') && c.name.includes('-auth-token'),
  )

  // Owner-only pages (Diagnostics, Experiments): real 404 for anyone else.
  if (isAdminOnlyDashboardPath(pathname)) {
    if (!isAuthenticated) return adminRouteNotFound(request, 'no-session')
    if (!(await isOwnerRequest(request))) return adminRouteNotFound(request, 'not-owner')
    return NextResponse.next()
  }

  // Fix proof page: real 404 for a signed-in non-owner or a missing item.
  const proofDenied = await fixProofGate(request, {
    isAuthenticated,
    notFound: middlewareNotFound,
  })
  if (proofDenied) return proofDenied

  // Protect dashboard — redirect unauthenticated users to login, but only for
  // real signed-in pages. Owner-only pages decide on the server (404 for
  // anyone else) and unknown /dashboard paths fall through to Next's 404.
  if (!isAuthenticated && isSignedInDashboardPath(pathname)) {
    return NextResponse.redirect(new URL('/login', request.url))
  }

  // Legacy surfaces kept in the tree → Overview (temporary 307).
  if (isAuthenticated && isLegacyDashboardPath(pathname)) {
    return NextResponse.redirect(new URL('/dashboard', request.url), 307)
  }

  return NextResponse.next()
}

export const config = {
  // Broad matcher so ?code= on / (Site URL fallback) is caught.
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
