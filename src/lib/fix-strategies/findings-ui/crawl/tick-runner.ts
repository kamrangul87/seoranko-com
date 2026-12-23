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

export type LeasedTickDeps = {
  claim(runId: string): Promise<boolean>
  release(runId: string): Promise<void>
  tick(runId: string): Promise<{ done: boolean; processedThisTick: number; status: string }>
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
    deps.chain(runId)
    result.chained = true
    log('[crawl-tick] work remains — chained next tick', { runId })
  }
  return result
}

/** Base URL for self-calls: this deployment first, then the public site. */
export function crawlTickBaseUrl(): string | null {
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`
  const site = process.env.NEXT_PUBLIC_SITE_URL?.trim()
  return site ? site.replace(/\/$/, '') : null
}

/**
 * POST /api/internal/crawl-tick for `runId`. Resolves to true when the route
 * accepted the tick (202) or another tick already holds the lease (409).
 */
export async function requestCrawlTick(runId: string): Promise<boolean> {
  const base = crawlTickBaseUrl()
  const secret = process.env.CRON_SECRET?.trim()
  if (!base || !secret) return false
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
    return res.status === 202 || res.status === 409
  } catch (err) {
    console.warn('[crawl-tick] chain request failed — heartbeat will resume', {
      runId,
      error: err instanceof Error ? err.message : String(err),
    })
    return false
  }
}

/** Fire-and-forget chain kept alive past the response with waitUntil. */
export function scheduleCrawlTick(runId: string): void {
  const p = requestCrawlTick(runId)
  // No-op outside a Vercel request context (tests, scripts): p still runs.
  waitUntil(p)
}
