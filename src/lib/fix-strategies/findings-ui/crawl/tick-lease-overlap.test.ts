/**
 * Acceptance: two ticks fired at once for the same run → one does the work,
 * the other exits on the lease (tick_lease_until compare-and-set).
 */
import { describe, expect, it } from 'vitest'
import { runLeasedCrawlTick } from './tick-runner'

/** Same semantics as claim_run_tick: set lease only when unset or expired. */
function sqlLikeLease() {
  let leaseUntil: number | null = null
  return {
    async claim() {
      await new Promise((r) => setTimeout(r, 1)) // interleave like two requests
      const now = Date.now()
      if (leaseUntil != null && leaseUntil > now) return false
      leaseUntil = now + 260_000
      return true
    },
    async release() {
      leaseUntil = null
    },
  }
}

describe('crawl tick lease', () => {
  it('two simultaneous ticks: one works, the other exits on the lease', async () => {
    const lease = sqlLikeLease()
    const logs: string[] = []
    let ticks = 0
    const deps = {
      claim: lease.claim,
      release: lease.release,
      tick: async () => {
        ticks++
        await new Promise((r) => setTimeout(r, 20))
        return { done: false, processedThisTick: 20, status: 'running' }
      },
      chain: () => undefined,
      log: (line: string) => logs.push(line),
    }
    const [a, b] = await Promise.all([
      runLeasedCrawlTick('run-1', deps),
      runLeasedCrawlTick('run-1', deps),
    ])
    const outcomes = [a.outcome, b.outcome].sort()
    expect(outcomes).toEqual(['lease_held', 'ticked'])
    expect(ticks).toBe(1)
    expect(logs).toContain('[crawl-tick] lease held — another tick is running; exiting')
    expect(logs).toContain('[crawl-tick] lease claimed')
  })

  it('chains the next tick only after releasing the lease, and only when work remains', async () => {
    const lease = sqlLikeLease()
    const order: string[] = []
    const base = {
      claim: lease.claim,
      release: async () => {
        order.push('release')
        await lease.release()
      },
      chain: () => order.push('chain'),
      log: () => undefined,
    }
    await runLeasedCrawlTick('run-2', {
      ...base,
      tick: async () => ({ done: false, processedThisTick: 1, status: 'running' }),
    })
    expect(order).toEqual(['release', 'chain'])
    order.length = 0
    await runLeasedCrawlTick('run-2', {
      ...base,
      tick: async () => ({ done: true, processedThisTick: 1, status: 'complete' }),
    })
    expect(order).toEqual(['release'])
  })
})
