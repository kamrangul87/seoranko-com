import type { ReactNode } from 'react'
import { requireAdminPageOr404 } from '@/lib/auth/admin-page-gate'

// Owner-only: 404 for everyone else, decided on the server per request.
export const dynamic = 'force-dynamic'

export default async function AdminOnlyLayout({ children }: { children: ReactNode }) {
  await requireAdminPageOr404('/dashboard/experiments')
  return <>{children}</>
}
