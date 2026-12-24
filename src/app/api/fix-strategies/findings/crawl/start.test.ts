/**
 * 24 Dec: "Run crawl" for minsofurniture.co.uk created no run. The browser was
 * signed out (POST /auth/v1/logout 23 Dec 10:20:23 UTC, no sign-in since), so
 * the start answered 401 — and the page wiped that message, so it looked like
 * a no-op. These tests pin: no runs → status read succeeds and Run crawl is
 * enabled; start → a run row exists; every refusal is logged and shown.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createMemoryFindingsStore,
  resetMemoryFindingsStore,
  useMemoryFindingsStore,
} from '@/lib/fix-strategies/findings-ui/crawl'
import {
  canStartCrawl,
  crawlStartErrorFor,
  crawlStatusStateFor,
} from '@/lib/fix-strategies/findings-ui/crawl/crawl-progress-ui'

const auth = vi.hoisted(() => ({ user: { id: 'owner-1', email: 'owner@example.test' } as { id: string; email: string } | null }))
const SITE = { id: 'site-m', domain: 'shop.example.test', brand: '' }
/** The store instance the routes use (so spies see their calls). */
const storeRef = vi.hoisted(() => ({ store: null as unknown }))

vi.mock('next/headers', () => ({ cookies: () => ({ get: () => undefined }) }))
vi.mock('@/lib/supabase/ssr-client', () => ({
  createSupabaseSsrClient: () => ({
    auth: { getUser: async () => ({ data: { user: auth.user } }) },
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: SITE, error: null }),
      }
      return q
    },
  }),
}))
vi.mock('@/lib/fix-strategies/findings-ui/crawl', async (orig) => {
  const real = await orig<typeof import('@/lib/fix-strategies/findings-ui/crawl')>()
  return {
    ...real,
    getFindingsStore: () => storeRef.store ?? real.createMemoryFindingsStore(),
    // Discovery hits the network; a started run is what matters here.
    startCrawlRun: async (input: { siteId: string | null; userId: string; origin: string; store: ReturnType<typeof real.createMemoryFindingsStore> }) => {
      const run = await input.store.createRun({ siteId: input.siteId, userId: input.userId, origin: input.origin })
      await input.store.enqueueUrls(run.id, [`${input.origin}/`])
      await input.store.updateRun(run.id, { status: 'queued', urlsDiscovered: 1, urlsFound: 1 })
      return { runId: run.id, urlsDiscovered: 1, urlsFound: 1 }
    },
  }
})
vi.mock('@/lib/fix-strategies/findings-ui/crawl/rate-limit', async (orig) => ({
  ...(await orig<typeof import('@/lib/fix-strategies/findings-ui/crawl/rate-limit')>()),
  reserveCrawlStart: async () => ({ allowed: true, blockedReason: null, count: 1 }),
  releaseCrawlStart: async () => undefined,
}))
vi.mock('@/lib/stripe/entitlements', async (orig) => ({
  ...(await orig<typeof import('@/lib/stripe/entitlements')>()),
  planLimitsForUser: async () => ({ crawlRunsPerDay: 5, crawlPagesPerRun: 500, planLabel: 'Test', planId: 'test' }),
}))
vi.mock('@/lib/fix-strategies/findings-ui/crawl/tick-runner', () => ({ scheduleCrawlTick: () => undefined }))
vi.mock('@/lib/run-heartbeat', () => ({ releaseTickLease: async () => undefined }))
vi.mock('@/lib/fix-strategies/findings-ui/fix-run/failure-learning', () => ({
  loadPausedFixTypeSet: async () => new Set<string>(),
  fixTypeKey: (t: string, v: string) => `${t}:${v}`,
}))

import { POST } from './route'
import { GET } from '../route'

const post = (body: unknown) =>
  POST(new Request('http://localhost/api/fix-strategies/findings/crawl', { method: 'POST', body: JSON.stringify(body) }))

