import { describe, expect, it, vi } from 'vitest'
import {
  alertOverdueScheduledCrawls,
  orderRecrawlCandidates,
  overdueScheduledCrawls,
  type RecrawlSite,
  type ScheduledRunLite,
} from './scheduled-recrawl-due'

const NOW = Date.parse('2026-12-28T08:05:00Z') // Monday
const site = (id: string, createdAt = '2026-09-01T00:00:00Z'): RecrawlSite => ({
  id,
  userId: 'u',
  domain: `${id}.example`,
  createdAt,
})
const run = (siteId: string, status: ScheduledRunLite['status'], createdAt: string): ScheduledRunLite => ({
  id: `${siteId}-${createdAt}`,
  siteId,
  status,
  createdAt,
  errorDetail: null,
})

describe('weekly crawl candidates', () => {
  it('leaves out sites that already ran, so later sites get a slot', () => {
    const sites = [site('a'), site('b'), site('c'), site('d')]
    const runs = [
      run('a', 'complete', '2026-12-28T07:00:51Z'),
      run('b', 'partial', '2026-12-28T07:02:06Z'),
      run('c', 'complete', '2026-12-21T07:00:00Z'),
    ]
    expect(orderRecrawlCandidates(sites, runs, NOW).map((s) => s.id)).toEqual(['d', 'c'])
  })

  it('resumes an unfinished run before starting another', () => {
    const runs = [run('b', 'running', '2026-12-28T07:15:00Z')]
    expect(orderRecrawlCandidates([site('a'), site('b')], runs, NOW).map((s) => s.id)).toEqual(['b', 'a'])
  })
})

describe('overdue scheduled crawls', () => {
  it('names a site that was due an hour ago and never started', () => {
    const runs = [run('a', 'complete', '2026-12-28T07:00:51Z')]
    expect(overdueScheduledCrawls([site('a'), site('b')], runs, NOW).map((s) => s.id)).toEqual(['b'])
  })

  it('stays quiet inside the hour, and for a site added after the slot', () => {
    expect(overdueScheduledCrawls([site('a')], [], Date.parse('2026-12-28T07:59:00Z'))).toEqual([])
    expect(overdueScheduledCrawls([site('a', '2026-12-28T07:30:00Z')], [], NOW)).toEqual([])
  })

  it('sends one event, once an hour', async () => {
    const capture = vi.fn()
    const load = vi.fn(async () => ({ sites: [site('a'), site('b')], runs: [] }))
    expect(await alertOverdueScheduledCrawls(NOW, load, capture)).toBe(2)
    expect(capture).toHaveBeenCalledTimes(1)
    expect(await alertOverdueScheduledCrawls(NOW + 60_000, load, capture)).toBe(0)
    expect(load).toHaveBeenCalledTimes(1)
  })
})
