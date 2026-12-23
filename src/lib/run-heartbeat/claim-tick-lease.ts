/**
 * CAS tick lease shared by heartbeat and the crawl API so browser drain and
 * pg_cron never run processCrawlTick concurrently on the same run.
 */

import { createServiceRoleClient } from '@/lib/supabase/service-role'
import {
  CRAWL_TICK_LEASE_MS,
  tickLeaseMsForKind,
  type RunKind,
} from './heartbeat'

export async function claimTickLease(
  kind: RunKind,
  id: string,
  leaseMs?: number,
): Promise<boolean> {
  const ms = leaseMs ?? tickLeaseMsForKind(kind)
  const leaseUntilIso = new Date(Date.now() + ms).toISOString()
  const sb = createServiceRoleClient()
  const { data, error } = await sb.rpc('claim_run_tick', {
    p_kind: kind,
    p_id: id,
    p_lease_until: leaseUntilIso,
  })
  if (error) {
    console.error('[heartbeat] claimTickLease', kind, id, error.message)
    return false
  }
  return data === true
}

export { CRAWL_TICK_LEASE_MS }
export { releaseTickLease } from './release-tick-lease'

export type CrawlClaim = 'claimed' | 'lease_held' | 'global_cap'

/**
 * Crawl tick claim with database protection: one tick per run (lease, and
 * not before next_tick_not_before) AND at most CRAWL_MAX_CONCURRENT_TICKS
 * crawl ticks across all runs (claim_crawl_tick_capped, advisory-locked).
 */
export async function claimCrawlTickCapped(id: string): Promise<CrawlClaim> {
  const { CRAWL_MAX_CONCURRENT_TICKS } = await import(
    '@/lib/fix-strategies/findings-ui/crawl/constants'
  )
  const leaseUntilIso = new Date(Date.now() + CRAWL_TICK_LEASE_MS).toISOString()
  const sb = createServiceRoleClient()
  const { data, error } = await sb.rpc('claim_crawl_tick_capped', {
    p_id: id,
    p_lease_until: leaseUntilIso,
    p_max: CRAWL_MAX_CONCURRENT_TICKS,
  })
  if (error) {
    console.error('[heartbeat] claimCrawlTickCapped', id, error.message)
    return 'lease_held'
  }
  return data === 'claimed' || data === 'global_cap' ? data : 'lease_held'
}
