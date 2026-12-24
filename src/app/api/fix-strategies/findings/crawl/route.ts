import { NextResponse } from 'next/server'
import { createSupabaseSsrClient } from '@/lib/supabase/ssr-client'
import { cookies } from 'next/headers'
import {
  CRAWL_URL_CHUNK_SIZE,
  startCrawlRun,
  failAbandonedCrawlRuns,
  getFindingsStore,
} from '@/lib/fix-strategies/findings-ui/crawl'
import { normalizePublicOrigin } from '@/lib/fix-strategies/findings-ui/crawl/normalize-public-origin'
import {
  reserveCrawlStart,
  releaseCrawlStart,
} from '@/lib/fix-strategies/findings-ui/crawl/rate-limit'
import { planLimitsForUser } from '@/lib/stripe/entitlements'
import type { PlanLimits } from '@/lib/stripe/plan-limits'
import { releaseTickLease } from '@/lib/run-heartbeat'
import { crawlPollStatus } from '@/lib/fix-strategies/findings-ui/crawl/poll-status'
import {
  StorageLimitError,
  assertCrawlFitsStorage,
} from '@/lib/fix-strategies/findings-ui/crawl/storage-budget'
import {
  ACTIVE_CRAWL_MESSAGE,
  findActiveCrawlRun,
} from '@/lib/fix-strategies/findings-ui/crawl/active-crawl'
import { scheduleCrawlTick } from '@/lib/fix-strategies/findings-ui/crawl/tick-runner'
import {
  cancelCrawlRun,
  keepCancelledRunResults,
} from '@/lib/fix-strategies/findings-ui/crawl/cancel-crawl'
import { waitUntil } from '@vercel/functions'
import type { FindingsStore } from '@/lib/fix-strategies/findings-ui/crawl/store'

export const dynamic = 'force-dynamic'
/**
 * Run next to the database (Supabase eu-west-2, London). From bom1 / iad1
 * every round trip cost ~250 ms (24 Dec: Audit GET 1.0–1.6 s with 0 findings).
 */
export const preferredRegion = 'lhr1'
/** Hobby Fluid Compute ceiling is 300s; whole-site finalize needs ~2min on small sites. */
export const maxDuration = 300

function authClient() {
  const cookieStore = cookies()
  return createSupabaseSsrClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return cookieStore.get(name)?.value
        },
      },
    },
  )
}

/**
 * One plan-limit lookup per crawl start (daily starts + page cap). If the
 * plan cannot be resolved (unknown Stripe price, Stripe unreachable) the crawl
 * is not started: guessing a tier would over- or under-serve a paying user.
 * The cause is already logged by planLimitsForUser / getPlanLimits.
 */
async function resolvePlanLimits(user: { id: string; email?: string | null }): Promise<PlanLimits | NextResponse> {
  try {
    return await planLimitsForUser({ userId: user.id, email: user.email })
  } catch {
    return NextResponse.json(
      {
        error: 'We could not confirm your plan, so this crawl was not started. Please try again shortly.',
        code: 'PLAN_UNRESOLVED',
      },
      { status: 503 },
    )
  }
}


/** Owner-only cancel (ownership of the run/site is checked by the caller). */
async function handleCancel(store: FindingsStore, runId: string, userId: string) {
  const r = await cancelCrawlRun({
    store,
    runId,
    userId,
    releaseLease: (id) => releaseTickLease('crawl', id),
  })
  if (!r.ok) {
    const status = r.reason === 'not_active' ? 409 : 404
    return NextResponse.json({ error: r.reason === 'not_active' ? 'This crawl is not running' : 'Run not found', reason: r.reason }, { status })
  }
  // Keep what was already checked (findings upsert, no resolution).
  waitUntil(
    keepCancelledRunResults(store, runId).catch((err) =>
      console.warn('[crawl-cancel] keep results failed', { runId, error: String(err) }),
    ),
  )
  return NextResponse.json({
    runId,
    status: 'cancelled',
    attempted: r.attempted,
    discovered: r.discovered,
    label: r.run.partialReason,
  })
}

