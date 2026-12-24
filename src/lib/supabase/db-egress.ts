/**
 * Egress guard (Supabase FREE plan: 5 GB egress / month). No request path
 * may return more than 1 MB from the database: every response read through
 * the server Supabase clients is metered, and one above the limit logs a
 * warning naming the PostgREST path. Background work (crawl ticks, heartbeat,
 * cron) is marked with runAsBackgroundDbWork and is exempt.
 *
 * No Node-only imports here: this module is reachable from Edge middleware.
 * The background context lives in db-egress-background.ts (Node only), which
 * registers a getter on globalThis.
 */

export const DB_RESPONSE_WARN_BYTES = 1_048_576

type ContextGetter = () => string | undefined

export function dbEgressBackgroundLabel(): string | undefined {
  const g = (globalThis as { __seorankoDbEgressContext?: ContextGetter }).__seorankoDbEgressContext
  return g ? g() : undefined
}

export type EgressWarn = (info: { path: string; bytes: number; limit: number }) => void

const defaultWarn: EgressWarn = (info) => console.warn('[db-egress] response over 1 MB on a request path', info)

function pathOf(url: string): string {
  try {
    const u = new URL(url)
    // Table + select only — never ids or filter values.
    const select = u.searchParams.get('select')
    return `${u.pathname}${select ? `?select=${select.slice(0, 120)}` : ''}`
  } catch {
    return 'unknown'
  }
}

/** Counts the response body as it is read; warns past the limit on request paths. */
export function meterDbResponse(res: Response, url: string, warn: EgressWarn = defaultWarn): Response {
  if (dbEgressBackgroundLabel()) return res
  const declared = Number(res.headers.get('content-length') ?? NaN)
  if (Number.isFinite(declared)) {
    if (declared > DB_RESPONSE_WARN_BYTES) warn({ path: pathOf(url), bytes: declared, limit: DB_RESPONSE_WARN_BYTES })
    return res
  }
  if (!res.body) return res
  let bytes = 0
  let warned = false
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength
      if (!warned && bytes > DB_RESPONSE_WARN_BYTES) {
        warned = true
        warn({ path: pathOf(url), bytes, limit: DB_RESPONSE_WARN_BYTES })
      }
      controller.enqueue(chunk)
    },
  })
  return new Response(res.body.pipeThrough(counter), {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  })
}
