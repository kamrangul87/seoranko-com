/**
 * Regression: 13 autodun.com findings flapped resolved → regressed on an
 * unchanged site. Cause: listRunEmits paged run emits by created_at only, and
 * a batch insert gives thousands of rows the same created_at, so Postgres may
 * return tied rows in a different order for each range() page — rows near a
 * page boundary were read twice or skipped. A skipped emit = finding not
 * observed = resolved; the next crawl re-observed it = "regressed".
 *
 * Fixture: the real tie structure of run f0f217 (2026-11-09).
 */
import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import fixture from './__fixtures__/run-emits-tie-2026-11-09.json'
import { createSupabaseFindingsStore } from './supabase-store'

type Row = { id: string; run_id: string; created_at: string; payload: Record<string, unknown> }

const RUN = 'run-f0f217'

function buildRows(): Row[] {
  const rows: Row[] = []
  let n = 0
  fixture.groups.forEach((g, gi) => {
    const targets = fixture.targets.filter((t) => t.group === gi)
    for (let i = 0; i < g.count; i++) {
      const t = i < targets.length ? targets[i] : null
      // Spread targets through the group so some land past row 1000.
      const idx = n++
      rows.push({
        id: `00000000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
        run_id: RUN,
        created_at: g.createdAt,
        payload: t
          ? { ...t, emitIndex: idx }
          : { topicId: 'filler', kind: 'filler', pageUrl: `https://example.test/p${idx}`, emitIndex: idx },
      })
    }
  })
  // Move the targets deep into the tie group (positions ~1100–1800).
  const targetRows = rows.splice(0, fixture.targets.length)
  targetRows.forEach((r, k) => rows.splice(1100 + k * 170, 0, r))
  return rows
}

/** Deterministic PRNG so the "unspecified tie order" is reproducible. */
function shuffled<T>(arr: T[], seed: number): T[] {
  const a = [...arr]
  let s = seed
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648
    const j = s % (i + 1)
    ;[a[i], a[j]] = [a[j]!, a[i]!]
  }
  return a
}

/**
 * Minimal PostgREST-like fake: applies the requested ORDER BY keys; rows that
 * tie on every requested key come back in an arbitrary order that differs per
 * request (as Postgres may with a non-total sort).
 */
function fakeClient(rows: Row[]) {
  let request = 0
  const client = {
    from() {
      const orders: Array<keyof Row> = []
      let runId = ''
      let after: { sort: string; id: string } | null = null
      let afterId: string | null = null
      let lim = 1000
      const sortedPage = () => {
        request += 1
        const base = shuffled(
          rows.filter((r) => r.run_id === runId),
          request * 7919,
        )
        return base.sort((a, b) => {
          for (const k of orders) {
            const c = String(a[k]).localeCompare(String(b[k]))
            if (c !== 0) return c
          }
          return 0
        })
      }
      const q = {
        /** Keyset filter `created_at.gt."X",and(created_at.eq."X",id.gt."Y")`. */
        or(f: string) {
          const m = f.match(/^created_at\.gt\."([^"]+)",and\(created_at\.eq\."[^"]+",id\.gt\."([^"]+)"\)$/)
          if (!m) throw new Error(`unexpected or filter ${f}`)
          after = { sort: m[1]!, id: m[2]! }
          return q
        },
        limit(n: number) {
          lim = n
          return q
        },
        /** Keyset on the unique id: `id > Y` (index condition on (run_id, id)). */
        gt(_col: string, v: string) {
          afterId = v
          return q
        },
        then(resolve: (v: { data: unknown[]; error: null }) => void) {
          const a = after
          const page = sortedPage()
            .filter((r) => !a || r.created_at > a.sort || (r.created_at === a.sort && r.id > a.id))
            .filter((r) => !afterId || r.id > afterId)
            .slice(0, Math.min(lim, 1000)) // PostgREST max-rows
            .map((r) => ({ id: r.id, created_at: r.created_at, payload: r.payload }))
          resolve({ data: page, error: null })
        },
        select() {
          return q
        },
        eq(_col: string, v: string) {
          runId = v
          return q
        },
        order(col: keyof Row) {
          orders.push(col)
          return q
        },
        async range(from: number, to: number) {
          request += 1
          const base = shuffled(
            rows.filter((r) => r.run_id === runId),
            request * 7919,
          )
          const sorted = base.sort((a, b) => {
            for (const k of orders) {
              const c = String(a[k]).localeCompare(String(b[k]))
              if (c !== 0) return c
            }
            return 0 // tie on every requested key → keep the arbitrary order
          })
          return { data: sorted.slice(from, to + 1).map((r) => ({ payload: r.payload })), error: null }
        },
      }
      return q
    },
  }
  return client as unknown as SupabaseClient
}

async function readOldWay(client: SupabaseClient): Promise<Record<string, unknown>[]> {
  // The pre-fix query: ORDER BY created_at only.
  const out: Record<string, unknown>[] = []
  for (let from = 0; ; from += 1000) {
    const { data } = await (client.from('fix_strategies_run_emits') as unknown as {
      select: () => { eq: (c: string, v: string) => { order: (c: string) => { range: (a: number, b: number) => Promise<{ data: { payload: Record<string, unknown> }[] }> } } }
    })
      .select()
      .eq('run_id', RUN)
      .order('created_at')
      .range(from, from + 999)
    for (const r of data) out.push(r.payload)
    if (data.length < 1000) break
  }
  return out
}

describe('listRunEmits — total order across range() pages', () => {
  const rows = buildRows()

  it('fixture matches the stored run shape (2120 emits, 1876-row tie)', () => {
    expect(rows).toHaveLength(2120)
    expect(rows.filter((r) => r.created_at === fixture.groups[0]!.createdAt)).toHaveLength(1876)
  })

  it('reproduces the flap with created_at-only ordering: emits are skipped', async () => {
    const got = await readOldWay(fakeClient(rows))
    const seen = new Set(got.map((p) => p.emitIndex))
    expect(seen.size).toBeLessThan(rows.length) // duplicates in, others dropped
    const targetsSeen = rows
      .filter((r) => r.payload.topicId !== 'filler')
      .filter((r) => seen.has(r.payload.emitIndex)).length
    expect(targetsSeen).toBeLessThan(fixture.targets.length)
  })

  it('returns every emit exactly once with the fixed query (created_at, id)', async () => {
    const store = createSupabaseFindingsStore(fakeClient(rows))
    const got = await store.listRunEmits(RUN)
    expect(got).toHaveLength(rows.length)
    const idx = got.map((p) => (p as unknown as { emitIndex: number }).emitIndex)
    expect(new Set(idx).size).toBe(rows.length)
    for (const t of fixture.targets) {
      expect(got.some((p) => p.topicId === t.topicId && p.pageUrl === t.pageUrl)).toBe(true)
    }
  })
})
