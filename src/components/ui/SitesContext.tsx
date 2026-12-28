'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import { getSupabaseClient } from '@/lib/supabase-client'
import { hasManageableSubscription } from '@/lib/stripe/plans'
import { getConnectedSites, type ConnectedSite } from '@/lib/connected-sites'
import type { Session } from '@supabase/supabase-js'

type SitesState = {
  sites: ConnectedSite[]
  loading: boolean
  /** Site in view: the page's own site, else ?site=, else the primary site. */
  site: ConnectedSite | null
  reload: () => Promise<void>
  setPageSiteId: (id: string | null) => void
  /** plan: the label the Billing page shows; null until known. */
  user: { email: string; name: string | null; plan: string | null } | null
}

const Ctx = createContext<SitesState>({
  sites: [],
  loading: true,
  site: null,
  reload: async () => undefined,
  setPageSiteId: () => undefined,
  user: null,
})

export function SitesProvider({ children }: { children: ReactNode }) {
  const fromUrl = useSearchParams().get('site')
  const [sites, setSites] = useState<ConnectedSite[]>([])
  const [loading, setLoading] = useState(true)
  const [pageSiteId, setPageSiteId] = useState<string | null>(null)
  const [user, setUser] = useState<SitesState['user']>(null)

  const reload = useCallback(async () => {
    const sb = getSupabaseClient()
    const { data }: { data: { session: Session | null } } = await sb.auth.getSession()
    const u = data.session?.user
    if (!u) {
      setLoading(false)
      return
    }
    const [list, profile] = await Promise.all([
      getConnectedSites(sb, u.id),
      sb.from('user_profiles').select('name').eq('id', u.id).maybeSingle(),
    ])
    setSites(list)
    const name = (profile.data as { name?: string } | null)?.name ?? null
    setUser((cur) => ({ email: u.email ?? '', name, plan: cur?.plan ?? null }))
    setLoading(false)
    // The plan badge reads what the Billing page reads, so the two always agree.
    try {
      const res = await fetch('/api/billing/subscription')
      if (!res.ok) return
      const b = (await res.json()) as { subscription?: { status?: string } | null; plan?: { label?: string } }
      const plan = hasManageableSubscription(b.subscription?.status) ? b.plan?.label ?? null : 'Free'
      setUser((cur) => (cur ? { ...cur, plan } : cur))
    } catch {
      /* no badge rather than a wrong one */
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const value = useMemo<SitesState>(
    () => ({
      sites,
      loading,
      site:
        sites.find((s) => s.id === pageSiteId) ?? sites.find((s) => s.id === fromUrl) ?? sites[0] ?? null,
      reload,
      setPageSiteId,
      user,
    }),
    [sites, loading, pageSiteId, fromUrl, reload, user],
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useSites(): SitesState {
  return useContext(Ctx)
}

/** A page about one finding or fix: the switcher shows the site it belongs to. */
export function usePageSite(siteId: string | null | undefined): void {
  const { setPageSiteId } = useSites()
  useEffect(() => {
    setPageSiteId(siteId ?? null)
    return () => setPageSiteId(null)
  }, [siteId, setPageSiteId])
}

export function withSite(href: string, siteId: string | null | undefined): string {
  return siteId ? `${href}${href.includes('?') ? '&' : '?'}site=${encodeURIComponent(siteId)}` : href
}
