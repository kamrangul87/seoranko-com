/**
 * Launch entitlements for Fix Agent writes + crawl volume / page caps.
 * Source of truth: `subscriptions` (Stripe-synced), then `complimentary_plans`
 * (an explicit grant made in a migration). No email decides a plan. Do not use legacy `user_profiles.plan`.
 */

import { createServiceRoleClient } from '@/lib/supabase/service-role'
import { FIX_STRATEGY_PRODUCT_DECISIONS } from '@/lib/fix-strategies/product-decisions'
import { getStripe } from './client'
import { SEORANKO_PLANS, hasManageableSubscription, type SeorankoPlanId } from './plans'
import {
  getPlanLimits,
  planLimitsForPlanId,
  type PlanLimits,
} from './plan-limits'

export type EntitlementDenial = {
  ok: false
  status: 402
  code: 'SUBSCRIPTION_REQUIRED'
  error: string
  billingPath: '/dashboard/billing'
  /** Structured copy for the findings/fix UI upgrade prompt (not a raw 402). */
  upgrade: {
    title: string
    body: string
    benefits: string[]
    ctaLabel: string
  }
}

export type EntitlementOk = { ok: true; reason: 'subscription' | 'complimentary' }

/** Product owner check for admin surfaces. Never used to decide a plan. */
export function isMasterUserEmail(email: string | null | undefined): boolean {
  const master = process.env.MASTER_EMAIL?.trim().toLowerCase()
  if (!master || !email) return false
  return email.trim().toLowerCase() === master
}

type SubscriptionEntitlementRow = {
  status: string
  plan_id: string | null
  stripe_subscription_id: string | null
}

export async function loadSubscriptionEntitlement(
  userId: string,
): Promise<SubscriptionEntitlementRow | null> {
  const admin = createServiceRoleClient()
  const { data, error } = await admin
    .from('subscriptions')
    .select('status, plan_id, stripe_subscription_id')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) {
    throw new Error(`subscriptions entitlement lookup failed: ${error.message}`)
  }
  return (data as SubscriptionEntitlementRow | null) ?? null
}

/** A plan could not be read. Only thrown to callers that asked not to guess. */
export class PlanUnreadableError extends Error {}

/**
 * The user's active complimentary plan, or null. A failed or unrecognised read
 * is logged and treated as no grant, so an error never hands out a paid plan (`strict` throws instead).
 */
export async function loadComplimentaryPlan(userId: string, strict = false): Promise<SeorankoPlanId | null> {
  const { data, error } = await createServiceRoleClient()
    .from('complimentary_plans')
    .select('plan_id')
    .eq('user_id', userId)
    .is('revoked_at', null)
    .maybeSingle()
  if (error) {
    console.error(`[entitlements] complimentary plan lookup failed for user=${userId} — ${error.message}`)
    if (strict) throw new PlanUnreadableError(error.message)
    return null
  }
  const planId = (data as { plan_id?: string } | null)?.plan_id
  if (!planId) return null
  if (!(planId in SEORANKO_PLANS)) {
    console.error(`[entitlements] unknown complimentary plan ${planId} for user=${userId}`)
    return null
  }
  return planId as SeorankoPlanId
}

/** @deprecated Prefer loadSubscriptionEntitlement — kept for narrow status checks. */
export async function loadSubscriptionStatus(
  userId: string,
): Promise<string | null> {
  const row = await loadSubscriptionEntitlement(userId)
  return row?.status ?? null
}

export async function assertFixWriteEntitled(input: {
  userId: string
  email?: string | null
}): Promise<EntitlementOk | EntitlementDenial> {
  const row = await loadSubscriptionEntitlement(input.userId)
  if (hasManageableSubscription(row?.status)) {
    return { ok: true, reason: 'subscription' }
  }
  if (await loadComplimentaryPlan(input.userId)) {
    return { ok: true, reason: 'complimentary' }
  }
  const paidPages = FIX_STRATEGY_PRODUCT_DECISIONS.crawlPagesPerRunPaidDefault
  return {
    ok: false,
    status: 402,
    code: 'SUBSCRIPTION_REQUIRED',
    error:
      'Applying fixes requires an active SEORANKO subscription. Detect-only audits stay free — upgrade to commit fixes to your site.',
    billingPath: '/dashboard/billing',
    upgrade: {
      title: 'Upgrade to apply this fix',
      body: 'Detection, findings, and “why we did not fix this” stay free. Committing a fix to your connected site needs a subscription.',
      benefits: [
        'Commit Fix Agent changes via pull request',
        `Crawl up to ${paidPages} pages per run (vs ${FIX_STRATEGY_PRODUCT_DECISIONS.crawlPagesPerRunFree} on free)`,
        `Up to ${FIX_STRATEGY_PRODUCT_DECISIONS.crawlRunsPerUserPerDaySubscribed} crawl starts per day`,
      ],
      ctaLabel: 'View billing & upgrade',
    },
  }
}

