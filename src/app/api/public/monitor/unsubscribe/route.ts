/**
 * POST /api/public/monitor/unsubscribe?token=…
 * Turns alert emails off (or back on with ?resume=1) for one site. Used by the
 * /unsubscribe page and by mail clients' one-click unsubscribe (RFC 8058).
 * There is no GET: a link scanner opening the link must not change anything.
 */
import { NextRequest, NextResponse } from 'next/server'
import { createServiceRoleClient } from '@/lib/supabase/service-role'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token') ?? ''
  if (!UUID.test(token)) return NextResponse.json({ error: 'This link is not valid.' }, { status: 404 })
  const on = req.nextUrl.searchParams.get('resume') === '1'
  const { data, error } = await createServiceRoleClient()
    .from('notification_preferences')
    .update({ email_enabled: on, updated_at: new Date().toISOString() })
    .eq('unsubscribe_token', token)
    .select('connected_sites!inner(domain)')
    .maybeSingle()
  if (error) {
    console.error('[monitor/unsubscribe]', error.message)
    return NextResponse.json({ error: 'That didn’t save. Try again.' }, { status: 500 })
  }
  if (!data) return NextResponse.json({ error: 'This link is not valid.' }, { status: 404 })
  const domain = (data as unknown as { connected_sites: { domain: string } }).connected_sites.domain
  return NextResponse.json({ domain, emails: on })
}
