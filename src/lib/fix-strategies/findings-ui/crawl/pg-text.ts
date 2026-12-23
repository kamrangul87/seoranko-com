/**
 * Make page text storable in Postgres `text` / `jsonb`.
 *
 * Postgres rejects U+0000 in text, and jsonb rejects the `\u0000` escape and
 * unpaired UTF-16 surrogates with "unsupported Unicode escape sequence". On
 * 15 Dec 2026 that error lost 522 of 1,969 pages (26 %) of a WooCommerce crawl:
 * the failed write left no body, no emits and no verdict for those URLs.
 *
 * We strip only what Postgres cannot store and keep a sha256 of the ORIGINAL
 * bytes so stored evidence stays verifiable against what the server sent.
 */

import { createHash } from 'crypto'

/** NUL plus lone surrogates (high not followed by low, or low not preceded by high). */
// eslint-disable-next-line no-control-regex
const PG_UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

export type PgTextResult = {
  text: string
  /** True when at least one character was removed. */
  sanitised: boolean
  /** Number of UTF-16 code units removed. */
  removedChars: number
}

export function sanitisePgText(input: string): PgTextResult {
  if (!input) return { text: input, sanitised: false, removedChars: 0 }
  let removed = 0
  const text = input.replace(PG_UNSTORABLE, (m) => {
    removed += m.length
    return ''
  })
  return { text, sanitised: removed > 0, removedChars: removed }
}

/** Strip unstorable characters from a nullable string (no bookkeeping). */
export function pgText(input: string | null | undefined): string | null {
  if (input == null) return null
  return sanitisePgText(input).text
}

/** Deep-sanitise every string inside a JSON-like value bound for jsonb. */
export function pgJson<T>(value: T): T {
  if (typeof value === 'string') return sanitisePgText(value).text as unknown as T
  if (Array.isArray(value)) return value.map((v) => pgJson(v)) as unknown as T
  if (value && typeof value === 'object') {
    if (value instanceof Date) return value
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[sanitisePgText(k).text] = pgJson(v)
    }
    return out as T
  }
  return value
}

/** sha256 hex of the original body. Bytes when we have them, else UTF-8 of the string. */
export function sha256OfOriginal(body: string | Uint8Array): string {
  const h = createHash('sha256')
  if (typeof body === 'string') h.update(body, 'utf8')
  else h.update(body)
  return h.digest('hex')
}