/**
 * The subscribed Stripe Price ID, read from Stripe (the subscriptions table
 * does not store it). Returns null when there is no Stripe subscription id;
 * Stripe errors propagate so a paid user is never silently downgraded.
 */
export async function stripePriceIdForSubscription(
  stripeSubscriptionId: string | null | undefined,
): Promise<string | null> {
  const id = stripeSubscriptionId?.trim()
  if (!id) return null
  if (!process.env.STRIPE_SECRET_KEY?.trim()) {
    throw new Error('STRIPE_SECRET_KEY unset; cannot resolve the subscription price')
  }
  const sub = await getStripe().subscriptions.retrieve(id)
  const price = sub.items?.data?.[0]?.price
  return typeof price?.id === 'string' ? price.id : null
}

/**
 * Plan limits for a signed-in user — every server-side enforcement point
 * (crawl page cap, daily crawl starts) goes through here → getPlanLimits.
 *
 * - Complimentary grant, without a paid subscription → that plan's row.
 * - Subscription lookup fails → free tier (fail closed), logged.
 * - Paid status → price ID from Stripe → getPlanLimits. Unknown price or a
 *   Stripe failure throws; callers surface it rather than guess a tier.
 * - `strict` throws where a failed lookup would otherwise read as free: use it
 *   when the answer is stored, so an outage never downgrades a paying customer.
 */
export async function planLimitsForUser(input: {
  userId: string
  email?: string | null
  strict?: boolean
}): Promise<PlanLimits> {
  let row: SubscriptionEntitlementRow | null
  try {
    row = await loadSubscriptionEntitlement(input.userId)
  } catch (err) {
    console.error(
      `[entitlements] planLimitsForUser: subscription lookup failed for user=${input.userId}; using free tier — ${
        err instanceof Error ? err.message : String(err)
      }`,
    )
    if (input.strict) throw new PlanUnreadableError(err instanceof Error ? err.message : String(err))
    return getPlanLimits(null)
  }
  if (!row || !hasManageableSubscription(row.status)) {
    const complimentary = await loadComplimentaryPlan(input.userId, input.strict)
    return complimentary ? planLimitsForPlanId(complimentary) : getPlanLimits(null)
  }

  let stripePriceId: string | null
  try {
    stripePriceId = await stripePriceIdForSubscription(row.stripe_subscription_id)
  } catch (err) {
    console.error(
      `[entitlements] planLimitsForUser: could not read the Stripe price for user=${input.userId} subscription=${
        row.stripe_subscription_id ?? '(none)'
      } — ${err instanceof Error ? err.message : String(err)}`,
    )
    throw err
  }

  const limits = getPlanLimits({ status: row.status, stripePriceId })
  // Cross-check only: the stored plan_id (from checkout metadata) is not used
  // for limits. A mismatch means Stripe and our row disagree — log it.
  if (row.plan_id && row.plan_id !== limits.planId) {
    console.warn(
      `[entitlements] plan_id mismatch for user=${input.userId}: stored=${row.plan_id} price-derived=${limits.planId} (limits follow the price)`,
    )
  }
  return limits
}

/**
 * User-facing line when a crawl hit the plan page cap.
 * Example: "25 of 180 pages crawled — free plan limit"
 */
export function formatPlanPageLimitMessage(input: {
  crawledOrEnqueued: number
  found: number
  planLabel: string
}): string {
  return `${input.crawledOrEnqueued} of ${input.found} pages crawled — ${input.planLabel} plan limit`
}
