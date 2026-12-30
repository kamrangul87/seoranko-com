import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SEORANKO_CRAWLER_USER_AGENT } from '@/lib/fix-strategies/findings-ui/crawl/crawler-identity'
import { closeCrawlRenderBrowser, renderPageHtml } from './render'

const h = vi.hoisted(() => ({ status: 200, agents: [] as string[] }))
vi.mock('puppeteer-core', () => ({
  default: {
    launch: async () => ({
      newPage: async () => ({
        setDefaultNavigationTimeout: () => undefined,
        setUserAgent: async (ua: string) => void h.agents.push(ua),
        setRequestInterception: async () => undefined,
        on: () => undefined,
        goto: async () => ({ ok: () => h.status < 300, status: () => h.status }),
        content: async () => '<html><h1>x</h1></html>',
        close: async () => undefined,
      }),
      close: async () => undefined,
    }),
  },
}))

describe('page render', () => {
  beforeEach(() => {
    vi.stubEnv('CRAWL_RENDER_DISABLED', '0')
    vi.stubEnv('CHROME_PATH', '/fake/chrome')
    h.agents = []
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await closeCrawlRenderBrowser()
  })

  it('opens pages as the crawler, not as a second identity', async () => {
    h.status = 200
    expect(await renderPageHtml('https://autodun.com/')).toMatchObject({ ok: true })
    expect(h.agents).toEqual([SEORANKO_CRAWLER_USER_AGENT])
  })

  it('an error page is a failed render, never the page', async () => {
    h.status = 502
    expect(await renderPageHtml('https://autodun.com/')).toMatchObject({ ok: false, error: 'http_502' })
  })
})
