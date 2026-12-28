'use client'

import { Suspense, useEffect, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase-client'
import type { AuthChangeEvent, Session } from '@supabase/supabase-js'
import { AppShell } from './AppShell'
import { SitesProvider } from './SitesContext'
import { ToastProvider } from './Toast'

function LoadingScreen() {
  return (
    <div role="status" className="flex min-h-screen items-center justify-center text-reading text-subtle">
      Loading…
    </div>
  )
}

/** Session check, then the app shell around every signed-in page. */
export function DashboardShell({ children }: { children: ReactNode }) {
  const router = useRouter()
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    // Second layer of defence — verify the CURRENT session on mount.
    // Even if middleware lets someone through, no dashboard content
    // renders without a real Supabase session.
    supabase.auth.getSession().then(({ data: { session } }: { data: { session: Session | null } }) => {
      if (!session) {
        router.push('/login')
        return
      }
      setChecking(false)
    })

    // Then react to subsequent auth changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
      if (event === 'SIGNED_OUT' || !session) {
        router.push('/login')
      }
      if (event === 'SIGNED_IN') {
        setChecking(false)
      }
    })
    return () => subscription.unsubscribe()
  }, [router])

  if (checking) return <LoadingScreen />
  return (
    <Suspense fallback={<LoadingScreen />}>
      <SitesProvider>
        <ToastProvider>
          <AppShell>{children}</AppShell>
        </ToastProvider>
      </SitesProvider>
    </Suspense>
  )
}
