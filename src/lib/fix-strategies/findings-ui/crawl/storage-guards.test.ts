/**
 * Supabase FREE plan: 500 MB database, 5 GB egress / month. Past 500 MB the
 * DB goes read-only and the whole app stops.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  CRAWL_PEAK_BYTES_PER_PAGE,
  DB_LIMIT_BYTES,
  STORAGE_LIMIT_MESSAGE,
  StorageLimitError,
  assertCrawlFitsStorage,
  checkStorageGuard,
} from './storage-budget'
import { DB_RESPONSE_WARN_BYTES, meterDbResponse } from '@/lib/supabase/db-egress'
import { runAsBackgroundDbWork } from '@/lib/supabase/db-egress-background'
import { requestCrawlTickViaDb } from './tick-runner'
import { crawlStartErrorFor } from './crawl-progress-ui'

const MB = 1024 * 1024
const statusAt = (dbBytes: number) => async () => ({
  dbBytes,
  limitBytes: DB_LIMIT_BYTES,
  pct: Math.round((1000 * dbBytes) / DB_LIMIT_BYTES) / 10,
})

describe('crawl size budget', () => {
  it('refuses a crawl that would take the DB past 80 % of 500 MB, with the message, and starts the cleanup', async () => {
    const cleanup = vi.fn(async () => ({}))
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    // 300 MB used + 2,000 pages × 120 KB = 540 MB > 400 MB.
    await expect(assertCrawlFitsStorage(2_000, { status: statusAt(300 * MB), cleanup })).rejects.toBeInstanceOf(
      StorageLimitError,
    )
    await expect(assertCrawlFitsStorage(2_000, { status: statusAt(300 * MB), cleanup })).rejects.toThrow(
      'Storage limit reached: older crawl data is being cleaned up, try again shortly',
    )
    expect(cleanup).toHaveBeenCalledWith('crawl_start_refused')
    err.mockRestore()
  })

  it('allows a crawl that fits', async () => {
    const cleanup = vi.fn(async () => ({}))
    const r = await assertCrawlFitsStorage(167, { status: statusAt(120 * MB), cleanup })
    expect(r).toEqual({ dbBytes: 120 * MB, projectedBytes: 120 * MB + 167 * CRAWL_PEAK_BYTES_PER_PAGE })
    expect(cleanup).not.toHaveBeenCalled()
  })

  it('the page shows the storage message as-is', () => {
    expect(crawlStartErrorFor(507, { error: STORAGE_LIMIT_MESSAGE, code: 'STORAGE_LIMIT' }).message).toBe(
      STORAGE_LIMIT_MESSAGE,
    )
  })
})

describe('70 % guard', () => {
  it('logs an error and sends it to Sentry above 70 %', async () => {
    const capture = vi.fn()
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await checkStorageGuard({ status: statusAt(360 * MB) }, capture)
    expect(capture).toHaveBeenCalledWith(expect.stringMatching(/^Database at 72% of the 500 MB free-plan limit$/), expect.any(Object))
    expect(err).toHaveBeenCalled()
    err.mockRestore()
  })

  it('stays quiet below 70 %', async () => {
    const capture = vi.fn()
    await checkStorageGuard({ status: statusAt(200 * MB) }, capture)
    expect(capture).not.toHaveBeenCalled()
  })
})

describe('egress: no request path returns more than 1 MB from the DB', () => {
  const big = () =>
    new Response(new ReadableStream({
      start(c) {
        for (let i = 0; i < 3; i++) c.enqueue(new Uint8Array(600_000))
        c.close()
      },
    }))

  it('a response over 1 MB on a request path logs a warning with the path (no ids)', async () => {
    const warn = vi.fn()
    const res = meterDbResponse(big(), 'https://db.example.test/rest/v1/fix_strategies_crawl_runs?select=*&id=eq.secret', warn)
    expect((await res.arrayBuffer()).byteLength).toBe(1_800_000)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toEqual({
      path: '/rest/v1/fix_strategies_crawl_runs?select=*',
      bytes: expect.any(Number),
      limit: DB_RESPONSE_WARN_BYTES,
    })
  })

  it('background work (crawl ticks, heartbeat, cron) is exempt', async () => {
    const warn = vi.fn()
    await runAsBackgroundDbWork('crawl-tick', async () => {
      const res = meterDbResponse(big(), 'https://db.example.test/rest/v1/x', warn)
      await res.arrayBuffer()
    })
    expect(warn).not.toHaveBeenCalled()
  })

  it('a small response passes untouched', async () => {
    const warn = vi.fn()
    const res = meterDbResponse(new Response('[]'), 'https://db.example.test/rest/v1/x', warn)
    expect(await res.text()).toBe('[]')
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('chained ticks go through the database (no 508)', () => {
  it('uses request_crawl_tick (pg_net) when available', async () => {
    const http = vi.fn(async () => true)
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    expect(await requestCrawlTickViaDb('r', { rpc: async () => ({ ok: true }), httpFallback: http })).toBe('db')
    expect(http).not.toHaveBeenCalled()
    info.mockRestore()
  })

  it('falls back to the HTTP call if the RPC fails', async () => {
    const http = vi.fn(async () => true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(
      await requestCrawlTickViaDb('r', { rpc: async () => ({ ok: false, error: 'missing' }), httpFallback: http }),
    ).toBe('http')
    warn.mockRestore()
  })
})
