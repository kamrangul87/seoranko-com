import { readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NAV_ITEMS } from '@/lib/dashboard-nav-items'
import { LEGACY_DASHBOARD_ROUTES, isLegacyDashboardPath } from '@/lib/legacy-dashboard-routes'
import {
  ADMIN_ONLY_DASHBOARD_ROUTES,
  isAdminOnlyDashboardPath,
  isSignedInDashboardPath,
} from '@/lib/dashboard-routes'

const EXPECTED_HREFS = [
  '/dashboard/settings',
  '/dashboard/findings',
  '/dashboard/receipts',
  '/dashboard/billing',
  '/dashboard/account',
] as const

const EXPECTED_LABELS = ['Sites', 'Audit', 'Fixes', 'Billing', 'Settings'] as const

function dashboardPageRoutes(): string[] {
  const root = join(__dirname, '../app/dashboard')
  const out: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name)
      if (statSync(abs).isDirectory()) walk(abs)
      else if (name === 'page.tsx') {
        const rel = relative(root, dir).split(sep).filter(Boolean).join('/')
        out.push(rel ? `/dashboard/${rel}` : '/dashboard')
      }
    }
  }
  walk(root)
  return out.sort()
}

describe('NAV_ITEMS (Phase 1 core product)', () => {
  it('is exactly Sites, Audit, Fixes, Billing, Settings in that order', () => {
    expect(NAV_ITEMS.map((i) => i.href)).toEqual([...EXPECTED_HREFS])
    expect(NAV_ITEMS.map((i) => i.label)).toEqual([...EXPECTED_LABELS])
  })

  it('never links to owner-only or legacy pages', () => {
    const hrefs = NAV_ITEMS.map((i) => i.href)
    for (const r of [...ADMIN_ONLY_DASHBOARD_ROUTES, ...LEGACY_DASHBOARD_ROUTES]) {
      expect(hrefs).not.toContain(r)
    }
  })

  it('has no Experimental section markers on items', () => {
    for (const item of NAV_ITEMS) {
      expect(item).not.toHaveProperty('experimental')
    }
  })
})

describe('dashboard route classes', () => {
  it('every dashboard page is signed-in, owner-only or legacy — exactly one', () => {
    const pages = dashboardPageRoutes()
    expect(pages.length).toBeGreaterThan(5)
    for (const page of pages) {
      const classes = [
        isSignedInDashboardPath(page),
        isAdminOnlyDashboardPath(page),
        isLegacyDashboardPath(page),
      ].filter(Boolean)
      expect(classes, page).toHaveLength(1)
    }
  })

  it('owner-only and removed paths are not login-redirected by middleware', () => {
    expect(isSignedInDashboardPath('/dashboard/audit')).toBe(false)
    expect(isSignedInDashboardPath('/dashboard/experiments')).toBe(false)
    expect(isSignedInDashboardPath('/dashboard/not-a-page')).toBe(false)
    expect(isSignedInDashboardPath('/dashboard/removed/nested')).toBe(false)
    expect(isSignedInDashboardPath('/dashboard')).toBe(true)
    expect(isSignedInDashboardPath('/dashboard/settings/search-console')).toBe(true)
    expect(isSignedInDashboardPath('/dashboard/findings/abc/fix')).toBe(true)
  })

  it('legacy matcher handles exact and nested paths', () => {
    expect(isLegacyDashboardPath('/dashboard/sitemap')).toBe(true)
    expect(isLegacyDashboardPath('/dashboard/sitemap/preview')).toBe(true)
    expect(isLegacyDashboardPath('/dashboard')).toBe(false)
    expect(isLegacyDashboardPath('/dashboard/audit')).toBe(false)
  })
})
