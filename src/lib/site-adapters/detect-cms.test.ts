import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DETECT_CMS_TIMEOUT_MS, detectCMS, fingerprintPlatform } from './detect-cms'
import { SEORANKO_CRAWLER_USER_AGENT } from '../fix-strategies/findings-ui/crawl/crawler-identity'

function response(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers })
}

const WP_HTML =
  '<html><head><link rel="stylesheet" href="https://shop.example/wp-content/themes/x/style.css">' +
  '<script src="/wp-includes/js/jquery.js"></script></head><body></body></html>'
const NEXT_HTML =
  '<html><head><script src="/_next/static/chunks/main.js"></script></head>' +
  '<body><script id="__NEXT_DATA__" type="application/json">{}</script></body></html>'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('detectCMS — single detector', () => {
  it('detects WordPress with one GET, the shared crawler UA and the shared timeout', async () => {
    const fetchImpl = vi.fn(async () =>
      response(WP_HTML, 200, { link: '<https://shop.example/wp-json/>; rel="https://api.w.org/"' }),
    )
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    const r = await detectCMS('https://Shop.Example/some/page', fetchImpl as unknown as typeof fetch)
    expect(r).toMatchObject({ ok: true, platform: 'wordpress', domain: 'shop.example', httpStatus: 200 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://shop.example/')
    expect(init.method).toBe('GET')
    expect((init.headers as Record<string, string>)['User-Agent']).toBe(SEORANKO_CRAWLER_USER_AGENT)
    expect(timeoutSpy).toHaveBeenCalledWith(DETECT_CMS_TIMEOUT_MS)
  })

  it('detects Next.js on Vercel', async () => {
    const fetchImpl = vi.fn(async () =>
      response(NEXT_HTML, 200, { server: 'Vercel', 'x-vercel-id': 'lhr1::abc' }),
    )
    const r = await detectCMS('example.com', fetchImpl as unknown as typeof fetch)
    expect(r).toMatchObject({ ok: true, platform: 'nextjs', hosting: 'vercel' })
  })

  it('a non-200 homepage is a failure with reason and status, never "unknown"', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const blocked = await detectCMS('example.com', (async () => response('no', 403)) as unknown as typeof fetch)
    expect(blocked).toMatchObject({ ok: false, reason: 'blocked', httpStatus: 403 })
    const broken = await detectCMS('example.com', (async () => response('err', 503)) as unknown as typeof fetch)
    expect(broken).toMatchObject({ ok: false, reason: 'http_error', httpStatus: 503 })
    // One log line per failure with domain, status and reason.
    expect(warn).toHaveBeenCalledWith('[detect-cms] detection failed', {
      domain: 'example.com',
      status: 403,
      reason: 'blocked',
    })
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('timeouts and network errors are failures with null status', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const timeout = await detectCMS('example.com', (async () => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
    }) as unknown as typeof fetch)
    expect(timeout).toMatchObject({ ok: false, reason: 'timeout', httpStatus: null })
    const net = await detectCMS('example.com', (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch)
    expect(net).toMatchObject({ ok: false, reason: 'network_error', httpStatus: null })
  })

  it('refuses non-public targets without sending a request', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchImpl = vi.fn()
    expect(await detectCMS('localhost', fetchImpl as unknown as typeof fetch)).toMatchObject({ ok: false })
    expect(await detectCMS('127.0.0.1', fetchImpl as unknown as typeof fetch)).toMatchObject({ ok: false })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('a 200 page with no fingerprint is "unknown"', () => {
    expect(fingerprintPlatform('<html><body>hi</body></html>', new Headers()).platform).toBe('unknown')
  })
})

describe('exactly one CMS detection implementation', () => {
  it('no other source file fingerprints wp-content / cdn.shopify.com for platform detection', () => {
    const root = join(__dirname, '../..')
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const abs = join(dir, name)
        if (statSync(abs).isDirectory()) walk(abs)
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          const src = readFileSync(abs, 'utf8')
          if (/function detect(CMS|Platform)\b|detectCMS\s*=|\/api\/ranko\/detect-cms/.test(src)) hits.push(abs)
        }
      }
    }
    walk(root)
    expect(hits.map((h) => h.replace(root, ''))).toEqual(['/lib/site-adapters/detect-cms.ts'])
  })
})