/**
 * POST /api/fix-strategies/findings/crawl
 *
 * Connected: { siteId, action: 'start' | 'tick', runId? }
 * Detect-only: { mode: 'detect', url, action: 'start' | 'tick', runId? }
 *   — public URL, no connected_sites row, no repo, no stored site credentials.
 */
type CrawlPostBody = {
  siteId?: string
  mode?: 'detect' | 'connected'
  url?: string
  action?: 'start' | 'tick' | 'cancel'
  runId?: string
  maxUrls?: number
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as CrawlPostBody
  if (body.action !== 'start') return handlePost(body)
  // A crawl start never fails silently: every outcome is logged here and the
  // page shows the error (2026-12-24: a signed-out start returned 401 and the
  // page wiped the message, so it looked like a no-op).
  const target = body.mode === 'detect' ? { mode: 'detect', url: body.url } : { siteId: body.siteId }
  let res: Response
  try {
    res = await handlePost(body)
  } catch (err) {
    if (err instanceof StorageLimitError) {
      console.warn('[crawl-start] refused', { ...target, status: 507, code: 'STORAGE_LIMIT', error: err.message })
      return NextResponse.json({ error: err.message, code: 'STORAGE_LIMIT' }, { status: 507 })
    }
    const detail = err instanceof Error ? err.message : String(err)
    console.error('[crawl-start] failed', { ...target, status: 500, error: detail })
    return NextResponse.json(
      { error: `The crawl could not be started: ${detail}`, code: 'CRAWL_START_FAILED' },
      { status: 500 },
    )
  }
  const info = (await res.clone().json().catch(() => ({}))) as {
    runId?: string
    error?: string
    code?: string
  }
  if (res.ok && info.runId) {
    console.info('[crawl-start] started', { ...target, runId: info.runId })
  } else {
    console.warn('[crawl-start] refused', {
      ...target,
      status: res.status,
      code: info.code ?? null,
      error: info.error ?? null,
      activeRunId: info.code === 'CRAWL_ACTIVE' ? info.runId : undefined,
    })
  }
  return res
}

