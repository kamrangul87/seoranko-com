/**
 * Sentry, 24 Dec ~09:00: "canceling statement due to statement timeout" in
 * listRunsForSite ← GET /api/fix-strategies/findings. The Audit page read
 * every run of the site with select=* (link_graph ≈ 2.6 MB, sitemap
 * inspection, coverage notes) on every 5 s poll, and every getRun / PATCH
 * returned the same heavy row.
 */
import { describe, expect, it } from 'vitest'
import { createSupabaseFindingsStore, JOB_BODY_BATCH, RUN_LIGHT_COLUMNS } from './supabase-store'
import { AUDIT_TERMINAL_RUNS } from './store'

type Call = { table: string; select?: string; filters: string[]; order?: string; limit?: number; method: string }

/** Records every query shape; answers with empty rows. */
function recordingClient() {
  const calls: Call[] = []
  const client = {
    from(table: string) {
      const call: Call = { table, filters: [], method: 'select' }
      calls.push(call)
      const q: Record<string, unknown> = {}
      const chain = (name: string) => (...args: unknown[]) => {
        call.filters.push(`${name}:${JSON.stringify(args)}`)
        return q
      }
      Object.assign(q, {
        select: (cols: string) => {
          call.select = cols
          return q
        },
        update: () => {
          call.method = 'update'
          return q
        },
        eq: chain('eq'),
        in: chain('in'),
        neq: chain('neq'),
        is: chain('is'),
        order: (col: string, opts?: { ascending?: boolean }) => {
          call.order = `${col} ${opts?.ascending === false ? 'desc' : 'asc'}`
          return q
        },
        limit: (n: number) => {
          call.limit = n
          return q
        },
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: { id: 'r', user_id: 'u', origin: 'o', status: 'running', created_at: 'x', updated_at: 'x' }, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null }),
      })
      return q
    },
  }
  return { client, calls }
}

const HEAVY = ['link_graph', 'sitemap_inspection']

describe('crawl-run reads are bounded and light', () => {
  it('RUN_LIGHT_COLUMNS never includes the large JSON', () => {
    const cols = RUN_LIGHT_COLUMNS.split(',').map((c) => c.trim())
    for (const h of HEAVY) expect(cols).not.toContain(h)
    expect(cols).toEqual(expect.arrayContaining(['id', 'status', 'coverage_notes', 'post_crawl_phase', 'no_progress_ticks', 'post_crawl_phase_ms']))
  })

  it('the Audit page reads the latest run (LIMIT 1) and recent finished runs (LIMIT 10), newest first, light columns', async () => {
    const { client, calls } = recordingClient()
    const store = createSupabaseFindingsStore(client as never)
    await store.latestRunsForAudit({ siteId: 'site-1' })
    expect(calls).toHaveLength(2)
    for (const c of calls) {
      expect(c.table).toBe('fix_strategies_crawl_runs')
      expect(c.select).toBe(RUN_LIGHT_COLUMNS)
      expect(c.order).toBe('created_at desc')
      expect(c.filters).toContain('eq:["site_id","site-1"]')
    }
    expect(calls.map((c) => c.limit).sort()).toEqual([1, AUDIT_TERMINAL_RUNS].sort())
  })

  it('getRun, updateRun and updateActiveRun never select or return the large JSON', async () => {
    const { client, calls } = recordingClient()
    const store = createSupabaseFindingsStore(client as never)
    await store.getRun('r')
    await store.updateRun('r', { progressPhase: 'post_crawl' })
    await store.updateActiveRun('r', { progressPhase: 'post_crawl' })
    expect(calls.map((c) => c.select)).toEqual([RUN_LIGHT_COLUMNS, RUN_LIGHT_COLUMNS, RUN_LIGHT_COLUMNS])
  })

  it('run lists and the active-run guard are bounded', async () => {
    const { client, calls } = recordingClient()
    const store = createSupabaseFindingsStore(client as never)
    await store.listRunsForSite('s')
    await store.listRunsForDetectOrigin('u', 'https://x.test')
    await store.listActiveRuns({ siteId: 's' })
    for (const c of calls) {
      expect(c.select).toBe(RUN_LIGHT_COLUMNS)
      expect(c.limit).toBeLessThanOrEqual(50)
      expect(c.order).toBe('created_at desc')
    }
    expect(calls[2]!.filters).toContain('in:["status",["queued","running"]]')
  })

  it(`page HTML is fetched by id, at most ${JOB_BODY_BATCH} rows per statement`, async () => {
    const { client, calls } = recordingClient()
    const store = createSupabaseFindingsStore(client as never)
    const ids = Array.from({ length: 167 }, (_, i) => `job-${i}`)
    await store.listJobBodies('run', ids)
    expect(calls).toHaveLength(Math.ceil(167 / JOB_BODY_BATCH))
    for (const c of calls) {
      expect(c.select).toBe('id, body_html')
      const inFilter = c.filters.find((f) => f.startsWith('in:'))!
      expect((JSON.parse(inFilter.slice(3)) as [string, string[]])[1].length).toBeLessThanOrEqual(JOB_BODY_BATCH)
    }
  })
})
