/**
 * Plan limits — the single server-side source for what a subscription allows.
 *
 * A paid subscription is identified by its Stripe Price ID. The price is
 * matched against the three env vars below. That table is the only place a
 * paid page cap is defined; the numbers match what the pricing page sells
 * (SEORANKO_PLANS[*].pagesPerCrawlDisplay; a unit test asserts they agree).
 *
 * - No subscription, or a status that is not active/trialing/past_due → free tier.
 * - A paid status whose price ID matches none of the three → throw. Never a
 *   silent fallback to another tier: an unknown price means the env and Stripe
 *   disagree, and that must surface, not quietly change what a customer gets.
 *
 * Stripe Price/Product metadata is NOT read for limits.
 */

import { FIX_STRATEGY_PRODUCT_DECISIONS } from '@/lib/fix-strategies/product-decisions'
import { SEORANKO_PLANS, hasManageableSubscription, type SeorankoPlanId } from './plans'

export type PriceEnvVar = 'STRIPE_STARTER_PRICE_ID' | 'STRIPE_PRO_PRICE_ID' | 'STRIPE_AGENCY_PRICE_ID'

/** Monitoring: how often, how many sites, how many pages (homepage included). */
export type MonitorPlanLimits = { sites: number; everyDays: number; watchedPages: number }

export const FREE_MONITOR_LIMITS: MonitorPlanLimits = { sites: 1, everyDays: 7, watchedPages: 3 }

/** Not a selling point: stops one account from filling the shared schedule. */
export const PAID_MONITOR_MAX_SITES = 50

/** Days between scheduled crawls on paid plans. The pricing page sells a weekly re-crawl. */
export const CRAWL_EVERY_DAYS = 7

/** The one table: Stripe price env var → plan + crawl pages and cadence + monitoring. */
export const PLAN_LIMITS_BY_PRICE_ENV: Readonly<
  Record<PriceEnvVar, { planId: SeorankoPlanId; crawlPagesPerRun: number; crawlEveryDays: number; monitor: MonitorPlanLimits }>
> = {
  STRIPE_STARTER_PRICE_ID: {
    planId: 'seoranko_starter',
    crawlPagesPerRun: 100,
    crawlEveryDays: CRAWL_EVERY_DAYS,
    monitor: { sites: PAID_MONITOR_MAX_SITES, everyDays: 1, watchedPages: 5 },
  },
  STRIPE_PRO_PRICE_ID: {
    planId: 'seoranko_pro',
    crawlPagesPerRun: 500,
    crawlEveryDays: CRAWL_EVERY_DAYS,
    monitor: { sites: PAID_MONITOR_MAX_SITES, everyDays: 1, watchedPages: 10 },
  },
  STRIPE_AGENCY_PRICE_ID: {
    planId: 'seoranko_agency',
    crawlPagesPerRun: 2000,
    crawlEveryDays: CRAWL_EVERY_DAYS,
    monitor: { sites: PAID_MONITOR_MAX_SITES, everyDays: 1, watchedPages: 10 },
  },
}

export type PlanLimits = {
  planId: SeorankoPlanId | 'free'
  /** Short plan name for UI: "free" or the plan label (e.g. "Starter"). */
  planLabel: string
  isFree: boolean
  crawlPagesPerRun: number
  crawlRunsPerDay: number
  /** Null = no scheduled crawls: the owner starts each crawl. */
  crawlEveryDays: number | null
  monitor: MonitorPlanLimits
}

/** What getPlanLimits needs from a subscription. `null` = no subscription. */
export type PlanSubscription = {
  status: string | null | undefined
  stripePriceId: string | null | undefined
}

export class UnknownPlanPriceError extends Error {
  readonly code = 'UNKNOWN_PLAN_PRICE'
  constructor(readonly stripePriceId: string | null) {
    super(
      `Subscription price ${stripePriceId ?? '(none)'} matches none of ` +
        `${Object.keys(PLAN_LIMITS_BY_PRICE_ENV).join(', ')}`,
    )
    this.name = 'UnknownPlanPriceError'
  }
}

export const FREE_PLAN_LIMITS: PlanLimits = Object.freeze({
  planId: 'free',
  planLabel: 'free',
  isFree: true,
  crawlPagesPerRun: FIX_STRATEGY_PRODUCT_DECISIONS.crawlPagesPerRunFree,
  crawlRunsPerDay: FIX_STRATEGY_PRODUCT_DECISIONS.crawlRunsPerUserPerDayFree,
  crawlEveryDays: null,
  monitor: FREE_MONITOR_LIMITS,
}) as PlanLimits

function paidLimits(env: PriceEnvVar): PlanLimits {
  const row = PLAN_LIMITS_BY_PRICE_ENV[env]
  return {
    planId: row.planId,
    planLabel: SEORANKO_PLANS[row.planId].label,
    isFree: false,
    crawlPagesPerRun: row.crawlPagesPerRun,
    crawlRunsPerDay: FIX_STRATEGY_PRODUCT_DECISIONS.crawlRunsPerUserPerDaySubscribed,
    crawlEveryDays: row.crawlEveryDays,
    monitor: row.monitor,
  }
}

/** Limits for a plan id from the same table (used for complimentary plans). */
export function planLimitsForPlanId(planId: SeorankoPlanId): PlanLimits {
  const env = (Object.keys(PLAN_LIMITS_BY_PRICE_ENV) as PriceEnvVar[]).find(
    (k) => PLAN_LIMITS_BY_PRICE_ENV[k].planId === planId,
  )
  if (!env) throw new Error(`No plan limits row for ${planId}`)
  return paidLimits(env)
}

/** Resolve a Stripe Price ID to its env var, or null. Env read at call time. */
export function priceEnvForPriceId(priceId: string | null | undefined): PriceEnvVar | null {
  const id = priceId?.trim()
  if (!id) return null
  for (const env of Object.keys(PLAN_LIMITS_BY_PRICE_ENV) as PriceEnvVar[]) {
    const configured = process.env[env]?.trim()
    if (configured && configured === id) return env
  }
  return null
}

export function getPlanLimits(subscription: PlanSubscription | null | undefined): PlanLimits {
  if (!subscription || !hasManageableSubscription(subscription.status)) {
    return { ...FREE_PLAN_LIMITS }
  }
  const env = priceEnvForPriceId(subscription.stripePriceId)
  if (!env) {
    const priceId = subscription.stripePriceId?.trim() || null
    console.error(
      `[plan-limits] unknown Stripe price for a paid subscription: price=${priceId ?? '(none)'} status=${subscription.status} — refusing to guess a tier`,
    )
    throw new UnknownPlanPriceError(priceId)
  }
  return paidLimits(env)
}
