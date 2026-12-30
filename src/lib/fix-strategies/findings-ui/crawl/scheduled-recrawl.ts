/**
 * Change Monitoring 3.3 — scheduled recrawl per connected site.
 *
 * - Runs when the site's crawl_schedule.next_crawl_at has passed; that date
 *   moves on by the plan's cadence before the crawl starts.
 * - Refused when the crawl would not fit the storage budget.
 * - Uses Postgres-backed daily crawl-start quota (P2) — never bypasses it.
 * - Applies plan page limit; capped runs are partial with plan_page_limit named.
 * - Selective render stays in the crawl orchestrator (no render of pages that
 *   do not need it).
 * - After two failed scheduled crawls in a row, skip one, then try again.
 * - The scheduler only creates the run. The minute heartbeat's ticks find the
 *   pages and do all the work, so a call never runs into the function limit.
 */

import * as Sentry from '@sentry/nextjs'
import { domainResolves } from '@/lib/domain-resolves'
import { isPlaceholderDomain, type SiteSkipReason } from '@/lib/placeholder-sites'
import { planLimitsForUser } from '@/lib/stripe/entitlements'
import type { CrawlRunRecord } from './constants'
import {
  enqueueCrawlRun,
  failAbandonedCrawlRuns,
  processCrawlTick,
} from './orchestrator'
import {
  releaseCrawlStart,
  reserveCrawlStart,
} from './rate-limit'
import {
  getFindingsStore,
  type FindingsStore,
} from './store'
import { nextCrawlAfter, type SchedulePatch, type ScheduleStore } from './scheduled-recrawl-due'
import { assertCrawlFitsStorage } from './storage-budget'

/**
 * Two failures in a row pause a site for one weekly crawl. It must expire: a
 * permanent skip left a site without a scheduled crawl from Oct to Dec 2026.
 */
export const SCHEDULED_FAILURE_PAUSE_MS = 10 * 24 * 60 * 60 * 1000
/**
 * Scheduled crawls open at once. Only two crawl ticks run at a time, up to 4
 * minutes each, and the watchdog fails a run that waits 15 minutes for its turn.
 */
export const MAX_OPEN_SCHEDULED_RUNS = 4
/** Stop taking more sites after this; the next call, 15 minutes later, goes on. */
export const SCHEDULER_BUDGET_MS = 20_000
/** Wait for a crawl that is already running on the site. */
const ACTIVE_CRAWL_RETRY_MS = 30 * 60 * 1000

export type ScheduledSkipReason =
  | 'not_due'
  | 'in_progress'
  | 'two_consecutive_scheduled_failures'
  | 'crawl_active'
  | 'taken_by_another_call'
  | SiteSkipReason
  | 'crawl_quota'
  | 'plan_unresolved'
  | 'no_origin'

export type ScheduledSiteDecision =
  | { action: 'run' }
  | { action: 'skip'; reason: ScheduledSkipReason; detail: string }

const isOpen = (r: Pick<CrawlRunRecord, 'status'>) => r.status === 'queued' || r.status === 'running'

/**
 * Pure decision: whether this site should get a new scheduled crawl now.
 * `scheduledRuns` must be newest-first (as listRunsForSite returns).
 */
export function decideScheduledRecrawl(
  scheduledRuns: Array<Pick<CrawlRunRecord, 'id' | 'status' | 'createdAt' | 'errorDetail'>>,
  nextCrawlAt: string | null | undefined,
  nowMs: number = Date.now(),
): ScheduledSiteDecision {
  const open = scheduledRuns.find(isOpen)
  if (open) {
    return {
      action: 'skip',
      reason: 'in_progress',
      detail: `Scheduled run ${open.id} is still ${open.status}: continue that run instead of starting another.`,
    }
  }
  if (!nextCrawlAt || Date.parse(nextCrawlAt) > nowMs) {
    return { action: 'skip', reason: 'not_due', detail: `Next scheduled crawl: ${nextCrawlAt ?? 'not set'}.` }
  }
  const lastTwo = scheduledRuns.slice(0, 2)
  if (
    lastTwo.length >= 2 &&
    lastTwo.every((r) => r.status === 'failed') &&
    nowMs - Date.parse(lastTwo[0].createdAt) < SCHEDULED_FAILURE_PAUSE_MS
  ) {
    const reasons = lastTwo.map((r) => r.errorDetail || r.status).join('; ')
    return {
      action: 'skip',
      reason: 'two_consecutive_scheduled_failures',
      detail: `Last two scheduled crawls failed, so this one is skipped (${reasons}).`,
    }
  }
  return { action: 'run' }
}

