/**
 * Dashboard route classes used by middleware (data only — no React / Next).
 *
 * - signed-in: unauthenticated requests are redirected to /login.
 * - admin: never redirected; the page's server layout returns 404 to anyone
 *   but the owner (src/lib/auth/admin-page-gate.ts), so a signed-out visitor
 *   cannot tell the page exists.
 * Anything else under /dashboard is not a page and falls through to Next's 404.
 * A test asserts every page under src/app/dashboard is in exactly one list.
 */
export const SIGNED_IN_DASHBOARD_ROUTES = [
  '/dashboard',
  '/dashboard/settings',
  '/dashboard/findings',
  '/dashboard/receipts',
  '/dashboard/billing',
  '/dashboard/account',
] as const

export const ADMIN_ONLY_DASHBOARD_ROUTES = ['/dashboard/audit', '/dashboard/experiments'] as const

function matches(path: string, route: string): boolean {
  if (route === '/dashboard') return path === route
  return path === route || path.startsWith(`${route}/`)
}

function normalise(pathname: string): string {
  return pathname.replace(/\/+$/, '') || '/'
}

export function isSignedInDashboardPath(pathname: string): boolean {
  const path = normalise(pathname)
  return SIGNED_IN_DASHBOARD_ROUTES.some((r) => matches(path, r))
}

export function isAdminOnlyDashboardPath(pathname: string): boolean {
  const path = normalise(pathname)
  return ADMIN_ONLY_DASHBOARD_ROUTES.some((r) => matches(path, r))
}