async function handlePost(body: CrawlPostBody): Promise<Response> {
  const supabase = authClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json(
      { error: 'Your session expired: sign in again', code: 'UNAUTHORIZED' },
      { status: 401 },
    )
  }

  const detectOnly = body.mode === 'detect'
  const store = getFindingsStore()

  if (detectOnly) {
    if (body.action === 'start') {
      const origin = normalizePublicOrigin(body.url ?? '')
      if (!origin) {
        return NextResponse.json(
          { error: 'A valid public URL is required for detect-only mode' },
          { status: 400 },
        )
      }
      const limits = await resolvePlanLimits(user)
      if (limits instanceof NextResponse) return limits
      const dailyLimit = limits.crawlRunsPerDay
      const reservation = await reserveCrawlStart(user.id, dailyLimit)
      if (!reservation.allowed) {
        return NextResponse.json(
          { error: reservation.blockedReason, code: 'CRAWL_QUOTA' },
          { status: 429 },
        )
      }
      // Plan page cap is authoritative; optional body.maxUrls may only lower it (tests).
      const maxUrls =
        typeof body.maxUrls === 'number' && body.maxUrls > 0
          ? Math.min(body.maxUrls, limits.crawlPagesPerRun)
          : limits.crawlPagesPerRun
      let runId: string, urlsDiscovered: number, urlsFound: number
      try {
        // Active runs only (bounded, light) — never the run history.
        const scope = { userId: user.id, detectOrigin: origin }
        await failAbandonedCrawlRuns(store, await store.listActiveRuns(scope))
        const active = findActiveCrawlRun(await store.listActiveRuns(scope))
        if (active) {
          await releaseCrawlStart(user.id)
          return NextResponse.json(
            { error: ACTIVE_CRAWL_MESSAGE, code: 'CRAWL_ACTIVE', runId: active.id },
            { status: 409 },
          )
        }
        ;({ runId, urlsDiscovered, urlsFound } = await startCrawlRun({
          siteId: null,
          userId: user.id,
          origin,
          detectOnly: true,
          store,
          maxUrls,
          planPageLimit: { planLabel: limits.planLabel },
          storageCheck: (pages) => assertCrawlFitsStorage(pages),
        }))
      } catch (err) {
        await releaseCrawlStart(user.id)
        throw err
      }
      // Server-driven: the first tick starts now; each tick chains the next.
      scheduleCrawlTick(runId)
      return NextResponse.json({
        runId,
        urlsDiscovered,
        urlsFound,
        pageLimit: limits.crawlPagesPerRun,
        planLabel: limits.planLabel,
        chunkSize: CRAWL_URL_CHUNK_SIZE,
        status: 'queued',
        origin,
        detectOnly: true,
      })
    }

    if (body.action === 'cancel') {
      if (!body.runId) {
        return NextResponse.json({ error: 'runId is required for cancel' }, { status: 400 })
      }
      const run = await store.getRun(body.runId)
      if (!run || run.userId !== user.id || !run.detectOnly) {
        return NextResponse.json({ error: 'Run not found' }, { status: 404 })
      }
      return handleCancel(store, body.runId, user.id)
    }

    if (body.action === 'tick') {
      if (!body.runId) {
        return NextResponse.json(
          { error: 'runId is required for tick' },
          { status: 400 },
        )
      }
      const run = await store.getRun(body.runId)
      if (
        !run ||
        run.userId !== user.id ||
        !run.detectOnly
      ) {
        return NextResponse.json({ error: 'Run not found' }, { status: 404 })
      }
      // Read-only poll: never runs or triggers a tick.
      const polled = await crawlPollStatus(store, body.runId)
      return NextResponse.json({ ...polled, detectOnly: true, origin: run.origin })
    }

    return NextResponse.json(
      { error: "action must be 'start', 'tick' or 'cancel'" },
      { status: 400 },
    )
  }

  const siteId = body.siteId
  if (!siteId) {
    return NextResponse.json({ error: 'siteId is required' }, { status: 400 })
  }

  const { data: site, error: siteErr } = await supabase
    .from('connected_sites')
    .select('id, domain, brand')
    .eq('id', siteId)
    .eq('user_id', user.id)
    .maybeSingle()

  if (siteErr || !site) {
    return NextResponse.json({ error: 'Site not found' }, { status: 404 })
  }

  const origin = `https://${String(site.domain).replace(/^www\./, '')}`

  if (body.action === 'start') {
    const limits = await resolvePlanLimits(user)
    if (limits instanceof NextResponse) return limits
    const dailyLimit = limits.crawlRunsPerDay
    const reservation = await reserveCrawlStart(user.id, dailyLimit)
    if (!reservation.allowed) {
      return NextResponse.json(
        { error: reservation.blockedReason, code: 'CRAWL_QUOTA' },
        { status: 429 },
      )
    }
    const maxUrls =
      typeof body.maxUrls === 'number' && body.maxUrls > 0
        ? Math.min(body.maxUrls, limits.crawlPagesPerRun)
        : limits.crawlPagesPerRun
    let runId: string, urlsDiscovered: number, urlsFound: number
    try {
      await failAbandonedCrawlRuns(store, await store.listActiveRuns({ siteId }))
      const active = findActiveCrawlRun(await store.listActiveRuns({ siteId }))
      if (active) {
        await releaseCrawlStart(user.id)
        return NextResponse.json(
          { error: ACTIVE_CRAWL_MESSAGE, code: 'CRAWL_ACTIVE', runId: active.id },
          { status: 409 },
        )
      }
      ;({ runId, urlsDiscovered, urlsFound } = await startCrawlRun({
        siteId,
        userId: user.id,
        origin,
        store,
        maxUrls,
        planPageLimit: { planLabel: limits.planLabel },
        storageCheck: (pages) => assertCrawlFitsStorage(pages),
      }))
    } catch (err) {
      await releaseCrawlStart(user.id)
      throw err
    }
    // Server-driven: the first tick starts now; each tick chains the next.
    scheduleCrawlTick(runId)
    return NextResponse.json({
      runId,
      urlsDiscovered,
      urlsFound,
      pageLimit: limits.crawlPagesPerRun,
      planLabel: limits.planLabel,
      chunkSize: CRAWL_URL_CHUNK_SIZE,
      status: 'queued',
      origin,
      detectOnly: false,
    })
  }

  if (body.action === 'cancel') {
    if (!body.runId) {
      return NextResponse.json({ error: 'runId is required for cancel' }, { status: 400 })
    }
    // Site owner only: the site row was loaded with user_id = this user above,
    // and the run must belong to that site and user.
    const run = await store.getRun(body.runId)
    if (!run || run.userId !== user.id || run.siteId !== siteId) {
      return NextResponse.json({ error: 'Run not found' }, { status: 404 })
    }
    return handleCancel(store, body.runId, user.id)
  }

  if (body.action === 'tick') {
    if (!body.runId) {
      return NextResponse.json({ error: 'runId is required for tick' }, { status: 400 })
    }
    const run = await store.getRun(body.runId)
    if (!run || run.userId !== user.id || run.siteId !== siteId) {
      return NextResponse.json({ error: 'Run not found' }, { status: 404 })
    }
    // Read-only poll: never runs or triggers a tick.
    return NextResponse.json(await crawlPollStatus(store, body.runId))
  }

  return NextResponse.json(
    { error: "action must be 'start', 'tick' or 'cancel'" },
    { status: 400 },
  )
}

