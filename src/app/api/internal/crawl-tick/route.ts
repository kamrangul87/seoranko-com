/**
 * POST /api/internal/crawl-tick   { runId }
 * Auth: Authorization: Bearer $CRON_SECRET
 *
 * One lease-guarded crawl tick, run in its own function (300 s). Called by
 * the previous tick when work remains (immediate chaining), by the minute
 * heartbeat, and after a crawl starts. Responds at once:
 *   202 accepted — this invocation holds the lease and works in waitUntil
 *   409 lease_held — another tick is already running; nothing was done
 */

import { NextRequest, NextResponse } from 'next/server'
import { waitUntil } from '@vercel/functions'
import { requireCronSecret } from '@/lib/cron-auth'
import { claimTickLease, releaseTickLease } from '@/lib/run-heartbeat'
import { processCrawlTick } from '@/lib/fix-strategies/findings-ui/crawl/orchestrator'
import { getFindingsStore } from '@/lib/fix-strategies/findings-ui/crawl'
import {
  runLeasedCrawlTick,
  scheduleCrawlTick,
} from '@/lib/fix-strategies/findings-ui/crawl/tick-runner'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(req: NextRequest) {
  const denied = requireCronSecret(req)
  if (denied) return denied

  let runId = ''
  try {
    const body = (await req.json()) as { runId?: unknown }
    runId = typeof body.runId === 'string' ? body.runId.trim() : ''
  } catch {
    /* fall through */
  }
  if (!/^[0-9a-f-]{36}$/i.test(runId)) {
    return NextResponse.json({ error: 'runId (uuid) is required' }, { status: 400 })
  }

  // Claim here so the caller learns at once whether this tick will run.
  const claimed = await claimTickLease('crawl', runId)
  if (!claimed) {
    console.info('[crawl-tick] lease held — another tick is running; exiting', { runId })
    return NextResponse.json({ runId, skipped: true, reason: 'lease_held' }, { status: 409 })
  }

  waitUntil(
    runLeasedCrawlTick(runId, {
      // Lease already claimed above for this invocation.
      claim: async () => true,
      release: async (id) => {
        await releaseTickLease('crawl', id)
      },
      tick: (id) => processCrawlTick(id, { store: getFindingsStore() }),
      chain: (id) => scheduleCrawlTick(id),
    }).then((r) => {
      console.info('[crawl-tick] finished', r)
    }),
  )
  return NextResponse.json({ runId, accepted: true }, { status: 202 })
}