export type ScheduledRecrawlSiteResult = {
  siteId: string | null
  userId: string
  origin: string
  decision: ScheduledSiteDecision
  /** The run that was created. */
  runId?: string
  error?: string
}

export type ScheduledSiteInput = {
  siteId: string | null
  userId: string
  origin: string
  /** User email for entitlement lookup (optional). */
  email?: string | null
  detectOnly?: boolean
  /** When the next scheduled crawl is due. Without it, nothing is due. */
  nextCrawlAt?: string | null
  skipReason?: SiteSkipReason | null
}

const DRAIN_GUARD = 500

/**
 * Tick a run until terminal (complete/partial/failed) or this drain's tick
 * budget is exhausted.
 *
 * Exhausting maxTicks must NOT mark the crawl failed while URLs remain —
 * the next heartbeat / e2e continue advances it. Only the 15-minute
 * no-progress watchdog may fail a stalled crawl.
 */
export async function drainCrawlRunToTerminal(
  runId: string,
  store: FindingsStore,
  opts?: {
    maxTicks?: number
    /**
     * Lease per tick (default in production: the capped crawl claim) so an
     * inline drain never overlaps a chained or heartbeat tick for the run and
     * respects the global concurrent-tick cap. Tests pass none.
     */
    lease?: {
      claim: (runId: string) => Promise<boolean>
      release: (runId: string) => Promise<void>
    } | null
    /** Wait when another tick holds the lease (ms). */
    leaseWaitMs?: number
  },
): Promise<{
  status: string
  done: boolean
  finishedAt: string | null
  isPartial: boolean
}> {
  const maxTicks = opts?.maxTicks ?? DRAIN_GUARD
  const lease =
    opts?.lease !== undefined
      ? opts.lease
      : store.backend === 'supabase'
        ? await defaultDrainLease()
        : null
  let guard = 0
  let lastStatus = 'running'
  let isPartial = false
  while (guard++ < maxTicks) {
    if (lease && !(await lease.claim(runId))) {
      // Another tick is working (or backoff / global cap): let it, then look.
      await new Promise((r) => setTimeout(r, opts?.leaseWaitMs ?? 5_000))
      const r = await store.getRun(runId)
      if (r && r.status !== 'queued' && r.status !== 'running') break
      continue
    }
    try {
      const tick = await processCrawlTick(runId, { store })
      lastStatus = tick.status
      isPartial = tick.isPartial
      if (tick.done) break
    } finally {
      if (lease) await lease.release(runId).catch(() => undefined)
    }
  }
  const run = await store.getRun(runId)
  return {
    status: run?.status ?? lastStatus,
    done: Boolean(
      run &&
        (run.status === 'complete' ||
          run.status === 'partial' ||
          run.status === 'failed' ||
          run.status === 'cancelled'),
    ),
    finishedAt: run?.finishedAt ?? null,
    isPartial: run?.isPartial ?? isPartial,
  }
}

async function defaultDrainLease(): Promise<{
  claim: (runId: string) => Promise<boolean>
  release: (runId: string) => Promise<void>
} | null> {
  const { claimCrawlTickCapped, releaseTickLease } = await import('@/lib/run-heartbeat')
  return {
    claim: async (id) => (await claimCrawlTickCapped(id)) === 'claimed',
    release: async (id) => {
      await releaseTickLease('crawl', id)
    },
  }
}

/**
 * Create (or skip) one site's scheduled crawl. Makes no request to the site.
 */