/**
 * GET /api/fix-strategies/findings/crawl?siteId=&runId=
 * Detect-only: ?detectOrigin=&runId=
 */
export async function GET(request: Request) {
  const supabase = authClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId')
  const detectOriginRaw = url.searchParams.get('detectOrigin')
  const runId = url.searchParams.get('runId')
  const store = getFindingsStore()

  if (detectOriginRaw || (runId && !siteId)) {
    if (runId) {
      const run = await store.getRun(runId)
      if (!run || run.userId !== user.id || !run.detectOnly) {
        return NextResponse.json({ error: 'Run not found' }, { status: 404 })
      }
      return NextResponse.json({
        run,
        chunkSize: CRAWL_URL_CHUNK_SIZE,
        detectOnly: true,
      })
    }
    const origin = normalizePublicOrigin(detectOriginRaw ?? '')
    if (!origin) {
      return NextResponse.json(
        { error: 'detectOrigin is required' },
        { status: 400 },
      )
    }
    const runs = await store.listRunsForDetectOrigin(user.id, origin, { limit: 10 })
    return NextResponse.json({
      run: runs[0] ?? null,
      runs: runs.slice(0, 10),
      chunkSize: CRAWL_URL_CHUNK_SIZE,
      detectOnly: true,
      origin,
    })
  }

  if (!siteId) {
    return NextResponse.json({ error: 'siteId is required' }, { status: 400 })
  }

  const { data: site } = await supabase
    .from('connected_sites')
    .select('id')
    .eq('id', siteId)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!site) {
    return NextResponse.json({ error: 'Site not found' }, { status: 404 })
  }

  if (runId) {
    const run = await store.getRun(runId)
    if (!run || run.userId !== user.id || run.siteId !== siteId) {
      return NextResponse.json({ error: 'Run not found' }, { status: 404 })
    }
    return NextResponse.json({ run, chunkSize: CRAWL_URL_CHUNK_SIZE })
  }

  const runs = await store.listRunsForSite(siteId, { limit: 10 })
  const latest = runs[0] ?? null
  return NextResponse.json({
    run: latest,
    runs: runs.slice(0, 10),
    chunkSize: CRAWL_URL_CHUNK_SIZE,
  })
}
