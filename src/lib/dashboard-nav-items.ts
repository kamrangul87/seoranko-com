/**
 * Shipped product nav — data only (no React / Supabase).
 * DashboardNav adds icons; tests and copy guards scan this list.
 *
 * Owner-only pages (Diagnostics at /dashboard/audit, Experiments at
 * /dashboard/experiments) are deliberately absent: reachable by direct URL for
 * the owner only, 404 for everyone else (see src/lib/auth/admin-page-gate.ts).
 */
export const NAV_ITEMS = [
  {
    href: '/dashboard/settings',
    label: 'Sites',
    description: 'Domains, connections and Search Console',
  },
  {
    href: '/dashboard/findings',
    label: 'Audit',
    description: "Crawl your site and fix what's found",
  },
  {
    href: '/dashboard/receipts',
    label: 'Fixes',
    description: 'Verified fixes you can share',
  },
  {
    href: '/dashboard/billing',
    label: 'Billing',
    description: 'Plan and invoices',
  },
  {
    href: '/dashboard/account',
    label: 'Settings',
    description: 'Password and organisation details',
  },
] as const

export type DashboardNavItem = (typeof NAV_ITEMS)[number]
