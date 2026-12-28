'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'
import { SeorankoLogoMark } from '@/components/SeorankoLogo'
import { NAV_ITEMS } from '@/lib/dashboard-nav-items'
import { getSupabaseClient } from '@/lib/supabase-client'
import { Icon, type IconName } from './Icon'
import { MENU_ITEM_CLASS, Menu } from './Menu'
import { useSites, withSite } from './SitesContext'

const NAV_ICON: Record<(typeof NAV_ITEMS)[number]['href'], IconName> = {
  '/dashboard/settings': 'sites',
  '/dashboard/findings': 'audit',
  '/dashboard/receipts': 'fixes',
  '/dashboard/billing': 'billing',
  '/dashboard/account': 'settings',
}

async function signOut() {
  await getSupabaseClient().auth.signOut()
  // Also hit the API route so the server clears the legacy master cookie.
  await fetch('/api/auth/signout', { method: 'POST', redirect: 'manual' }).catch(() => {})
  window.location.href = '/login'
}

function useNav() {
  const pathname = usePathname()
  const { site } = useSites()
  return NAV_ITEMS.map((item) => ({
    ...item,
    icon: NAV_ICON[item.href],
    // A site's overview belongs to Sites.
    active:
      pathname === item.href ||
      pathname.startsWith(`${item.href}/`) ||
      (item.href === '/dashboard/settings' && pathname === '/dashboard'),
    to:
      item.href === '/dashboard/findings' || item.href === '/dashboard/receipts'
        ? withSite(item.href, site?.id)
        : item.href,
  }))
}

/** Left navigation on wide screens, a bottom bar on small ones, and one top bar. */
export function AppShell({ children }: { children: ReactNode }) {
  const nav = useNav()
  return (
    <div className="min-h-screen lg:flex">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-ink focus:px-4 focus:py-2 focus:text-secondary focus:text-surface"
      >
        Skip to content
      </a>
      <aside
        data-print="hide"
        className="sticky top-0 hidden h-screen w-60 flex-shrink-0 flex-col border-r border-line bg-surface lg:flex"
      >
        <Link href="/dashboard" className="flex h-16 items-center gap-2.5 px-5 text-title-card font-semibold">
          <SeorankoLogoMark size={28} />
          SEORANKO
        </Link>
        <nav aria-label="Product" data-testid="dashboard-nav" className="flex-1 space-y-1 overflow-y-auto px-3 py-3">
          {nav.map((i) => (
            <Link
              key={i.href}
              href={i.to}
              aria-current={i.active ? 'page' : undefined}
              className={`flex min-h-[44px] items-center gap-3 rounded-control px-3 text-reading font-medium ${
                i.active ? 'bg-ink text-surface' : 'text-subtle hover:bg-canvas hover:text-ink'
              }`}
            >
              <Icon name={i.icon} />
              {i.label}
            </Link>
          ))}
        </nav>
      </aside>

      <div className="min-w-0 flex-1">
        <TopBar />
        <main
          id="main"
          data-print="flat"
          className="mx-auto max-w-[calc(1120px+4rem)] px-4 pb-28 pt-8 sm:px-8 lg:pb-16"
        >
          {children}
        </main>
      </div>

      <nav
        aria-label="Product"
        data-print="hide"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface lg:hidden"
      >
        {nav.map((i) => (
          <Link
            key={i.href}
            href={i.to}
            aria-current={i.active ? 'page' : undefined}
            className={`flex min-h-[60px] flex-col items-center justify-center gap-1 text-secondary font-medium ${
              i.active ? 'text-ink' : 'text-subtle'
            }`}
          >
            <span className={`rounded-full px-3 py-0.5 ${i.active ? 'bg-ink text-surface' : ''}`}>
              <Icon name={i.icon} />
            </span>
            {i.label}
          </Link>
        ))}
      </nav>
    </div>
  )
}

function TopBar() {
  const { sites, site, loading, user } = useSites()
  const plan = user?.plan ?? null
  return (
    <header
      data-print="hide"
      className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-line bg-surface px-4 sm:px-8"
    >
      <div className="flex min-w-0 items-center gap-3">
        <Link href="/dashboard" aria-label="SEORANKO" className="flex h-10 w-8 items-center lg:hidden">
          <SeorankoLogoMark size={28} />
        </Link>
        {sites.length > 0 && site ? (
          <Menu
            testId="site-switcher"
            label={`Site: ${site.domain}. Change site`}
            trigger={
              <>
                <span className="min-w-0 truncate">{site.domain}</span>
                <Icon name="chevron" className="h-4 w-4 text-subtle" />
              </>
            }
          >
            <ul>
              {sites.map((s) => (
                <li key={s.id}>
                  <Link
                    href={withSite('/dashboard', s.id)}
                    aria-current={s.id === site.id ? 'true' : undefined}
                    className={`${MENU_ITEM_CLASS} ${s.id === site.id ? 'bg-canvas' : ''}`}
                  >
                    <span className="min-w-0 break-all">{s.domain}</span>
                  </Link>
                </li>
              ))}
            </ul>
            <div className="mt-2 border-t border-line pt-2">
              <Link href="/dashboard/settings" className={MENU_ITEM_CLASS}>
                <Icon name="plus" className="h-4 w-4" />
                Add or manage sites
              </Link>
            </div>
          </Menu>
        ) : (
          <span className="text-secondary text-subtle">{loading ? 'Loading sites…' : 'No sites yet'}</span>
        )}
      </div>
      <div className="flex flex-shrink-0 items-center gap-3">
        {plan && (
          <Link
            href="/dashboard/billing"
            className="hidden min-h-[40px] items-center rounded-control px-2 text-secondary font-medium text-subtle hover:text-ink sm:inline-flex"
          >
            {plan} plan
          </Link>
        )}
        <Menu
          align="right"
          testId="account-menu"
          label="Account"
          trigger={
            <>
              Account
              <Icon name="chevron" className="h-4 w-4 text-subtle" />
            </>
          }
        >
          {user && (
            <p className="px-3 py-2 text-secondary text-subtle">
              <span className="block break-all font-medium text-ink">{user.name || user.email}</span>
              {plan && `${plan} plan`}
            </p>
          )}
          <button type="button" onClick={() => void signOut()} className={MENU_ITEM_CLASS}>
            Sign out
          </button>
        </Menu>
      </div>
    </header>
  )
}
