/**
 * /api/monitor: one site's monitoring, for its owner.
 *
 * GET   ?siteId=
 * PATCH { siteId, enabled?, emails?, delivery?, watched?: string[] }
 * POST  { siteId, action: 'check' } | { siteId, action: 'accept', incidentId }
 */
import { NextRequest, NextResponse } from 'next/server'
import {
  MonitorInputError,
  acceptIncident,
  loadMonitorView,
  requestCheck,
  savePreferences,
  saveWatched,
} from '@/lib/monitor/owner-view'
import { requireSiteOwner, type OwnedSite } from '@/lib/require-site-owner'
import { createServiceRoleClient } from '@/lib/supabase/service-role'

export const dynamic = 'force-dynamic'
export const preferredRegion = 'lhr1'

type Db = ReturnType<typeof createServiceRoleClient>

async function handle(req: Request, siteId: unknown, work: (db: Db, site: OwnedSite) => Promise<void>) {
  const auth = await requireSiteOwner(req, typeof siteId === 'string' ? siteId : null)
  if (!auth.ok) return auth.response
  const db = createServiceRoleClient()
  try {
    await work(db, auth.site)
    return NextResponse.json(await loadMonitorView(db, auth.site))
  } catch (err) {
    if (err instanceof MonitorInputError) return NextResponse.json({ error: err.message }, { status: 400 })
    console.error(`[api/monitor] ${req.method} site=${auth.site.id}`, err)
    return NextResponse.json({ error: 'Monitoring could not be loaded or saved. Try again.' }, { status: 500 })
  }
}

export async function GET(req: NextRequest) {
  return handle(req, req.nextUrl.searchParams.get('siteId'), async () => undefined)
}

export async function PATCH(req: NextRequest) {
  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>
  return handle(req, body.siteId, async (db, site) => {
    if (body.enabled !== undefined || body.emails !== undefined || body.delivery !== undefined) {
      await savePreferences(db, site, body)
    }
    if (Array.isArray(body.watched)) await saveWatched(db, site, body.watched.slice(0, 200).map(String))
  })
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(req: NextRequest) {
  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>
  return handle(req, body.siteId, async (db, site) => {
    if (body.action === 'check') return requestCheck(db, site)
    if (body.action === 'accept' && typeof body.incidentId === 'string' && UUID.test(body.incidentId)) {
      return acceptIncident(db, site, body.incidentId)
    }
    throw new MonitorInputError('Unknown action.')
  })
}
