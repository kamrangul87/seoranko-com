import type { ReactNode } from 'react'
import { cookies } from 'next/headers'
import { notFound } from 'next/navigation'
import { createSupabaseSsrClient } from '@/lib/supabase/ssr-client'
import { isFixRunItemOwner } from '@/lib/fix-strategies/findings-ui/fix-receipt'

// Proof page for one fix: owner only. Anyone else (signed out is redirected by
// middleware; any other signed-in user) gets a server-side 404 so the fix's
// existence is not revealed.
export const dynamic = 'force-dynamic'

export default async function FixProofOwnerLayout({
  children,
  params,
}: {
  children: ReactNode
  params: { id: string }
}) {
  const cookieStore = cookies()
  const auth = createSupabaseSsrClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { cookies: { get: (name: string) => cookieStore.get(name)?.value } },
  )
  const {
    data: { user },
  } = await auth.auth.getUser()
  if (!user || !(await isFixRunItemOwner({ userId: user.id, itemId: params.id }))) {
    console.info('[fix-proof] 404', { itemId: params.id, signedIn: Boolean(user) })
    notFound()
  }
  return <>{children}</>
}
