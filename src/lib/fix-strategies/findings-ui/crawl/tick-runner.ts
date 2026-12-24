/**
 * Lease-guarded crawl tick + immediate chaining.
 *
 * Every crawl tick — chained self-call, heartbeat kick, browser drain — goes
 * through `tick_lease_until` (claim_run_tick, a compare-and-set in SQL), so
 * two ticks for the same run never overlap: the second one logs
 * `[crawl-tick] lease held` and exits without touching the run.
 *
 * When a tick ends with work remaining it immediately POSTs
 * /api/internal/crawl-tick (CRON_SECRET) for the next one, kept alive with
 * waitUntil. The pg_cron heartbeat stays as the safety net: if a chain link
 * is lost (deploy, kill, network), the next minute's heartbeat restarts it.
 */

import { waitUntil } from '@vercel/functions'
import { CRAWL_MAX_CHAINED_TICKS_PER_RUN } from './constants'

export type LeasedTickDeps = {
  claim(runId: string): Promise<boolean>
  release(runId: string): Promise<void>
  tick(runId: string): Promise<{
    done: boolean
    processedThisTick: number
    status: string
    /** No URL / phase / cursor progress: do not chain (backoff via next_tick_not_before). */
    noProgress?: boolean
    tickCount?: number
  }>
  /** Schedule the next tick (self-call). Optional: tests / no CRON_SECRET. */
  chain?(runId: string): void
  log?(line: string, detail: Record<string, unknown>): void
}

export type LeasedTickResult =
  | { outcome: 'lease_held'; runId: string }
  | {
      outcome: 'ticked'
      runId: string
      done: boolean
      status: string
      processedThisTick: number
      chained: boolean
      /** Why the chain stopped, when it did. */
      chainStopped?: 'no_progress' | 'chain_cap'
    }
  | { outcome: 'error'; runId: string; error: string }

export async function runLeasedCrawlTick(
  runId: string,
  deps: LeasedTickDeps,
): Promise<LeasedTickResult> {
  const log = deps.log ?? ((line, detail) => console.info(line, detail))
  const claimed = await deps.claim(runId)
  if (!claimed) {
    log('[crawl-tick] lease held — another tick is running; exiting', { runId })
    return { outcome: 'lease_held', runId }
  }
  log('[crawl-tick] lease claimed', { runId })
  let result: LeasedTickResult
  try {
    const t = await deps.tick(runId)
    result = {
      outcome: 'ticked',
      runId,
      done: t.done,
      status: t.status,
      processedThisTick: t.processedThisTick,
      chained: false,
    }
    if (!t.done && t.noProgress) result.chainStopped = 'no_progress'
    else if (!t.done && (t.tickCount ?? 0) >= CRAWL_MAX_CHAINED_TICKS_PER_RUN) {
      result.chainStopped = 'chain_cap'
    }
  } catch (err) {
    result = {
      outcome: 'error',
      runId,
      error: err instanceof Error ? err.message : String(err),
    }
    console.error('[crawl-tick] tick failed', { runId, error: result.error })
  } finally {
    try {
      await deps.release(runId)
    } catch {
      /* lease expires on its own */
    }
  }
  // Chain only after the lease is released, so the next tick can claim it.
  if (result.outcome === 'ticked' && !result.done && deps.chain) {
    if (result.chainStopped) {
      // No progress (backoff) or chain cap: leave it to the minute heartbeat,
      // which respects next_tick_not_before. Never re-chain a stuck tick.
      log('[crawl-tick] not chaining', { runId, reason: result.chainStopped })
    } else {
      deps.chain(runId)
      result.chained = true
      log('[crawl-tick] work remains — chained next tick', { runId })
    }
  }
  return result
}

/**
 * Base URL for self-calls. Deployment URLs (VERCEL_URL) sit behind Vercel
 * SSO protection on this project, so use them only with the automation
 * bypass secret; otherwise the production custom domain (the same host
 * pg_cron calls for the heartbeat).
 */
