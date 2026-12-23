import { describe, expect, it, vi } from 'vitest'
import {
  POSTGREST_MAX_ROWS,
  flagPossiblyTruncatedRead,
  keysetAfterFilter,
  readAllKeyset,
  selectAllKeyset,
} from './keyset-paging'

type Row = { id: string; created_at: string }

/** 2,500 rows where 2,100 share one created_at (one batch insert) — the 2026-11-09 shape. */
function makeRows(): Row[] {
  const rows: Row[] = []
  for (let i = 0; i < 2500; i++) {
    const ts =
      i < 2100
        ? '2026-12-15T07:23:32.099669+00:00'
        : i < 2300
          ? '2026-12-15T07:24:00.000000+00:00'
          : '2026-12-15T07:25:00.000000+00:00'
    // ids deliberately not in insertion order
    const id = `00000000-0000-4000-8000-${String((i * 7919) % 2500).padStart(12, '0')}`
    rows.push({ id, created_at: ts })
  }
  return rows
}

/**
 * Fake PostgREST: applies the (created_at, id) keyset filter, ORDER BY, and
 * silently caps at max-rows exactly like the real Data API.
 */
function fakePostgrest(rows: Row[]) {
  return async ({ after, limit }: { after: { sort: string; id: string } | null; limit: number }) => {
    const sorted = [...rows].sort((a, b) =>
      a.created_at === b.created_at
        ? a.id.localeCompare(b.id)
        : a.created_at.localeCompare(b.created_at),
    )
    const filtered = after
      ? sorted.filter(
          (r) =>
            r.created_at > after.sort ||
            (r.created_at === after.sort && r.id > after.id),
        )
      : sorted
    return filtered.slice(0, Math.min(limit, POSTGREST_MAX_ROWS))
  }
}

describe('keyset paging', () => {
  it('a 2,500-row read with duplicate timestamps returns every row exactly once', async () => {
    const rows = makeRows()
    const out = await readAllKeyset({
      label: 'test',
      fetchPage: fakePostgrest(rows),
      cursorOf: (r) => ({ sort: r.created_at, id: r.id }),
    })
    expect(out).toHaveLength(2500)
    const ids = out.map((r) => r.id)
    expect(new Set(ids).size).toBe(2500)
    for (const r of rows) expect(ids).toContain(r.id)
  })

  it('an unpaged read of the same table is truncated at 1,000 — the bug this replaces', async () => {
    const page = await fakePostgrest(makeRows())({ after: null, limit: 100_000 })
    expect(page).toHaveLength(1000)
    expect(flagPossiblyTruncatedRead(page.length, 100_000, 'unpaged')).toBe(true)
  })

  it('page size above max-rows is clamped, so the loop never mistakes a capped page for the last page', async () => {
    const out = await readAllKeyset({
      label: 'clamp',
      pageSize: 5000,
      fetchPage: fakePostgrest(makeRows()),
      cursorOf: (r) => ({ sort: r.created_at, id: r.id }),
    })
    expect(out).toHaveLength(2500)
  })

  it('selectAllKeyset builds (sort, id) order and a strictly-after or-filter', async () => {
    const rows = makeRows()
    const fetch = fakePostgrest(rows)
    const calls: string[] = []
    const build = () => {
      let after: { sort: string; id: string } | null = null
      let lim = 0
      const q = {
        order: (col: string) => {
          calls.push(`order:${col}`)
          return q
        },
        gt: () => q,
        or: (f: string) => {
          calls.push(`or:${f}`)
          const m = f.match(/^created_at\.gt\."([^"]+)",and\(created_at\.eq\."[^"]+",id\.gt\."([^"]+)"\)$/)
          if (!m) throw new Error(`bad filter ${f}`)
          after = { sort: m[1]!, id: m[2]! }
          return q
        },
        limit: (n: number) => {
          lim = n
          return q
        },
        then: (resolve: (v: { data: Row[]; error: null }) => void) =>
          fetch({ after, limit: lim }).then((data) => resolve({ data, error: null })),
      }
      return q
    }
    const out = await selectAllKeyset<Row>({ build, label: 'jobs', sortColumn: 'created_at' })
    expect(out).toHaveLength(2500)
    expect(new Set(out.map((r) => r.id)).size).toBe(2500)
    expect(calls.filter((c) => c.startsWith('order:'))).toContain('order:id')
    expect(calls.some((c) => c.startsWith('or:'))).toBe(true)
  })

  it('quotes cursor values for the PostgREST logic tree', () => {
    expect(
      keysetAfterFilter('created_at', { sort: '2026-12-15T07:23:32+00:00', id: 'abc' }),
    ).toBe(
      'created_at.gt."2026-12-15T07:23:32+00:00",and(created_at.eq."2026-12-15T07:23:32+00:00",id.gt."abc")',
    )
  })

  it('guard logs an error only when a single read reaches the limit', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(flagPossiblyTruncatedRead(999, 1000, 'ok')).toBe(false)
    expect(spy).not.toHaveBeenCalled()
    expect(flagPossiblyTruncatedRead(1000, 1000, 'hit')).toBe(true)
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })
})