export async function runScheduledRecrawlForSite(
  site: ScheduledSiteInput,
  opts?: {
    store?: FindingsStore
    nowMs?: number
    /** Injected for tests — default uses real Postgres quota RPC. */
    reserve?: typeof reserveCrawlStart
    release?: typeof releaseCrawlStart
    dailyLimit?: number
    maxPages?: number
    planLabel?: string
    everyDays?: number
    /** Where the next date is stored. Tests may leave it out. */
    schedule?: ScheduleStore
    resolves?: (domain: string) => Promise<boolean>
    storageCheck?: (pages: number) => Promise<unknown>
  },
): Promise<ScheduledRecrawlSiteResult> {
  const store = opts?.store ?? getFindingsStore()
  const nowMs = opts?.nowMs ?? Date.now()
  const origin = site.origin.replace(/\/$/, '')
  if (!origin) {
    return {
      siteId: site.siteId,
      userId: site.userId,
      origin,
      decision: {
        action: 'skip',
        reason: 'no_origin',
        detail: 'Site has no crawlable origin.',
      },
    }
  }

  const prior = site.siteId
    ? await store.listRunsForSite(site.siteId)
    : await store.listRunsForDetectOrigin(site.userId, origin)
  await failAbandonedCrawlRuns(store, prior)

  const scheduled = (await (site.siteId
    ? store.listRunsForSite(site.siteId)
    : store.listRunsForDetectOrigin(site.userId, origin)
  )).filter((r) => r.trigger === 'scheduled')

  const decision = decideScheduledRecrawl(scheduled, site.nextCrawlAt, nowMs)
  const skip = (reason: ScheduledSkipReason, detail: string): ScheduledRecrawlSiteResult => ({
    siteId: site.siteId,
    userId: site.userId,
    origin,
    decision: { action: 'skip', reason, detail },
  })
  /** False when another call moved this crawl's date first. */
  const move = async (nextCrawlAt: string | null, everyDays: number | null, skipReason: SiteSkipReason | null = null) => {
    if (!opts?.schedule || !site.siteId || !site.nextCrawlAt) return true
    const patch: SchedulePatch = { nextCrawlAt, everyDays, skipReason }
    return opts.schedule.move(site.siteId, site.nextCrawlAt, patch)
  }

  const paused = decision.action === 'skip' && decision.reason === 'two_consecutive_scheduled_failures'
  if (decision.action === 'skip' && !paused) {
    return { siteId: site.siteId, userId: site.userId, origin, decision }
  }

  const host = new URL(origin).hostname
  if (isPlaceholderDomain(host)) return skip('placeholder_domain', `${host} is a reserved name, never a live site.`)

  // One plan-limit lookup (daily starts + page cap) unless tests inject both.
  const injected =
    opts?.dailyLimit != null && opts?.maxPages != null && opts.planLabel
      ? { dailyLimit: opts.dailyLimit, maxPages: opts.maxPages, planLabel: opts.planLabel, everyDays: opts.everyDays ?? 7 }
      : null
  let resolved: { dailyLimit: number; maxPages: number; planLabel: string; everyDays: number | null }
  if (injected) {
    resolved = injected
  } else {
    try {
      const limits = await planLimitsForUser({ userId: site.userId, email: site.email, strict: true })
      resolved = {
        dailyLimit: opts?.dailyLimit ?? limits.crawlRunsPerDay,
        maxPages: opts?.maxPages ?? limits.crawlPagesPerRun,
        planLabel: opts?.planLabel ?? limits.planLabel,
        everyDays: opts?.everyDays ?? limits.crawlEveryDays,
      }
    } catch (err) {
      // Cause already logged by planLimitsForUser / getPlanLimits.
      return {
        siteId: site.siteId,
        userId: site.userId,
        origin,
        decision: {
          action: 'skip',
          reason: 'plan_unresolved',
          detail: `Plan limits could not be resolved: ${err instanceof Error ? err.message : String(err)}`,
        },
      }
    }
  }
  const key = site.siteId ?? origin
  const { everyDays } = resolved
  if (everyDays == null) {
    await move(null, null, 'not_in_plan')
    return skip('not_in_plan', `The ${resolved.planLabel} plan has no scheduled crawls.`)
  }
  const following = nextCrawlAfter(key, nowMs, everyDays)
  const tomorrow = nextCrawlAfter(key, nowMs, 1)
  if (paused) {
    await move(following, everyDays)
    return { siteId: site.siteId, userId: site.userId, origin, decision }
  }
  if (prior.some((r) => r.trigger !== 'scheduled' && isOpen(r))) {
    await move(new Date(nowMs + ACTIVE_CRAWL_RETRY_MS).toISOString(), everyDays)
    return skip('crawl_active', 'Another crawl of this site is running.')
  }
  if (!(await (opts?.resolves ?? domainResolves)(host))) {
    if (site.skipReason !== 'does_not_resolve') {
      console.info('[scheduled-recrawl] domain does not resolve, crawl skipped', { siteId: site.siteId })
    }
    await move(following, everyDays, 'does_not_resolve')
    return skip('does_not_resolve', `${host} has no DNS record.`)
  }

  const dailyLimit = resolved.dailyLimit
  const reserve = opts?.reserve ?? reserveCrawlStart
  const release = opts?.release ?? releaseCrawlStart
  const reservation = await reserve(site.userId, dailyLimit)
  if (!reservation.allowed) {
    await move(tomorrow, everyDays)
    return {
      siteId: site.siteId,
      userId: site.userId,
      origin,
      decision: {
        action: 'skip',
        reason: 'crawl_quota',
        detail: reservation.blockedReason || 'Daily crawl quota reached.',
      },
    }
  }

  // The date moves before the crawl starts, so no other call can start it too.
  if (!(await move(following, everyDays))) {
    await release(site.userId)
    return skip('taken_by_another_call', 'Another scheduler call started this crawl.')
  }

  const pageQuota = { maxPages: resolved.maxPages, planLabel: resolved.planLabel }

  try {
    // The last crawl's page count is close enough to refuse early; the first
    // tick checks again with the pages it finds.
    await (opts?.storageCheck ?? ((pages: number) => assertCrawlFitsStorage(pages)))(
      Math.min(prior[0]?.urlsDiscovered ?? 0, pageQuota.maxPages),
    )
    const { runId } = await enqueueCrawlRun({
      siteId: site.siteId,
      userId: site.userId,
      origin,
      detectOnly: site.detectOnly === true,
      store,
      pending: { maxUrls: pageQuota.maxPages, planLabel: pageQuota.planLabel },
      trigger: 'scheduled',
    })
    return { siteId: site.siteId, userId: site.userId, origin, decision: { action: 'run' }, runId }
  } catch (err) {
    await release(site.userId)
    // Not started: reported here, and tried again tomorrow.
    console.error('[scheduled-recrawl] a due crawl could not start', { siteId: site.siteId, err })
    Sentry.captureException(err, { fingerprint: ['scheduled-crawl-start-failed'], extra: { siteId: site.siteId } })
    if (opts?.schedule && site.siteId) await opts.schedule.move(site.siteId, following, { nextCrawlAt: tomorrow, everyDays, skipReason: null })
    return {
      siteId: site.siteId,
      userId: site.userId,
      origin,
      decision: { action: 'run' },
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/** Cron entry: create the runs of the sites that are due, within a few seconds. */
export async function runScheduledRecrawlPass(
  sites: ScheduledSiteInput[],
  opts?: {
    store?: FindingsStore
    nowMs?: number
    /** Runs this call may create. */
    maxNewStarts?: number
    domainFilter?: string | null
    schedule?: ScheduleStore
    storageCheck?: (pages: number) => Promise<unknown>
    budgetMs?: number
  },
): Promise<{
  processed: ScheduledRecrawlSiteResult[]
  started: number
  skipped: number
  failed: number
  /** Due sites left for the next call. */
  left: number
}> {
  const filter = opts?.domainFilter?.replace(/^www\./, '').toLowerCase() ?? null
  const maxNew = opts?.maxNewStarts ?? MAX_OPEN_SCHEDULED_RUNS
  const stopAt = Date.now() + (opts?.budgetMs ?? SCHEDULER_BUDGET_MS)
  const wanted = sites.filter((site) => {
    if (!filter) return true
    let host = site.origin.toLowerCase()
    try {
      host = new URL(site.origin).hostname.replace(/^www\./, '').toLowerCase()
    } catch {
      /* compared as it is */
    }
    return host === filter || host.endsWith(`.${filter}`)
  })
  const processed: ScheduledRecrawlSiteResult[] = []
  let started = 0
  for (const site of wanted) {
    if (started >= maxNew || Date.now() >= stopAt) break
    const result = await runScheduledRecrawlForSite(site, {
      store: opts?.store,
      nowMs: opts?.nowMs,
      schedule: opts?.schedule,
      storageCheck: opts?.storageCheck,
    })
    if (result.runId) started += 1
    processed.push(result)
  }
  return {
    processed,
    started,
    skipped: processed.filter((p) => p.decision.action === 'skip').length,
    failed: processed.filter((p) => p.error).length,
    left: wanted.length - processed.length,
  }
}
