/**
 * Test double for RecrawlOps: the recrawl "completes" on the first status
 * check, and reports each finding as observed or not per `observed`.
 */
import type { RecrawlOps } from './recrawl'

export function fakeRecrawlOps(
  opts: {
    observed?: (findingId: string) => boolean
    status?: string
    /** Default: every finding's evidence source was re-read. */
    sourceRefetched?: (findingId: string) => boolean
  } = {},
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
    async sourceCheck(findingId) {
      const refetched = opts.sourceRefetched ? opts.sourceRefetched(findingId) : true
      return {
        source: 'page' as const,
        sourceUrl: null,
        refetched,
        httpStatus: refetched ? 200 : null,
        detail: refetched ? 'page re-fetched by the recrawl' : 'page not fetched by the recrawl',
      }
    },
  }
}
