import { afterEach, describe, expect, it, vi } from 'vitest'

/** Lookups fail the way a database outage does. */
const failing = { subscriptions: false, complimentary_plans: false }
vi.mock('@/lib/supabase/service-role', () => ({
  createServiceRoleClient: () => ({
    from: (table: keyof typeof failing) => {
      const q = {
        select: () => q,
        eq: () => q,
        is: () => q,
        maybeSingle: async () => (failing[table] ? { data: null, error: { message: 'timeout' } } : { data: null, error: null }),
      }
      return q
    },
  }),
}))
const { PlanUnreadableError, planLimitsForUser } = await import('./entitlements')

afterEach(() => {
  failing.subscriptions = failing.complimentary_plans = false
  vi.restoreAllMocks()
})

describe('planLimitsForUser when a lookup fails', () => {
  it.each(['subscriptions', 'complimentary_plans'] as const)('%s: a stored decision never reads the outage as "free"', async (table) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    failing[table] = true
    await expect(planLimitsForUser({ userId: 'u', strict: true })).rejects.toThrow(PlanUnreadableError)
    // A one-off check still falls back to the free limits.
    expect((await planLimitsForUser({ userId: 'u' })).isFree).toBe(true)
  })

  it('no subscription and no grant is the free plan either way', async () => {
    expect((await planLimitsForUser({ userId: 'u', strict: true })).isFree).toBe(true)
  })
})
