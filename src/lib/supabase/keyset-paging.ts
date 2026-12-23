/**
 * Keyset pagination for PostgREST reads that can exceed the API max-rows cap.
 *
 * Why: Supabase's Data API returns at most `max-rows` (1,000 on this project)
 * rows per request and says nothing when it truncates. Unpaged reads in the
 * crawl store silently stopped at 1,000 rows (the 15 Dec 2026 minsofurniture
 * run: 1,969 url jobs, run row said discovered = crawled = 1,000). Offset
 * paging (`range`) is not enough either: with ties on the sort column Postgres
 * may return tied rows in a different order for each page, so rows near a page
 * boundary are read twice or skipped (the 2026-11-09 emit flap).
 *
 * Rule: order by (sortColumn, id) and fetch the next page strictly after the
 * last (sortValue, id) seen. `id` is unique, so the order is total and every
 * row is returned exactly once even when thousands share one timestamp.
 */

/** PostgREST `max-rows` on this project (Supabase default). */
export const POSTGREST_MAX_ROWS = 1000

/** Default page size for keyset reads. Must be ≤ POSTGREST_MAX_ROWS. */
export const KEYSET_PAGE_SIZE = 1000

/** Smaller page for reads that carry page bodies (body_html), to stay under statement timeouts. */
export const KEYSET_PAGE_SIZE_WITH_BODIES = 100

export type KeysetCursor = { sort: string; id: string }

export type KeysetPageRequest = {
  after: KeysetCursor | null
  limit: number
}

/**
 * Core loop, independent of Supabase so it can be tested against a fake that
 * behaves like PostgREST (cap at max-rows, ties on the sort column).
 */
export async function readAllKeyset<T>(input: {
  fetchPage: (req: KeysetPageRequest) => Promise<T[]>
  cursorOf: (row: T) => KeysetCursor
  pageSize?: number
  label: string
}): Promise<T[]> {
  const pageSize = Math.min(
    Math.max(1, Math.floor(input.pageSize ?? KEYSET_PAGE_SIZE)),
    POSTGREST_MAX_ROWS,
  )
  const out: T[] = []
  let after: KeysetCursor | null = null
  // Hard stop far above any real table slice we read, so a fetcher that
  // ignores the cursor cannot loop forever.
  for (let page = 0; page < 100_000; page++) {
    const rows = await input.fetchPage({ after, limit: pageSize })
    if (rows.length > pageSize) {
      throw new Error(
        `[keyset-paging] ${input.label}: page returned ${rows.length} rows for limit ${pageSize}`,
      )
    }
    out.push(...rows)
    if (rows.length < pageSize) return out
    const next = input.cursorOf(rows[rows.length - 1]!)
    if (after && next.sort === after.sort && next.id === after.id) {
      throw new Error(`[keyset-paging] ${input.label}: cursor did not advance`)
    }
    after = next
  }
  throw new Error(`[keyset-paging] ${input.label}: page limit exceeded`)
}

/**
 * Guard for reads that are deliberately NOT paged: when a single response
 * comes back with exactly the cap, it was almost certainly truncated.
 * Logs an error (Sentry picks up console.error) and returns true.
 */
export function flagPossiblyTruncatedRead(
  rowCount: number,
  limit: number,
  label: string,
): boolean {
  if (rowCount >= limit || rowCount >= POSTGREST_MAX_ROWS) {
    console.error('[paging-guard] unpaged read hit the row limit — result may be truncated', {
      label,
      rowCount,
      limit,
    })
    return true
  }
  return false
}

/** Minimal structural view of a supabase-js filter builder (thenable). */
type KeysetQuery = {
  order(column: string, opts?: { ascending?: boolean }): KeysetQuery
  gt(column: string, value: string): KeysetQuery
  or(filters: string): KeysetQuery
  limit(n: number): KeysetQuery
} & PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>

/** PostgREST logic-tree value, double-quoted so ':' '+' ',' '()' are safe. */
function pgrstQuote(v: string): string {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** The `or=` filter for "strictly after (sort, id)" in ascending order. */
export function keysetAfterFilter(sortColumn: string, after: KeysetCursor): string {
  const s = pgrstQuote(after.sort)
  const id = pgrstQuote(after.id)
  return `${sortColumn}.gt.${s},and(${sortColumn}.eq.${s},id.gt.${id})`
}

/**
 * Read every row of a Supabase query with keyset pagination.
 *
 * `build` must return a FRESH filtered query (from().select().eq()…) each call,
 * selecting `id` and `sortColumn`. Ordering is ascending (sortColumn, id);
 * callers needing another order sort in memory.
 */
export async function selectAllKeyset<T extends Record<string, unknown>>(input: {
  build: () => unknown
  label: string
  /** NOT NULL column to order by before the id tiebreaker. Default 'id' only. */
  sortColumn?: string
  pageSize?: number
}): Promise<T[]> {
  const sortColumn = input.sortColumn ?? 'id'
  return readAllKeyset<T>({
    label: input.label,
    pageSize: input.pageSize,
    cursorOf: (row) => {
      const id = row.id
      if (id == null) {
        throw new Error(`[keyset-paging] ${input.label}: rows must select id`)
      }
      const sort = sortColumn === 'id' ? String(id) : row[sortColumn]
      if (sort == null) {
        throw new Error(
          `[keyset-paging] ${input.label}: rows must select non-null ${sortColumn}`,
        )
      }
      return { sort: String(sort), id: String(id) }
    },
    fetchPage: async ({ after, limit }) => {
      let q = input.build() as KeysetQuery
      if (sortColumn === 'id') {
        q = q.order('id', { ascending: true })
        if (after) q = q.gt('id', after.id)
      } else {
        q = q.order(sortColumn, { ascending: true }).order('id', { ascending: true })
        if (after) q = q.or(keysetAfterFilter(sortColumn, after))
      }
      const { data, error } = await q.limit(limit)
      if (error) throw new Error(error.message)
      return (data ?? []) as T[]
    },
  })
}

/** Split an array into fixed-size chunks (for `.in(...)` filters and batch writes). */
export function chunked<T>(items: T[], size: number): T[][] {
  const n = Math.max(1, Math.floor(size))
  const out: T[][] = []
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n))
  return out
}
