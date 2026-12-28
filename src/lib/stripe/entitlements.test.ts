import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assertFixWriteEntitled,
  formatPlanPageLimitMessage,
  isMasterUserEmail,
  planLimitsForUser,
} from '@/lib/stripe/entitlements'
import { currentPlanLabel } from '@/lib/stripe/plans'
import { UnknownPlanPriceError } from '@/lib/stripe/plan-limits'
import {
  reserveCrawlStart,
  releaseCrawlStart,
} from '@/lib/fix-strategies/findings-ui/crawl/rate-limit'
import { FIX_STRATEGY_PRODUCT_DECISIONS } from '@/lib/fix-strategies/product-decisions'

vi.mock('@/lib/supabase/service-role', () => ({
  createServiceRoleClient: vi.fn(),
}))

vi.mock('@/lib/stripe/client', () => ({
  getStripe: vi.fn(),
}))

import { createServiceRoleClient } from '@/lib/supabase/service-role'
import { getStripe } from '@/lib/stripe/client'

function mockSubscriptionRow(
  row: {
    status: string
    plan_id?: string
    stripe_subscription_id?: string
  } | null,
  complimentary: { data: { plan_id: string } | null; error: { message: string } | null } = {
    data: null,
    error: null,
  },
) {
  const from = vi.fn((table: string) => {
    const q = {
      select: () => q,
      eq: () => q,
      is: () => q,
      maybeSingle: async () =>
        table === 'complimentary_plans' ? complimentary : { data: row, error: null },
    }
    return q
  })
  vi.mocked(createServiceRoleClient).mockReturnValue({ from } as never)
}

describe('isMasterUserEmail', () => {
  afterEach(() => {
    delete process.env.MASTER_EMAIL
  })

  it('matches MASTER_EMAIL case-insensitively from env only', () => {
    process.env.MASTER_EMAIL = 'Owner@Example.com'
    expect(isMasterUserEmail('owner@example.com')).toBe(true)
    expect(isMasterUserEmail('other@example.com')).toBe(false)
  })

  it('returns false when MASTER_EMAIL is unset', () => {
    delete process.env.MASTER_EMAIL
    expect(isMasterUserEmail('anyone@example.com')).toBe(false)
  })
})

describe('assertFixWriteEntitled', () => {
  beforeEach(() => {
    delete process.env.MASTER_EMAIL
  })

  afterEach(() => {
    vi.clearAllMocks()
    delete process.env.MASTER_EMAIL
  })

  it('allows a complimentary plan without a subscription row', async () => {
    mockSubscriptionRow(null, { data: { plan_id: 'seoranko_agency' }, error: null })
    await expect(assertFixWriteEntitled({ userId: 'u1' })).resolves.toEqual({ ok: true, reason: 'complimentary' })
  })

  it("the owner's email alone grants nothing", async () => {
    process.env.MASTER_EMAIL = 'owner@example.com'
    mockSubscriptionRow(null)
    await expect(assertFixWriteEntitled({ userId: 'u1', email: 'owner@example.com' })).resolves.toMatchObject({ ok: false })
  })

  it('allows active subscribers', async () => {
    mockSubscriptionRow({ status: 'active', plan_id: 'seoranko_starter' })
    const result = await assertFixWriteEntitled({ userId: 'u1', email: 'a@b.co' })
    expect(result).toEqual({ ok: true, reason: 'subscription' })
  })

  it('denies free users with 402 + structured upgrade prompt', async () => {
    mockSubscriptionRow(null)
    const result = await assertFixWriteEntitled({ userId: 'u1', email: 'a@b.co' })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(402)
      expect(result.code).toBe('SUBSCRIPTION_REQUIRED')
      expect(result.billingPath).toBe('/dashboard/billing')
      expect(result.upgrade.title).toMatch(/Upgrade/i)
      expect(result.upgrade.benefits.length).toBeGreaterThan(0)
      expect(result.upgrade.ctaLabel).toBeTruthy()
    }
  })
})

function mockStripePrice(priceId: string | null) {
  vi.mocked(getStripe).mockReturnValue({
    subscriptions: {
      retrieve: vi.fn().mockResolvedValue({
        // Metadata deliberately set: limits must ignore it.
        metadata: { seoranko_crawl_pages: '9999', crawl_pages_per_run: '9999' },
        items: { data: [{ price: { id: priceId, metadata: { seoranko_crawl_pages: '9999' } } }] },
      }),
    },
  } as never)
}