describe('starting a crawl from the Audit page', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    auth.user = { id: 'owner-1', email: 'owner@example.test' }
  })

  it('no crawl has ever run → the status read succeeds and Run crawl is enabled', async () => {
    const res = await GET(new Request(`http://localhost/api/fix-strategies/findings?siteId=${SITE.id}`))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { crawl: unknown }
    expect(body.crawl).toBeNull()
    const statusState = crawlStatusStateFor(res.status)
    expect(statusState).toBe('ok')
    expect(canStartCrawl({ statusState, crawlStatus: null, crawling: false, hasTarget: true })).toBe(true)
  })

  it('start → a run row exists for the site, and a line is logged', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const res = await post({ siteId: SITE.id, action: 'start' })
    expect(res.status).toBe(200)
    const { runId } = (await res.json()) as { runId: string }
    const runs = await createMemoryFindingsStore().listRunsForSite(SITE.id)
    expect(runs.map((r) => r.id)).toEqual([runId])
    expect(runs[0]!.status).toBe('queued')
    expect(info).toHaveBeenCalledWith('[crawl-start] started', expect.objectContaining({ siteId: SITE.id, runId }))
    info.mockRestore()
  })

  it('signed out → 401 with a message the page shows, and a logged refusal (never a silent no-op)', async () => {
    auth.user = null
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const res = await post({ siteId: SITE.id, action: 'start' })
    expect(res.status).toBe(401)
    const body = (await res.json()) as { error: string; code: string }
    expect(crawlStartErrorFor(res.status, body)).toEqual({
      kind: 'expired',
      message: 'Your session expired: sign in again',
    })
    expect(warn).toHaveBeenCalledWith('[crawl-start] refused', expect.objectContaining({ status: 401, code: 'UNAUTHORIZED' }))
    expect(await createMemoryFindingsStore().listRunsForSite(SITE.id)).toEqual([])
    warn.mockRestore()
  })

  it('a crawl already active → 409 with the active run, shown and logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const first = (await (await post({ siteId: SITE.id, action: 'start' })).json()) as { runId: string }
    const res = await post({ siteId: SITE.id, action: 'start' })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: string; code: string; runId: string }
    expect(body.runId).toBe(first.runId)
    expect(crawlStartErrorFor(409, body).message).toBe('A crawl is already running: cancel it to start again.')
    expect(warn).toHaveBeenCalledWith('[crawl-start] refused', expect.objectContaining({ status: 409, activeRunId: first.runId }))
    warn.mockRestore()
  })

  it('Audit GET with 300 runs carrying large JSON answers in < 1 s and never reads run history', async () => {
    const store = createMemoryFindingsStore()
    const bigGraph = { nodes: Array.from({ length: 20_000 }, (_, i) => ({ url: `https://shop.example.test/p/${i}`, inbound: i })) }
    for (let i = 0; i < 300; i++) {
      const r = await store.createRun({ siteId: SITE.id, userId: 'owner-1', origin: 'https://shop.example.test' })
      await store.updateRun(r.id, {
        status: i % 3 === 0 ? 'complete' : 'failed',
        linkGraph: bigGraph,
        sitemapInspection: { locs: bigGraph.nodes.map((n) => n.url) },
        coverageNotes: Array.from({ length: 200 }, (_, k) => ({ code: 'fetch_failure' as const, detail: `note ${k}` })),
        finishedAt: new Date().toISOString(),
      })
    }
    storeRef.store = store
    const history = vi.spyOn(store, 'listRunsForSite')
    const audit = vi.spyOn(store, 'latestRunsForAudit')
    const active = vi.spyOn(store, 'listActiveRuns')
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const started = performance.now()
    const res = await GET(new Request(`http://localhost/api/fix-strategies/findings?siteId=${SITE.id}`))
    const ms = performance.now() - started
    expect(res.status).toBe(200)
    expect(ms).toBeLessThan(1000)
    const body = (await res.json()) as { crawl: { runId: string } | null }
    expect(body.crawl?.runId).toBeTruthy()
    expect(history).not.toHaveBeenCalled()
    expect(audit).toHaveBeenCalledTimes(1)
    expect(active).toHaveBeenCalledTimes(1)
    storeRef.store = null
    expect(info).toHaveBeenCalledWith('[findings-get] timing', expect.objectContaining({ scope: 'site', totalMs: expect.any(Number) }))
    info.mockRestore()
  })

  it('a server error while starting → 500 with the reason, never an empty page', () => {
    expect(crawlStartErrorFor(500, { error: 'The crawl could not be started: db down' }).message).toMatch(/could not be started/)
    expect(crawlStartErrorFor(502, {}).message).toBe('The crawl could not be started (HTTP 502). Try again.')
    expect(crawlStartErrorFor(null, null).kind).toBe('error')
  })
})
