import type { ReactNode } from 'react'
import { cookies } from 'next/headers'
import { notFound } from 'next/navigation'
import { createSupabaseSsrClient } from '@/lib/supabase/ssr-client'
import { isFixRunItemOwner } from '@/lib/fix-strategies/findings-ui/fix-receipt'

// Proof page for one fix: owner only. The real HTTP 404 for a signed-in
// non-owner or a missing item comes from middleware
// (src/lib/auth/fix-proof-middleware.ts): notFound() here renders the
// not-found UI but cannot change the status of a streamed response (it stays
// 200). This layout stays as the second layer so owner data never renders if
// middleware is bypassed. Signed-out visitors are redirected by middleware.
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
