import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SitePlatform } from '@/lib/site-fix-status'
import { platformStep } from './copy'
import { DAY, HOME, html, world } from './test-world'

beforeEach(() => void vi.spyOn(console, 'info').mockImplementation(() => undefined))
afterEach(() => vi.restoreAllMocks())

const NOINDEX = html('<meta name="robots" content="noindex">')
const BLOCK = { body: 'User-agent: *\nDisallow: /\n', headers: { 'content-type': 'text/plain' } }

describe('what to do, per platform', () => {
  const cases: Array<[SitePlatform, RegExp, RegExp]> = [
    ['wordpress', /Settings → Reading → “Discourage search engines from indexing this site”.*Rank Math or Yoast → Advanced → Robots/, /robots\.txt editor or a robots\.txt file in your site root/],
    ['shopify', /theme\.liquid.*seo\.hidden/, /robots\.txt\.liquid/],
    ['webflow', /Sitemap indexing/, /Site settings → SEO → Indexing/],
    ['wix', /“Let search engines index this page”/, /Robots\.txt Editor/],
  ]
  it.each(cases)('%s: one line in the noindex and robots.txt emails', async (platform, noindex, robots) => {
    for (const [line, breakIt] of [
      [noindex, (w: ReturnType<typeof world>) => (w.pages[HOME] = { body: NOINDEX })],
      [robots, (w: ReturnType<typeof world>) => (w.pages[`${HOME}robots.txt`] = BLOCK)],
    ] as const) {
      const w = world()
      w.prefs.platform = platform
      await w.day()
      breakIt(w)
      await w.day()
      expect(w.mails).toHaveLength(1)
      const [mail] = w.mails
      expect(mail.text.split('\n').filter((l) => line.test(l))).toHaveLength(1)
      expect(mail.html).toMatch(line)
      expect(mail.text).toContain('What to do: ')
    }
  })

  it('no line when the platform is unknown, has no confirmed setting, or the problem is another one', async () => {
    expect(platformStep('noindex', null)).toBeNull()
    expect(platformStep('noindex', 'squarespace')).toBeNull()
    expect(platformStep('site-down', 'wordpress')).toBeNull()
    const w = world()
    await w.day()
    w.pages[HOME] = { body: NOINDEX }
    await w.day()
    expect(w.mails[0].text).toContain('What to do: Remove the noindex rule.')
    expect(w.mails[0].text).not.toMatch(/WordPress|Shopify|Webflow|Wix/)
  })

  it('a recovery email carries no advice', async () => {
    const w = world()
    w.prefs.platform = 'wordpress'
    await w.day()
    w.pages[HOME] = { body: NOINDEX }
    await w.day()
    w.pages[HOME] = { body: html() }
    await w.day()
    expect(w.mails[1].subject).toMatch(/^Fixed/)
    expect(w.mails[1].text).not.toContain('Settings → Reading')
  })
})

describe('placeholder sites and addresses', () => {
  it('a reserved domain is never requested, logged once and raises nothing', async () => {
    const w = world()
    w.state.domain = 'safety-check.example'
    for (let i = 0; i < 4; i++) await w.day()
    expect(w.checks).toEqual([])
    expect([w.incidents, w.mails, w.warnings, w.errors]).toEqual([[], [], [], []])
    expect(console.info).toHaveBeenCalledTimes(1)
  })

  it('a domain that never resolved is skipped until it does', async () => {
    const w = world()
    w.resolves = false
    await w.run(4 * DAY)
    expect([w.checks, w.incidents, w.mails]).toEqual([[], [], []])
    w.resolves = true
    await w.run(DAY)
    expect(w.checks).toHaveLength(1)
  })

  it('a site we have reached before still raises the notice when its domain goes', async () => {
    const w = world()
    await w.day()
    w.resolves = false
    for (const url of Object.keys(w.pages)) w.pages[url] = { fail: 'getaddrinfo ENOTFOUND' }
    for (let i = 0; i < 4; i++) await w.day()
    expect(w.mails.map((m) => m.subject)).toEqual([expect.stringMatching(/couldn’t reach your site/)])
  })

  it('no email to a placeholder address; the alert is recorded as unsent', async () => {
    const w = world()
    w.email = 'qa@seoranko.test'
    await w.day()
    w.pages[HOME] = { body: NOINDEX }
    await w.day()
    expect(w.mails).toEqual([])
    expect(w.outbox[0]).toMatchObject({ status: 'unsent', reason: 'The account has a placeholder address' })
    expect(w.warnings).toEqual([])
  })
})
