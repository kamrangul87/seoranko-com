/**
 * POST /api/internal/monitor
 * Auth: Authorization: Bearer $CRON_SECRET
 *
 * Called every 15 minutes by Supabase pg_cron (invoke_site_monitor).
 */
import { NextRequest, NextResponse } from 'next/server'
import { requireCronSecret } from '@/lib/cron-auth'
import { runMonitor } from '@/lib/monitor/run'
import { runAsBackgroundDbWork } from '@/lib/supabase/db-egress-background'

export const dynamic = 'force-dynamic'
export const preferredRegion = 'lhr1'
export const maxDuration = 300

export async function POST(req: NextRequest) {
  const denied = requireCronSecret(req)
  if (denied) return denied
  return runAsBackgroundDbWork('monitor', async () => {
    try {
      const result = await runMonitor()
      console.info('[internal/monitor]', JSON.stringify(result))
      return NextResponse.json({ ok: true, ...result })
    } catch (err) {
      console.error('[internal/monitor]', err)
      return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : 'monitor failed' }, { status: 500 })
    }
  })
}
