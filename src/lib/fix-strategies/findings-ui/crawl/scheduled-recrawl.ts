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
 * - Drain ticks until complete/partial with finished_at — never leave running.
 * - Resolution only for URLs assessed in that run (orchestrator contract).
 */

import * as Sentry from '@sentry/nextjs'
import { domainResolves } from '@/lib/domain-resolves'
import { isPlaceholderDomain, type SiteSkipReason } from '@/lib/placeholder-sites'
import { planLimitsForUser } from '@/lib/stripe/entitlements'
import type { CrawlRunRecord } from './constants'
import {
  failAbandonedCrawlRuns,
  processCrawlTick,
  startCrawlRun,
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
import {
  buildWhatChangedDigest,
  pickPreviousTerminalRunId,
  type WhatChangedDigest,
} from './what-changed'

/**
 * Two failures in a row pause a site for one weekly crawl. It must expire: a
 * permanent skip left a site without a scheduled crawl from Oct to Dec 2026.
 */
export const SCHEDULED_FAILURE_PAUSE_MS = 10 * 24 * 60 * 60 * 1000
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
  /** True when we drained an already-open scheduled run rather than starting fresh. */
  resumed?: boolean
  runId?: string
  status?: string
  finishedAt?: string | null
  urlsFound?: number
  urlsDiscovered?: number
  urlsCrawled?: number
  pagesRendered?: number
  pagesRenderFailed?: number
  urlCap?: number | null
  isPartial?: boolean
  coverageNotes?: CrawlRunRecord['coverageNotes']
  /** Findings with status=resolved whose lastSeenRunId is not this run (absent + assessed). */
  resolvedCount?: number
  /** Findings with status=regressed last seen on this run. */
  regressedCount?: number
  /** CM 3.4 — delta vs previous terminal crawl. */
  whatChanged?: WhatChangedDigest | null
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

async function countResolvedAndRegressed(
  store: FindingsStore,
  scope: { siteId: string | null; detectOrigin: string | null; userId: string },
  runId: string,
  runFinishedAt: string | null,
): Promise<{ resolvedCount: number; regressedCount: number }> {
  const findings = await store.listFindings({
    siteId: scope.siteId,
    detectOrigin: scope.detectOrigin ?? undefined,
    userId: scope.userId,
    includeInformational: true,
  })
  const finishedMs = runFinishedAt ? Date.parse(runFinishedAt) : NaN
  const resolvedCount = findings.filter((f) => {
    if (f.status !== 'resolved' || f.lastSeenRunId === runId || !f.resolvedAt) {
      return false
    }
    if (Number.isNaN(finishedMs)) return true
    // Newly resolved around this run's finish window (2 min slack for clock skew).
    return Math.abs(Date.parse(f.resolvedAt) - finishedMs) < 120_000
  }).length
  const regressedCount = findings.filter(
    (f) => f.status === 'regressed' && f.lastSeenRunId === runId,
  ).length
  return { resolvedCount, regressedCount }
}

/**
 * Run (or skip) one site's scheduled recrawl.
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
    /** When true, resume an unfinished scheduled run instead of skipping. */
    resumeInProgress?: boolean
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

  // Resume path: drain an in-progress scheduled run rather than starting another.
  if (
    decision.action === 'skip' &&
    decision.reason === 'in_progress' &&
    opts?.resumeInProgress
  ) {
    const active = scheduled.find(isOpen)
    if (active) {
      const drained = await drainCrawlRunToTerminal(active.id, store)
      const run = await store.getRun(active.id)
      const scope = {
        siteId: site.siteId,
        detectOrigin: site.detectOnly ? origin : null,
        userId: site.userId,
      }
      const { resolvedCount, regressedCount } = await countResolvedAndRegressed(
        store,
        scope,
        active.id,
        drained.finishedAt,
      )
      const allRuns = site.siteId
        ? await store.listRunsForSite(site.siteId)
        : await store.listRunsForDetectOrigin(site.userId, origin)
      const findings = await store.listFindings({
        siteId: site.siteId,
        detectOrigin: site.detectOnly ? origin : undefined,
        userId: site.userId,
        includeInformational: true,
      })
      const whatChanged =
        drained.status === 'complete' || drained.status === 'partial'
          ? buildWhatChangedDigest({
              currentRunId: active.id,
              previousRunId: pickPreviousTerminalRunId(allRuns, active.id),
              findings,
            })
          : null
      return {
        siteId: site.siteId,
        userId: site.userId,
        origin,
        decision: { action: 'run' },
        resumed: true,
        runId: active.id,
        status: drained.status,
        finishedAt: drained.finishedAt,
        urlsFound: run?.urlsFound,
        urlsDiscovered: run?.urlsDiscovered,
        urlsCrawled: run?.urlsCrawled,
        pagesRendered: run?.pagesRendered,
        pagesRenderFailed: run?.pagesRenderFailed,
        urlCap: run?.urlCap ?? null,
        isPartial: run?.isPartial,
        coverageNotes: run?.coverageNotes,
        resolvedCount,
        regressedCount,
        whatChanged,
      }
    }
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

  let runId: string
  try {
    ;({ runId } = await startCrawlRun({
      siteId: site.detectOnly ? null : site.siteId,
      userId: site.userId,
      origin,
      detectOnly: site.detectOnly === true,
      store,
      maxUrls: pageQuota.maxPages,
      planPageLimit: { planLabel: pageQuota.planLabel },
      storageCheck: opts?.storageCheck ?? ((pages) => assertCrawlFitsStorage(pages)),
      trigger: 'scheduled',
    }))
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

  const drained = await drainCrawlRunToTerminal(runId, store)
  const run = await store.getRun(runId)
  const { resolvedCount, regressedCount } = await countResolvedAndRegressed(
    store,
    {
      siteId: site.siteId,
      detectOrigin: site.detectOnly ? origin : null,
      userId: site.userId,
    },
    runId,
    drained.finishedAt,
  )

  const allRuns = site.siteId
    ? await store.listRunsForSite(site.siteId)
    : await store.listRunsForDetectOrigin(site.userId, origin)
  const findings = await store.listFindings({
    siteId: site.siteId,
    detectOrigin: site.detectOnly ? origin : undefined,
    userId: site.userId,
    includeInformational: true,
  })
  const whatChanged =
    drained.status === 'complete' || drained.status === 'partial'
      ? buildWhatChangedDigest({
          currentRunId: runId,
          previousRunId: pickPreviousTerminalRunId(allRuns, runId),
          findings,
        })
      : null

  return {
    siteId: site.siteId,
    userId: site.userId,
    origin,
    decision: { action: 'run' },
    resumed: false,
    runId,
    status: drained.status,
    finishedAt: drained.finishedAt,
    urlsFound: run?.urlsFound,
    urlsDiscovered: run?.urlsDiscovered,
    urlsCrawled: run?.urlsCrawled,
    pagesRendered: run?.pagesRendered,
    pagesRenderFailed: run?.pagesRenderFailed,
    urlCap: run?.urlCap ?? null,
    isPartial: run?.isPartial,
    coverageNotes: run?.coverageNotes,
    resolvedCount,
    regressedCount,
    whatChanged,
    error:
      drained.status === 'failed'
        ? run?.errorDetail || 'scheduled crawl failed'
        : undefined,
  }
}

/**
 * Cron entry: process many sites. Caps how many *new* starts per invocation
 * so Hobby maxDuration stays honest; in-progress resumes are preferred.
 */
export async function runScheduledRecrawlPass(
  sites: ScheduledSiteInput[],
  opts?: {
    store?: FindingsStore
    nowMs?: number
    maxNewStarts?: number
    domainFilter?: string | null
    resumeInProgress?: boolean
    schedule?: ScheduleStore
  },
): Promise<{
  processed: ScheduledRecrawlSiteResult[]
  started: number
  skipped: number
  failed: number
}> {
  const filter = opts?.domainFilter?.replace(/^www\./, '').toLowerCase() ?? null
  const maxNew = opts?.maxNewStarts ?? 3
  const processed: ScheduledRecrawlSiteResult[] = []
  let started = 0
  let skipped = 0
  let failed = 0

  for (const site of sites) {
    const host = (() => {
      try {
        return new URL(site.origin).hostname.replace(/^www\./, '').toLowerCase()
      } catch {
        return site.origin.toLowerCase()
      }
    })()
    if (filter && host !== filter && !host.endsWith(`.${filter}`)) {
      continue
    }

    // Prefer finishing in-progress scheduled runs before burning new quota.
    const result = await runScheduledRecrawlForSite(site, {
      store: opts?.store,
      nowMs: opts?.nowMs,
      resumeInProgress: opts?.resumeInProgress !== false,
      schedule: opts?.schedule,
    })

    if (result.decision.action === 'skip') {
      skipped += 1
      processed.push(result)
      continue
    }

    if (result.error || result.status === 'failed') {
      failed += 1
    } else if (!result.resumed) {
      started += 1
    }

    processed.push(result)

    const newStarts = processed.filter(
      (p) => p.decision.action === 'run' && p.runId && !p.resumed,
    ).length
    if (newStarts >= maxNew) break
  }

  return { processed, started, skipped, failed }
}