describe('planLimitsForUser', () => {
  beforeEach(() => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_x'
    process.env.STRIPE_STARTER_PRICE_ID = 'price_starter_test'
    process.env.STRIPE_PRO_PRICE_ID = 'price_pro_test'
    process.env.STRIPE_AGENCY_PRICE_ID = 'price_agency_test'
  })
  afterEach(() => {
    vi.clearAllMocks()
    vi.restoreAllMocks()
    delete process.env.MASTER_EMAIL
    delete process.env.STRIPE_SECRET_KEY
    delete process.env.STRIPE_STARTER_PRICE_ID
    delete process.env.STRIPE_PRO_PRICE_ID
    delete process.env.STRIPE_AGENCY_PRICE_ID
  })

  it('no subscription → free tier (25 pages, free daily starts)', async () => {
    mockSubscriptionRow(null)
    await expect(planLimitsForUser({ userId: 'u1', email: 'a@b.co' })).resolves.toMatchObject({
      crawlPagesPerRun: FIX_STRATEGY_PRODUCT_DECISIONS.crawlPagesPerRunFree,
      crawlRunsPerDay: FIX_STRATEGY_PRODUCT_DECISIONS.crawlRunsPerUserPerDayFree,
      planLabel: 'free',
      isFree: true,
    })
    expect(getStripe).not.toHaveBeenCalled()
  })

  it('canceled subscription → free tier', async () => {
    mockSubscriptionRow({ status: 'canceled', plan_id: 'seoranko_pro', stripe_subscription_id: 'sub_x' })
    await expect(planLimitsForUser({ userId: 'u1' })).resolves.toMatchObject({ isFree: true })
  })

  it.each([
    ['price_starter_test', 100, 'Starter'],
    ['price_pro_test', 500, 'Pro'],
    ['price_agency_test', 2000, 'Agency'],
  ])('price %s → %i pages (metadata ignored)', async (priceId, pages, label) => {
    mockSubscriptionRow({ status: 'active', plan_id: undefined, stripe_subscription_id: 'sub_x' })
    mockStripePrice(priceId)
    await expect(planLimitsForUser({ userId: 'u1' })).resolves.toMatchObject({
      crawlPagesPerRun: pages,
      crawlRunsPerDay: FIX_STRATEGY_PRODUCT_DECISIONS.crawlRunsPerUserPerDaySubscribed,
      planLabel: label,
      isFree: false,
    })
  })

  it('unknown price on an active subscription throws (no fallback to 100)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockSubscriptionRow({ status: 'active', plan_id: 'seoranko_starter', stripe_subscription_id: 'sub_x' })
    mockStripePrice('price_someone_else')
    await expect(planLimitsForUser({ userId: 'u1' })).rejects.toBeInstanceOf(UnknownPlanPriceError)
    expect(err.mock.calls.some((c) => /unknown Stripe price/.test(String(c[0])))).toBe(true)
  })

  it('Stripe failure on an active subscription throws and logs', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockSubscriptionRow({ status: 'active', plan_id: 'seoranko_pro', stripe_subscription_id: 'sub_x' })
    vi.mocked(getStripe).mockReturnValue({
      subscriptions: { retrieve: vi.fn().mockRejectedValue(new Error('stripe down')) },
    } as never)
    await expect(planLimitsForUser({ userId: 'u1' })).rejects.toThrow('stripe down')
    expect(err).toHaveBeenCalled()
  })

  it('warns when stored plan_id disagrees with the price (limits follow the price)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockSubscriptionRow({ status: 'active', plan_id: 'seoranko_starter', stripe_subscription_id: 'sub_x' })
    mockStripePrice('price_agency_test')
    await expect(planLimitsForUser({ userId: 'u1' })).resolves.toMatchObject({ crawlPagesPerRun: 2000 })
    expect(warn.mock.calls.some((c) => /plan_id mismatch/.test(String(c[0])))).toBe(true)
  })

  it('subscription lookup error → free tier (fail closed), logged', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: { message: 'db down' } })
    const eq = vi.fn().mockReturnValue({ maybeSingle })
    const select = vi.fn().mockReturnValue({ eq })
    vi.mocked(createServiceRoleClient).mockReturnValue({ from: vi.fn().mockReturnValue({ select }) } as never)
    await expect(planLimitsForUser({ userId: 'u1' })).resolves.toMatchObject({ isFree: true })
    expect(err).toHaveBeenCalled()
  })

  it('complimentary Agency → Agency limits without a subscription row or Stripe', async () => {
    mockSubscriptionRow(null, { data: { plan_id: 'seoranko_agency' }, error: null })
    await expect(planLimitsForUser({ userId: 'u1' })).resolves.toMatchObject({
      crawlPagesPerRun: 2000,
      planLabel: 'Agency',
      isFree: false,
    })
    expect(getStripe).not.toHaveBeenCalled()
  })

  it('a failed or unknown grant → free tier, logged', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockSubscriptionRow(null, { data: null, error: { message: 'db down' } })
    await expect(planLimitsForUser({ userId: 'u1' })).resolves.toMatchObject({ isFree: true })
    mockSubscriptionRow(null, { data: { plan_id: 'seoranko_gold' }, error: null })
    await expect(planLimitsForUser({ userId: 'u1' })).resolves.toMatchObject({ isFree: true })
    expect(err).toHaveBeenCalledTimes(2)
  })
})

