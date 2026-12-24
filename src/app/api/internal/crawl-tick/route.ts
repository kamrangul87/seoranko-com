/**
 * POST /api/internal/crawl-tick   { runId }
 * Auth: Authorization: Bearer $CRON_SECRET
 *
 * One lease-guarded crawl tick, run in its own function (300 s). Called by
 * the previous tick when work remains (immediate chaining), by the minute
 * heartbeat, and after a crawl starts. Responds at once:
 *   202 accepted — this invocation holds the lease and works in waitUntil
 *   409 lease_held — another tick is already running (or backoff); nothing done
 *   429 global_cap — too many crawl ticks running across all runs; nothing done
 */

import { NextRequest, NextResponse } from 'next/server'
import { runAsBackgroundDbWork } from '@/lib/supabase/db-egress-background'
import { waitUntil } from '@vercel/functions'
import { requireCronSecret } from '@/lib/cron-auth'
import { claimCrawlTickCapped, releaseTickLease } from '@/lib/run-heartbeat'
import { processCrawlTick } from '@/lib/fix-strategies/findings-ui/crawl/orchestrator'
import { getFindingsStore } from '@/lib/fix-strategies/findings-ui/crawl'
import {
  runLeasedCrawlTick,
  scheduleChainedCrawlTick,
} from '@/lib/fix-strategies/findings-ui/crawl/tick-runner'

export const dynamic = 'force-dynamic'
/**
 * Run next to the database (Supabase eu-west-2, London). From bom1 / iad1
 * every round trip cost ~250 ms (24 Dec: Audit GET 1.0–1.6 s with 0 findings).
 */
export const preferredRegion = 'lhr1'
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

  // Claim here so the caller learns at once whether this tick will run:
  // one tick per run (lease + backoff) and a global cap across all runs.
  const claim = await claimCrawlTickCapped(runId)
  if (claim === 'global_cap') {
    console.info('[crawl-tick] global concurrent-tick cap reached; exiting', { runId })
    return NextResponse.json({ runId, skipped: true, reason: 'global_cap' }, { status: 429 })
  }
  if (claim !== 'claimed') {
    console.info('[crawl-tick] lease held (or backing off) — not ticking; exiting', { runId })
    return NextResponse.json({ runId, skipped: true, reason: 'lease_held' }, { status: 409 })
  }

  waitUntil(
    runLeasedCrawlTick(runId, {
      // Lease already claimed above for this invocation.
      claim: async () => true,
      release: async (id) => {
        await releaseTickLease('crawl', id)
      },
      tick: (id) =>
        runAsBackgroundDbWork('crawl-tick', () => processCrawlTick(id, { store: getFindingsStore() })),
      // Chained via the database (pg_net): no 508 loop detection.
      chain: (id) => scheduleChainedCrawlTick(id),
    }).then((r) => {
      console.info('[crawl-tick] finished', r)
    }),
  )
  return NextResponse.json({ runId, accepted: true }, { status: 202 })
}
