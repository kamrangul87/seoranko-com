import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FREE_PLAN_LIMITS,
  PLAN_LIMITS_BY_PRICE_ENV,
  UnknownPlanPriceError,
  getPlanLimits,
  planLimitsForPlanId,
} from '@/lib/stripe/plan-limits'
import { SEORANKO_FREE_PLAN, SEORANKO_PLANS } from '@/lib/stripe/plans'
import { FIX_STRATEGY_PRODUCT_DECISIONS } from '@/lib/fix-strategies/product-decisions'

const ENV = {
  STRIPE_STARTER_PRICE_ID: 'price_starter_test',
  STRIPE_PRO_PRICE_ID: 'price_pro_test',
  STRIPE_AGENCY_PRICE_ID: 'price_agency_test',
} as const

describe('getPlanLimits', () => {
  beforeEach(() => {
    Object.assign(process.env, ENV)
  })
  afterEach(() => {
    for (const k of Object.keys(ENV)) delete process.env[k]
    vi.restoreAllMocks()
  })

  it('STRIPE_STARTER_PRICE_ID → 100 pages', () => {
    expect(getPlanLimits({ status: 'active', stripePriceId: ENV.STRIPE_STARTER_PRICE_ID })).toEqual({
      planId: 'seoranko_starter',
      planLabel: 'Starter',
      isFree: false,
      crawlPagesPerRun: 100,
      crawlRunsPerDay: FIX_STRATEGY_PRODUCT_DECISIONS.crawlRunsPerUserPerDaySubscribed,
      crawlEveryDays: 7,
      monitor: { sites: 50, everyDays: 1, watchedPages: 5 },
    })
  })

  it('monitoring: free is one site a week, every paid plan is daily', () => {
    expect(getPlanLimits(null).monitor).toEqual({ sites: 1, everyDays: 7, watchedPages: 3 })
    for (const { monitor } of Object.values(PLAN_LIMITS_BY_PRICE_ENV)) {
      expect(monitor.everyDays).toBe(1)
      expect(monitor.watchedPages).toBeLessThanOrEqual(10) // homepage + 9
    }
  })

  it('scheduled crawls follow the pricing page: none on free, weekly on every paid plan', () => {
    const sold = /re-crawl/i
    expect(SEORANKO_FREE_PLAN.features.some((f) => sold.test(f))).toBe(false)
    expect(getPlanLimits(null).crawlEveryDays).toBeNull()
    for (const row of Object.values(PLAN_LIMITS_BY_PRICE_ENV)) {
      expect(SEORANKO_PLANS[row.planId].features.some((f) => /weekly re-crawl/i.test(f))).toBe(true)
      expect(planLimitsForPlanId(row.planId).crawlEveryDays).toBe(7)
    }
  })

  it('STRIPE_PRO_PRICE_ID → 500 pages', () => {
    expect(getPlanLimits({ status: 'active', stripePriceId: ENV.STRIPE_PRO_PRICE_ID })).toMatchObject({
      planId: 'seoranko_pro',
      planLabel: 'Pro',
      crawlPagesPerRun: 500,
      isFree: false,
    })
  })

  it('STRIPE_AGENCY_PRICE_ID → 2000 pages', () => {
    expect(getPlanLimits({ status: 'trialing', stripePriceId: ENV.STRIPE_AGENCY_PRICE_ID })).toMatchObject({
      planId: 'seoranko_agency',
      planLabel: 'Agency',
      crawlPagesPerRun: 2000,
      isFree: false,
    })
  })

  it('no subscription → free tier as defined in product decisions', () => {
    expect(getPlanLimits(null)).toEqual(FREE_PLAN_LIMITS)
    expect(getPlanLimits(undefined)).toEqual(FREE_PLAN_LIMITS)
    expect(FREE_PLAN_LIMITS).toMatchObject({
      isFree: true,
      planLabel: 'free',
      crawlPagesPerRun: FIX_STRATEGY_PRODUCT_DECISIONS.crawlPagesPerRunFree,
      crawlRunsPerDay: FIX_STRATEGY_PRODUCT_DECISIONS.crawlRunsPerUserPerDayFree,
    })
  })

  it('inactive status → free tier even with a known price', () => {
    expect(getPlanLimits({ status: 'canceled', stripePriceId: ENV.STRIPE_AGENCY_PRICE_ID }).isFree).toBe(true)
    expect(getPlanLimits({ status: 'incomplete', stripePriceId: ENV.STRIPE_PRO_PRICE_ID }).isFree).toBe(true)
  })

  it('unknown price → throws and logs an error (never falls back to 100)', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => getPlanLimits({ status: 'active', stripePriceId: 'price_unknown' })).toThrow(
      UnknownPlanPriceError,
    )
    expect(err).toHaveBeenCalledTimes(1)
    expect(String(err.mock.calls[0]?.[0])).toMatch(/unknown Stripe price.*price_unknown/)
  })

  it('paid status with no price id → throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => getPlanLimits({ status: 'past_due', stripePriceId: null })).toThrow(UnknownPlanPriceError)
  })

  it('a price env var that is unset never matches', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    delete process.env.STRIPE_PRO_PRICE_ID
    expect(() => getPlanLimits({ status: 'active', stripePriceId: ENV.STRIPE_PRO_PRICE_ID })).toThrow(
      UnknownPlanPriceError,
    )
  })

  it('table numbers match what the pricing page sells', () => {
    for (const row of Object.values(PLAN_LIMITS_BY_PRICE_ENV)) {
      expect(row.crawlPagesPerRun).toBe(SEORANKO_PLANS[row.planId].pagesPerCrawlDisplay)
    }
    expect(Object.keys(PLAN_LIMITS_BY_PRICE_ENV).sort()).toEqual(Object.keys(ENV).sort())
  })

  it('planLimitsForPlanId reads the same table', () => {
    expect(planLimitsForPlanId('seoranko_agency').crawlPagesPerRun).toBe(2000)
  })
})

describe('no metadata-based crawl page limits', () => {
  it('no source file reads crawl_pages_per_run / seoranko_crawl_pages for enforcement', () => {
    const root = resolve(__dirname, '../../..')
    let out = ''
    try {
      out = execFileSync(
        'grep',
        [
          '-rlE',
          'crawl_pages_per_run|seoranko_crawl_pages|crawlPagesStripeMetadataKey',
          'src',
          '--include=*.ts',
          '--include=*.tsx',
        ],
        { cwd: root, encoding: 'utf8' },
      )
    } catch (e) {
      // grep exits 1 when nothing matches — the expected case.
      const status = (e as { status?: number }).status
      if (status !== 1) throw e
    }
    const hits = out
      .split('\n')
      .filter(Boolean)
      // Tests may name the keys to prove they are ignored.
      .filter((f) => !/\.test\.tsx?$/.test(f))
    expect(hits).toEqual([])
  })
})
