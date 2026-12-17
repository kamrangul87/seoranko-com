/**
 * Test double for RecrawlOps: the recrawl "completes" on the first status
 * check, and reports each finding as observed or not per `observed`.
 */
import type { RecrawlOps } from './recrawl'

export function fakeRecrawlOps(
  opts: { observed?: (findingId: string) => boolean; status?: string } = {},
): RecrawlOps & { started: string[] } {
  const started: string[] = []
  return {
    started,
    async start({ siteId }) {
      const id = `recrawl-${siteId}-${started.length + 1}`
      started.push(id)
      return id
    },
    async status() {
      return { terminal: true, status: opts.status ?? 'complete', finishedAt: new Date().toISOString() }
    },
    async observed(findingId) {
      return opts.observed ? opts.observed(findingId) : false
    },
  }
}