describe('currentPlanLabel', () => {
  const agency = { label: 'Agency' }
  it('names a complimentary plan as such, and a real subscription first', () => {
    expect(currentPlanLabel({ complimentary: agency })).toBe('Agency (complimentary)')
    expect(currentPlanLabel({ subscription: { status: 'canceled' }, plan: { label: 'Pro' } })).toBe('Free')
    expect(currentPlanLabel({ subscription: { status: 'active' }, plan: { label: 'Pro' }, complimentary: agency })).toBe('Pro')
  })
})

describe('formatPlanPageLimitMessage', () => {
  it('names crawled count, found total, and plan', () => {
    expect(
      formatPlanPageLimitMessage({
        crawledOrEnqueued: 25,
        found: 180,
        planLabel: 'free',
      }),
    ).toBe('25 of 180 pages crawled — free plan limit')
  })
})

describe('reserveCrawlStart with explicit limit', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  // Mocks the two Postgres RPCs (fix_strategies_try_reserve_crawl_start /
  // fix_strategies_release_crawl_start) with the same conditional-increment
  // semantics the real SQL function has, backed by a plain object that
  // lives OUTSIDE reserveCrawlStart's module scope — standing in for "the
  // database". This is what actually distinguishes this from the old
  // in-memory implementation: the counter isn't inside rate-limit.ts at
  // all anymore, it's wherever this mock (in prod: Postgres) says it is.
  function mockCrawlQuotaRpc(counts: Record<string, number> = {}) {
    const rpc = vi.fn((fn: string, args: { p_user_id: string; p_limit?: number }) => {
      const key = args.p_user_id
      if (fn === 'fix_strategies_try_reserve_crawl_start') {
        const cur = counts[key] ?? 0
        if (cur >= (args.p_limit ?? Infinity)) {
          return Promise.resolve({ data: [{ allowed: false, count: cur }], error: null })
        }
        counts[key] = cur + 1
        return Promise.resolve({ data: [{ allowed: true, count: counts[key] }], error: null })
      }
      if (fn === 'fix_strategies_release_crawl_start') {
        counts[key] = Math.max(0, (counts[key] ?? 0) - 1)
        return Promise.resolve({ data: null, error: null })
      }
      throw new Error(`unexpected rpc: ${fn}`)
    })
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never)
    return counts
  }

  it('enforces the provided daily limit and blocks the next reservation', async () => {
    mockCrawlQuotaRpc()
    expect((await reserveCrawlStart('u1', 2)).allowed).toBe(true)
    expect((await reserveCrawlStart('u1', 2)).allowed).toBe(true)
    const third = await reserveCrawlStart('u1', 2)
    expect(third.allowed).toBe(false)
    expect(third.blockedReason).toMatch(/Daily crawl quota reached \(2/)
  })

  it('release gives back a slot after a failed crawl start', async () => {
    mockCrawlQuotaRpc()
    expect((await reserveCrawlStart('u2', 1)).allowed).toBe(true)
    expect((await reserveCrawlStart('u2', 1)).allowed).toBe(false)
    await releaseCrawlStart('u2')
    expect((await reserveCrawlStart('u2', 1)).allowed).toBe(true)
  })

  it('holds the state in the external store the mock represents, not in any module-level counter', async () => {
    // reserveCrawlStart no longer owns any mutable counter itself — every
    // decision comes from whatever `counts` this call's RPC mock was given.
    // Two independently-provided `counts` objects for the same user are
    // never conflated, which they would be if a leftover module-level Map
    // were still consulted first.
    const countsA = mockCrawlQuotaRpc()
    expect((await reserveCrawlStart('shared-id', 1)).allowed).toBe(true)
    expect((await reserveCrawlStart('shared-id', 1)).allowed).toBe(false)

    const countsB = mockCrawlQuotaRpc({}) // fresh external store, same user id
    expect(countsB).not.toBe(countsA)
    expect((await reserveCrawlStart('shared-id', 1)).allowed).toBe(true)
  })
})

describe('product-decisions page limits', () => {
  it('ships free 25 (paid caps live in plan-limits.ts)', () => {
    expect(FIX_STRATEGY_PRODUCT_DECISIONS.crawlPagesPerRunFree).toBe(25)
    expect(FIX_STRATEGY_PRODUCT_DECISIONS.crawlPagesPerRunPaidDefault).toBe(100)
  })
})
