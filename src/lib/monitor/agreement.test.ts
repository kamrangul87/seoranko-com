/** The monitor and the audit read the same page the same way. */
import { describe, expect, it } from 'vitest'
import { detectNoindexShouldIndex } from '@/lib/fix-strategies/topic-19/detect'
import { detectCanonicalTargetNot200 } from '@/lib/fix-strategies/topic-14/detect'
import { fetchAndInspectRobotsTxt, isPathAllowedFromInspection } from '@/lib/fix-strategies/shared/robots-txt-inspect'
import { BANNED_CLAIM_WORDS_RE } from '@/lib/copy-rules'
import { NEUTRAL, STATUS } from '@/design/tokens'
import { collect, readPage } from './collect'
import { alertCopy } from './copy'
import { canonicalPointsAway } from './evaluate'
import { nextCheckAt, slotMs } from './schedule'
import { forget, parseWatched } from './owner-view'
import { renderAlertEmail } from './email'
import type { IncidentKind } from './types'

import { vi } from 'vitest'
vi.mock('server-only', () => ({}))

const URL_ = 'https://shop.example/pricing'
const page = (head: string, body = '') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`
const read = (text: string, headers: Record<string, string> = {}) =>
  readPage(URL_, {
    ok: true,
    status: 200,
    url: URL_,
    finalUrl: URL_,
    text,
    headers: new Headers({ 'content-type': 'text/html', ...headers }),
    redirectHops: [URL_],
  })

describe('noindex', () => {
  it.each<[string, string, Record<string, string>, boolean]>([
    ['none', page(''), {}, false],
    ['meta robots', page('<meta name="robots" content="noindex, follow">'), {}, true],
    ['meta googlebot', page('<meta name="googlebot" content="NOINDEX">'), {}, true],
    ['content none', page('<meta name="robots" content="none">'), {}, true],
    ['in the body', page('', '<meta name="robots" content="noindex">'), {}, true],
    ['in a comment', page('<!-- <meta name="robots" content="noindex"> -->'), {}, false],
    ['header', page(''), { 'x-robots-tag': 'noindex' }, true],
    ['another bot', page('<meta name="bingbot" content="noindex">'), {}, false],
    ['index, follow', page('<meta name="robots" content="index, follow">'), {}, false],
  ])('%s', (_n, body, headers, expected) => {
    const mine = read(body, headers).noindex
    const audit = detectNoindexShouldIndex([
      { url: URL_, body, headers: new Headers({ 'content-type': 'text/html', ...headers }), inSitemap: true, repoNoindex: { noindex: true } as never },
    ])
    expect(mine).toBe(expected)
    expect(audit.suppressed.every((s) => s.verdict !== 'ok')).toBe(mine)
  })
})

describe('canonical', () => {
  it.each([
    ['none', '', false],
    ['itself', '<link rel="canonical" href="https://shop.example/pricing">', false],
    ['itself, relative', '<link rel="canonical" href="/pricing">', false],
    ['trailing slash', '<link rel="canonical" href="https://shop.example/pricing/">', false],
    ['another page', '<link rel="canonical" href="https://shop.example/">', true],
  ])('%s', async (_n, head, expected) => {
    expect(canonicalPointsAway(read(page(head)))).toBe(expected)
    const audit = await detectCanonicalTargetNot200([{ url: URL_, body: page(head), contentType: 'text/html' }], {
      deps: { fetch: async () => new Response(page(''), { status: 200, headers: { 'content-type': 'text/html' } }) },
    })
    expect(audit.findings.some((f) => f.kind === 'canonical/points-elsewhere')).toBe(expected)
  })
})

describe('robots.txt', () => {
  it.each([
    ['open', 'User-agent: *\nDisallow:', false],
    ['all blocked', 'User-agent: *\nDisallow: /', true],
    ['longest rule wins', 'User-agent: *\nDisallow: /\nAllow: /pricing', false],
    ['own group', 'User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /', false],
    ['wildcard', 'User-agent: *\nDisallow: /*cing$', true],
  ])('%s', async (_n, body, expected) => {
    const deps = { fetch: async () => new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } }) }
    const audit = isPathAllowedFromInspection(await fetchAndInspectRobotsTxt('https://shop.example', deps), 'Googlebot', '/pricing')
    const { values } = await collect(
      { homepage: 'https://shop.example/', scope: { pages: [], robots: true, sitemaps: [], tls: false }, baseline: { pages: { [URL_]: { url: URL_, status: 200 } }, sitemaps: {} }, knownSitemaps: [], dayNumber: 0 },
      {
        fetchUrl: async (url) => ({ ok: true, status: 200, url, finalUrl: url, text: body, headers: new Headers({ 'content-type': 'text/plain' }), redirectHops: [url] }),
        readTls: async (host) => ({ host }),
        sleep: async () => undefined,
      },
    )
    expect(values.robots?.blocked.map((b) => b.url)).toEqual(expected ? [URL_] : [])
    expect(audit.allowed).toBe(!expected)
  })
})

describe('schedule', () => {
  it('spreads sites over the day and keeps each on its own time', () => {
    const slots = Array.from({ length: 400 }, (_, i) => slotMs(`site-${i}`))
    expect(new Set(slots).size).toBeGreaterThan(80)
    const start = Date.parse('2026-03-02T09:00:00Z')
    const first = nextCheckAt('site-1', start, 1).getTime()
    const second = nextCheckAt('site-1', first + 60_000, 1).getTime()
    expect(second - first).toBe(86_400_000)
  })
})

describe('owner input', () => {
  it('accepts paths and full addresses on the site only', () => {
    expect(parseWatched('shop.example', ['/a', 'https://www.shop.example/b#x', '', '/', '/a'], 5)).toEqual([
      'https://shop.example/a',
      'https://www.shop.example/b',
    ])
    for (const bad of ['https://other.example/', 'https://shop.example.evil.example/', 'http://169.254.169.254/', 'javascript:alert(1)', 'https://shop.example:8080/']) {
      expect(() => parseWatched('shop.example', [bad], 5)).toThrow(/not a page/)
    }
    expect(() => parseWatched('shop.example', ['/a', '/b'], 1)).toThrow(/plan watches 1 page/)
  })

  it('"intentional" forgets only what the alert was about', () => {
    const b = { pages: { a: { url: 'a', status: 200 }, b: { url: 'b', status: 200 } }, sitemaps: { s: { count: 3 } }, robots: { state: 'ok' as const, hash: 'h', blocked: [], ai: [] } }
    expect(Object.keys(forget(b, { kind: 'noindex', evidence: [{ url: 'a', before: '', after: '' }] })!.pages)).toEqual(['b'])
    expect(forget(b, { kind: 'robots-blocks', evidence: [] })!.robots).toBeUndefined()
    expect(b.robots).toBeDefined()
  })
})

describe('copy', () => {
  const kinds: IncidentKind[] = ['site-down', 'page-error', 'redirect', 'noindex', 'canonical', 'robots-blocks', 'robots-error', 'sitemap-error', 'sitemap-shrunk', 'tls-14', 'tls-3', 'tls-expired', 'ai-blocked', 'unreachable']
  it.each(kinds)('%s claims nothing about results', (kind) => {
    const c = alertCopy({ kind, domain: 'shop.example', evidence: [{ url: 'https://shop.example/', before: 'x', after: 'y' }] })
    expect(Object.values(c).join(' ')).not.toMatch(BANNED_CLAIM_WORDS_RE)
  })

  it('uses only design tokens for colour and escapes site text', () => {
    const { html } = renderAlertEmail({
      kind: 'opened',
      domain: 'shop.example',
      siteId: 's',
      appUrl: 'https://app.example',
      unsubscribeUrl: 'https://app.example/unsubscribe/t',
      items: [
        {
          event: 'opened',
          incident: { id: 'i', site_id: 's', user_id: 'u', kind: 'canonical', severity: 'warning', subject: 'x', evidence: [{ url: 'https://shop.example/"><script>', before: 'a', after: '<img src=x onerror=1>' }], first_seen_at: '2026-01-01T00:00:00Z', confirmed_at: '2026-01-01T00:10:00Z', last_seen_at: '2026-01-01T00:10:00Z', closed_at: null, resolution: null, recovery: null },
        },
      ],
    })
    expect(html).not.toMatch(/<script|<img/)
    const allowed = new Set([...Object.values(NEUTRAL), ...Object.values(STATUS).flatMap((s) => [s.fg, s.bg])] as string[])
    for (const [hex] of html.matchAll(/#[0-9A-Fa-f]{6}\b/g)) expect(allowed).toContain(hex)
  })
})
