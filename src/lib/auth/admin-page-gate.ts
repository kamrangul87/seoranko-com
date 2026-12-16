import 'server-only'
import { notFound } from 'next/navigation'
import { requireMasterUser } from '@/lib/github-app/require-master'

/**
 * Owner-only dashboard pages (Diagnostics, Experiments). Uses the existing
 * MASTER_EMAIL owner check. Anyone else — signed out, or signed in as a
 * customer — gets a server-side 404, so the page's existence is not revealed.
 */
export async function requireAdminPageOr404(route: string): Promise<void> {
  const auth = await requireMasterUser()
  if (!auth.ok) {
    console.info('[admin-page-gate] 404', { route, status: auth.status })
    notFound()
  }
}
