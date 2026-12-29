/**
 * Database size budget — Supabase FREE plan (500 MB). Past the limit the DB
 * goes read-only and the whole app stops, so:
 *   - a crawl that would take the DB past 80 % is refused before it stores a
 *     page, and the cleanup is started;
 *   - above 70 % an error is logged and sent to Sentry (heartbeat).
 */
import * as Sentry from '@sentry/nextjs'

export const DB_LIMIT_BYTES = 500 * 1024 * 1024
export const CRAWL_START_MAX_DB_FRACTION = 0.8
export const DB_ALERT_FRACTION = 0.7

/**
 * Peak stored bytes per page WHILE a crawl runs (compacted page HTML ~45 KB
 * TOAST-compressed + job row + emits + link edges + indexes). Measured on
 * minsofurniture.co.uk run 0f13283c and rounded up; HTML is cleared at finish.
 */
export const CRAWL_PEAK_BYTES_PER_PAGE = 120_000

export const STORAGE_LIMIT_MESSAGE =
  'Storage limit reached: older crawl data is being cleaned up, try again shortly'

export class StorageLimitError extends Error {
  constructor(readonly projectedBytes: number, readonly dbBytes: number) {
    super(STORAGE_LIMIT_MESSAGE)
    this.name = 'StorageLimitError'
  }
}

export type StorageStatus = {
  dbBytes: number
  limitBytes: number
  pct: number
  /** The site monitor's tables, part of dbBytes. */
  monitorBytes?: number
}

export type StorageDeps = {
  status: () => Promise<StorageStatus>
  cleanup: (trigger: string) => Promise<unknown>
}

export function supabaseStorageDeps(): StorageDeps {
  return {
    async status() {
      const { createServiceRoleClient } = await import('@/lib/supabase/service-role')
      const { data, error } = await createServiceRoleClient().rpc('crawl_storage_status')
      if (error) throw new Error(`crawl_storage_status: ${error.message}`)
      const d = data as { db_bytes: number; limit_bytes: number; pct: number; monitor_bytes?: number }
      return {
        dbBytes: Number(d.db_bytes),
        limitBytes: Number(d.limit_bytes),
        pct: Number(d.pct),
        monitorBytes: Number(d.monitor_bytes ?? 0),
      }
    },
    async cleanup(trigger) {
      const { createServiceRoleClient } = await import('@/lib/supabase/service-role')
      // Short budget: runs under the 8 s statement timeout of API requests.
      const { data, error } = await createServiceRoleClient().rpc('crawl_storage_cleanup', {
        p_time_budget_ms: 5000,
        p_batch: 200,
        p_trigger: trigger,
      })
      if (error) throw new Error(`crawl_storage_cleanup: ${error.message}`)
      return data
    },
  }
}

export function projectedCrawlBytes(pages: number): number {
  return Math.max(0, pages) * CRAWL_PEAK_BYTES_PER_PAGE
}

/**
 * Throws StorageLimitError (and starts the cleanup) when this crawl could
 * take the DB past 80 % of 500 MB. A status read failure never blocks a crawl
 * silently: it is logged, and the crawl is allowed (the 70 % guard still runs).
 */
export async function assertCrawlFitsStorage(
  pages: number,
  deps: StorageDeps = supabaseStorageDeps(),
): Promise<{ dbBytes: number; projectedBytes: number } | null> {
  let status: StorageStatus
  try {
    status = await deps.status()
  } catch (err) {
    console.error('[storage] status read failed — crawl allowed', {
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
  const projectedBytes = status.dbBytes + projectedCrawlBytes(pages)
  if (projectedBytes > CRAWL_START_MAX_DB_FRACTION * status.limitBytes) {
    console.error('[storage] crawl refused: would exceed 80 % of the DB limit', {
      dbBytes: status.dbBytes,
      pages,
      projectedBytes,
      limitBytes: status.limitBytes,
    })
    void deps.cleanup('crawl_start_refused').catch((e: unknown) =>
      console.error('[storage] cleanup after refusal failed', { error: String(e) }),
    )
    throw new StorageLimitError(projectedBytes, status.dbBytes)
  }
  return { dbBytes: status.dbBytes, projectedBytes }
}

/** Heartbeat guard: above 70 % → error log + Sentry. */
export async function checkStorageGuard(
  deps: Pick<StorageDeps, 'status'> = supabaseStorageDeps(),
  capture: (msg: string, extra: Record<string, unknown>) => void = (msg, extra) =>
    Sentry.captureMessage(msg, { level: 'error', fingerprint: ['db-storage-over-70pct'], extra }),
): Promise<StorageStatus | null> {
  try {
    const s = await deps.status()
    if (s.dbBytes > DB_ALERT_FRACTION * s.limitBytes) {
      const msg = `Database at ${s.pct}% of the ${Math.round(s.limitBytes / 1048576)} MB free-plan limit`
      console.error('[storage] ' + msg, s)
      capture(msg, s)
    }
    return s
  } catch (err) {
    console.error('[storage] guard status read failed', { error: err instanceof Error ? err.message : String(err) })
    return null
  }
}
