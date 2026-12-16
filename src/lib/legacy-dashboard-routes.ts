/**
 * Dashboard surfaces kept in the tree but unreachable — temporary 307 →
 * /dashboard. Removed products were deleted outright in Phase 1 (404).
 */
export const LEGACY_DASHBOARD_ROUTES = [
  '/dashboard/sitemap',
] as const

export type LegacyDashboardRoute = (typeof LEGACY_DASHBOARD_ROUTES)[number]

/** True when pathname is a legacy dashboard route (exact or nested under one). */
export function isLegacyDashboardPath(pathname: string): boolean {
  const path = pathname.replace(/\/$/, '') || '/'
  return LEGACY_DASHBOARD_ROUTES.some((route) => {
    if (path === route) return true
    // Nested legacy screens (e.g. /dashboard/sitemap/preview)
    if (path.startsWith(`${route}/`)) return true
    return false
  })
}
