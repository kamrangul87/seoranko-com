import { describe, expect, it } from 'vitest'
import { pgJson, sanitisePgText, sha256OfOriginal } from './pg-text'

describe('Postgres-safe page text', () => {
  it('strips NUL and lone surrogates, counts what was removed', () => {
    const raw = 'a\u0000b\uD800c\uDC00d😀e'
    const r = sanitisePgText(raw)
    expect(r.text).toBe('abcd😀e')
    expect(r.sanitised).toBe(true)
    expect(r.removedChars).toBe(3)
    // JSON for jsonb no longer carries \\u0000 or a lone surrogate.
    expect(JSON.stringify(r.text)).not.toMatch(/\\u0000|\\ud800|\\udc00/i)
  })

  it('leaves clean text untouched', () => {
    expect(sanitisePgText('<html>ok — é</html>')).toEqual({
      text: '<html>ok — é</html>',
      sanitised: false,
      removedChars: 0,
    })
  })

  it('deep-sanitises jsonb payloads (emits, evidence values)', () => {
    expect(pgJson({ detail: 'x\u0000', list: ['y\u0000'], n: 1 })).toEqual({ detail: 'x', list: ['y'], n: 1 })
  })

  it('keeps a hash of the ORIGINAL body so evidence stays verifiable', () => {
    const raw = 'body\u0000with nul'
    expect(sha256OfOriginal(raw)).not.toBe(sha256OfOriginal(sanitisePgText(raw).text))
    expect(sha256OfOriginal(raw)).toMatch(/^[0-9a-f]{64}$/)
  })
})