export function crawlTickBaseUrl(): string | null {
  if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim() && process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`
  }
  const prod = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim()
  if (prod && process.env.VERCEL_ENV === 'production') return `https://${prod.replace(/^https?:\/\//, '')}`
  const site = (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || '').trim()
  if (site) return site.replace(/\/$/, '')
  return process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null
}

/**
 * POST /api/internal/crawl-tick for `runId` and report what happened:
 * accepted (202), lease_held (409) or failed (anything else / network).
 */
export type CrawlTickRequestStatus =
  | 'accepted'
  | 'lease_held'
  /** Global concurrent-tick cap reached (429) — try again later. */
  | 'busy'
  /** Vercel loop detection (508): the chain stops; the heartbeat remains. */
  | 'loop_detected'
  | 'failed'

export async function requestCrawlTickStatus(
  runId: string,
): Promise<CrawlTickRequestStatus> {
  const base = crawlTickBaseUrl()
  const secret = process.env.CRON_SECRET?.trim()
  if (!base || !secret) return 'failed'
  const headers: Record<string, string> = {
    Authorization: `Bearer ${secret}`,
    'Content-Type': 'application/json',
  }
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim()
  if (bypass) headers['x-vercel-protection-bypass'] = bypass
  try {
    const res = await fetch(`${base}/api/internal/crawl-tick`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ runId }),
      signal: AbortSignal.timeout(15_000),
    })
    if (res.status === 202) return 'accepted'
    if (res.status === 409) return 'lease_held'
    if (res.status === 429) return 'busy'
    if (res.status === 508) {
      console.warn('[crawl-tick] 508 loop detected — chain stopped; heartbeat continues', { runId })
      return 'loop_detected'
    }
    console.warn('[crawl-tick] chain request rejected', { runId, status: res.status })
    return 'failed'
  } catch (err) {
    console.warn('[crawl-tick] chain request failed — heartbeat will resume', {
      runId,
      error: err instanceof Error ? err.message : String(err),
    })
    return 'failed'
  }
}

/** True when the route accepted the tick or another tick already holds the lease. */
export async function requestCrawlTick(runId: string): Promise<boolean> {
  const s = await requestCrawlTickStatus(runId)
  return s === 'accepted' || s === 'lease_held'
}

/** Fire-and-forget chain kept alive past the response with waitUntil. */
export function scheduleCrawlTick(runId: string): void {
  const p = requestCrawlTick(runId)
  // No-op outside a Vercel request context (tests, scripts): p still runs.
  waitUntil(p)
}

/**
 * Chain the next tick from the DATABASE (pg_net, request_crawl_tick), not by
 * an HTTP self-call: a self-call carries the caller's trace and Vercel's loop
 * detection answered 508 after a few hops (run 0f13283c, 24 Dec 09:39:29).
 * A pg_net request starts fresh, like the minute heartbeat. Falls back to the
 * HTTP call if the RPC is unavailable.
 */
export async function requestCrawlTickViaDb(
  runId: string,
  deps: {
    rpc?: (runId: string) => Promise<{ ok: boolean; error?: string }>
    httpFallback?: (runId: string) => Promise<boolean>
  } = {},
): Promise<'db' | 'http' | 'failed'> {
  const rpc =
    deps.rpc ??
    (async (id: string) => {
      const { createServiceRoleClient } = await import('@/lib/supabase/service-role')
      const { data, error } = await createServiceRoleClient().rpc('request_crawl_tick', { p_run_id: id })
      return { ok: !error && data != null, error: error?.message }
    })
  const r = await rpc(runId).catch((e: unknown) => ({ ok: false, error: String(e) }))
  if (r.ok) {
    console.info('[crawl-tick] chained via database (pg_net)', { runId })
    return 'db'
  }
  console.warn('[crawl-tick] database chain unavailable — HTTP fallback', { runId, error: r.error })
  const ok = await (deps.httpFallback ?? requestCrawlTick)(runId)
  return ok ? 'http' : 'failed'
}

/** Chained ticks: via the database (see requestCrawlTickViaDb). */
export function scheduleChainedCrawlTick(runId: string): void {
  waitUntil(requestCrawlTickViaDb(runId))
}
