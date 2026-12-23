/**
 * GET /api/sites/fix-status
 * For each of the signed-in user's sites: the audit vs automatic-fixes state
 * shown on the Sites page (src/lib/site-fix-status.ts). Platform comes from
 * the active site connection, else from the homepage HTML the latest crawl
 * already stored — no request to the customer's site.
 */

import { NextResponse } from 'next/server'
import { requireSignedInUser } from '@/lib/require-signed-in-user'
import { createServiceRoleClient } from '@/lib/supabase/service-role'
import {
  AUDIT_LABEL,
  detectPlatformFromHtml,
  fixesStateFor,
  type FixesState,
} from '@/lib/site-fix-status'

export const dynamic = 'force-dynamic'

export async function GET() {
  const auth = await requireSignedInUser()
  if (!auth.ok) return auth.response
  const userId = auth.user.id
  const db = createServiceRoleClient()

  const { data: sites, error } = await db
    .from('connected_sites')
    .select('id, domain')
    .eq('user_id', userId)
    .limit(200)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const out: Record<string, { audit: string; fixes: FixesState }> = {}
  for (const site of sites ?? []) {
    const siteId = String(site.id)
    const { data: conn } = await db
      .from('site_connections')
      .select('cms_type')
      .eq('site_id', siteId)
      .eq('user_id', userId)
      .eq('is_active', true)
      .limit(1)
      .maybeSingle()
    let detected = null as ReturnType<typeof detectPlatformFromHtml>
    if (!conn?.cms_type) {
      const { data: run } = await db
        .from('fix_strategies_crawl_runs')
        .select('id, origin')
        .eq('site_id', siteId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (run?.id) {
        const origin = String(run.origin).replace(/\/$/, '')
        const { data: home } = await db
          .from('fix_strategies_crawl_url_jobs')
          .select('body_html')
          .eq('run_id', String(run.id))
          .in('url', [origin, `${origin}/`])
          .limit(1)
          .maybeSingle()
        if (home?.body_html) detected = detectPlatformFromHtml(String(home.body_html))
      }
    }
    out[siteId] = {
      audit: AUDIT_LABEL,
      fixes: fixesStateFor({
        connectionCmsType: (conn?.cms_type as string | null) ?? null,
        detectedPlatform: detected,
      }),
    }
  }
  return NextResponse.json({ sites: out })
}
