import { describe, expect, it } from 'vitest'
import { AI_CRAWLERS, EMAIL_DAILY_LIMIT, MAX_REQUESTS_PER_CHECK } from './constants'
import type { IncidentKind } from './types'
import { DAY, DOMAIN, HOME, PRICING, SITEMAP, html, sitemapOf, world } from './test-world'

type World = ReturnType<typeof world>
const MIN = 60_000
const ROBOTS = `${HOME}robots.txt`
const robots = (body: string) => ({ body, headers: { 'content-type': 'text/plain' } })
const NOINDEX = html('<meta name="robots" content="noindex">')

const cases: Array<{ name: string; kind: IncidentKind; severity: string; breakIt: (w: World) => void; subject: RegExp; fixed: RegExp }> = [
  {
    name: 'noindex on the homepage',
    kind: 'noindex',
    severity: 'critical',
    breakIt: (w) => (w.pages[HOME] = { body: NOINDEX }),
    subject: /^shop\.seoranko-demo\.com: your homepage is now blocked from Google \(noindex\)$/,
    fixed: /^Fixed: shop\.seoranko-demo\.com homepage is indexable again$/,
  },
  {
    name: 'X-Robots-Tag noindex on a watched page',
    kind: 'noindex',
    severity: 'warning',
    breakIt: (w) => (w.pages[PRICING] = { body: html(), headers: { 'content-type': 'text/html', 'x-robots-tag': 'noindex' } }),
    subject: /^shop\.seoranko-demo\.com: \/pricing is now blocked from Google/,
    fixed: /^Fixed: shop\.seoranko-demo\.com \/pricing is indexable again$/,
  },
  {
    name: 'robots.txt blocks everything',
    kind: 'robots-blocks',
    severity: 'critical',
    breakIt: (w) => (w.pages[ROBOTS] = robots('User-agent: *\nDisallow: /\n')),
    subject: /^shop\.seoranko-demo\.com: robots\.txt now blocks Google from your homepage$/,
    fixed: /^Fixed: shop\.seoranko-demo\.com robots\.txt no longer blocks the homepage$/,
  },
  {
    name: 'robots.txt blocks one watched page',
    kind: 'robots-blocks',
    severity: 'warning',
    breakIt: (w) => (w.pages[ROBOTS] = robots(`User-agent: *\nDisallow: /pricing\nSitemap: ${SITEMAP}\n`)),
    subject: /robots\.txt now blocks Google from \/pricing$/,
    fixed: /robots\.txt no longer blocks \/pricing$/,
  },
  {
    name: 'robots.txt returns 503',
    kind: 'robots-error',
    severity: 'critical',
    breakIt: (w) => (w.pages[ROBOTS] = { status: 503 }),
    subject: /robots\.txt is returning a server error \(HTTP 503\)$/,
    fixed: /robots\.txt is loading again$/,
  },
  {
    name: 'the sitemap is gone',
    kind: 'sitemap-error',
    severity: 'warning',
    breakIt: (w) => (w.pages[SITEMAP] = { status: 404 }),
    subject: /your sitemap stopped working \(HTTP 404\)$/,
    fixed: /sitemap is working again$/,
  },
  {
    name: 'the sitemap is an HTML page',
    kind: 'sitemap-error',
    severity: 'warning',
    breakIt: (w) => (w.pages[SITEMAP] = { body: html() }),
    subject: /your sitemap stopped working \(Not a valid sitemap\)$/,
    fixed: /sitemap is working again$/,
  },
  {
    name: 'the sitemap loses more than 30% of its URLs',
    kind: 'sitemap-shrunk',
    severity: 'warning',
    breakIt: (w) => (w.pages[SITEMAP] = { body: sitemapOf(13), headers: { 'content-type': 'application/xml' } }),
    subject: /your sitemap lost many of its pages \(20 listed before, 13 listed now\)$/,
    fixed: /sitemap lists its pages again$/,
  },
  {
    name: 'the homepage returns 500',
    kind: 'site-down',
    severity: 'critical',
    breakIt: (w) => (w.pages[HOME] = { status: 500 }),
    subject: /your site is not loading \(HTTP 500\)$/,
    fixed: /^Fixed: shop\.seoranko-demo\.com is loading again$/,
  },
  {
    name: 'a watched page returns 404',
    kind: 'page-error',
    severity: 'warning',
    breakIt: (w) => (w.pages[PRICING] = { status: 404 }),
    subject: /\/pricing is returning an error \(HTTP 404\)$/,
    fixed: /\/pricing is loading again$/,
  },
  {
    name: 'a watched page redirects somewhere else',
    kind: 'redirect',
    severity: 'warning',
    breakIt: (w) => (w.pages[PRICING] = { to: HOME }),
    subject: /\/pricing now redirects to a different page$/,
    fixed: /\/pricing no longer redirects elsewhere$/,
  },
  {
    name: 'a canonical on another host',
    kind: 'canonical',
    severity: 'warning',
    breakIt: (w) => (w.pages[HOME] = { body: html('<link rel="canonical" href="https://staging.example/">') }),
    subject: /your homepage now names a different page as the original \(canonical\)$/,
    fixed: /homepage is the canonical again$/,
  },
  {
    name: 'the certificate is about to expire',
    kind: 'tls-3',
    severity: 'warning',
    breakIt: (w) => (w.tls = { host: DOMAIN, validTo: new Date(w.now() + 3.5 * DAY).toISOString() }),
    subject: /your security certificate expires within 3 days$/,
    fixed: /security certificate is renewed$/,
  },
]

describe('a break is confirmed, emailed once, and closed when it recovers', () => {
  it.each(cases)('$name', async ({ kind, severity, breakIt, subject, fixed }) => {
    const w = world()
    await w.day()
    expect(w.state.baseline).not.toBeNull()
    await w.day()
    expect([w.incidents, w.mails]).toEqual([[], []])

    const healthy = { ...w.pages }
    const tls = w.tls
    breakIt(w)
    w.advance(Date.parse(w.state.next_check_at) - w.now())
    await w.tick()
    expect(w.incidents).toEqual([]) // seen once: nobody is told yet
    w.advance(15 * MIN)
    await w.tick()
    expect(w.incidents.map((i) => [i.kind, i.severity])).toEqual([[kind, severity]])
    expect(w.mails).toHaveLength(1)
    expect(w.mails[0].subject).toMatch(subject)

    await w.day()
    expect(w.incidents).toHaveLength(1)
    expect(w.mails).toHaveLength(1) // still open: no second email

    for (const k of Object.keys(w.pages)) delete w.pages[k]
    Object.assign(w.pages, healthy)
    w.tls = tls
    await w.day()
    expect(w.open()).toEqual([])
    expect(w.incidents[0].resolution).toBe('recovered')
    expect(w.mails).toHaveLength(2)
    expect(w.mails[1].subject).toMatch(fixed)
    await w.day()
    expect(w.mails).toHaveLength(2)
    expect(w.errors).toEqual([])
  })
})

describe('no false alarms', () => {
  it('a break that is gone within ten minutes alerts nobody', async () => {
    const w = world()
    await w.day()
    const ok = w.pages[HOME]
    w.pages[HOME] = { body: NOINDEX }
    w.advance(Date.parse(w.state.next_check_at) - w.now())
    await w.tick()
    expect(w.state.pending).toHaveLength(1)
    w.pages[HOME] = ok
    w.advance(5 * MIN)
    expect((await w.tick()).checked).toEqual([]) // not before ten minutes
    w.advance(10 * MIN)
    await w.tick()
    expect(w.checks.at(-1)?.kind).toBe('confirm')
    expect([w.state.pending, w.incidents, w.mails]).toEqual([[], [], []])
  })

  it.each([
    ['network error', { fail: 'fetch failed' }],
    ['rate limit', { status: 429 }],
    ['bot challenge', { status: 403, headers: { 'cf-mitigated': 'challenge' } }],
  ])('%s: "couldn’t check", never a break', async (_n, reply) => {
    const w = world()
    await w.day()
    for (const url of [HOME, PRICING, ROBOTS, SITEMAP]) w.pages[url] = reply
    await w.day()
    expect(w.checks.at(-1)?.outcome).toBe('unreachable')
    expect([w.state.pending, w.incidents, w.mails]).toEqual([[], [], []])
  })

  it('three days without an answer give one notice, and one when it answers again', async () => {
    const w = world()
    await w.day()
    const home = w.pages[HOME]
    w.pages[HOME] = { fail: 'connect ETIMEDOUT' }
    await w.day()
    await w.day()
    expect(w.mails).toHaveLength(0)
    await w.day()
    expect(w.mails.map((m) => m.subject)).toEqual([`${DOMAIN}: we couldn’t reach your site`])
    await w.day()
    expect(w.mails).toHaveLength(1)
    w.pages[HOME] = home
    await w.day()
    expect(w.mails.map((m) => m.subject)[1]).toBe(`Fixed: ${DOMAIN} can be reached again`)
  })

  it('repeated checks on one day count as one day', async () => {
    const w = world({ start: '2026-03-02T01:00:00Z' })
    await w.day()
    w.pages[HOME] = { fail: 'x' }
    for (let i = 0; i < 4; i++) {
      w.state.next_check_at = new Date(w.now()).toISOString()
      await w.tick()
      w.advance(15 * MIN)
    }
    expect(w.state.unreachable_days).toBe(1)
    expect(w.incidents).toEqual([])
  })

  it('a site we never reached does not alert', async () => {
    const w = world()
    w.pages[HOME] = { fail: 'getaddrinfo ENOTFOUND' }
    for (let i = 0; i < 5; i++) await w.day()
    expect(w.incidents).toEqual([])
  })

  it('what was already so at the baseline is not a break', async () => {
    const w = world()
    w.pages[PRICING] = { body: NOINDEX }
    await w.day()
    await w.day()
    expect(w.incidents).toEqual([])
    // Once it is healthy it is protected.
    w.pages[PRICING] = { body: html() }
    await w.day()
    w.pages[PRICING] = { body: NOINDEX }
    await w.day()
    expect(w.incidents).toHaveLength(1)
  })

  it('an unreachable confirmation is tried again, not guessed', async () => {
    const w = world()
    await w.day()
    w.pages[HOME] = { body: NOINDEX }
    w.advance(Date.parse(w.state.next_check_at) - w.now())
    await w.tick()
    w.pages[HOME] = { fail: 'x' }
    w.advance(15 * MIN)
    await w.tick()
    expect(w.incidents).toEqual([])
    w.pages[HOME] = { body: NOINDEX }
    w.advance(15 * MIN)
    await w.tick()
    expect(w.incidents).toHaveLength(1)
  })

  it('an open incident is not closed by a check that got no answer', async () => {
    const w = world()
    await w.day()
    w.pages[HOME] = { body: NOINDEX }
    await w.day()
    w.pages[HOME] = { fail: 'x' }
    await w.day()
    expect(w.open()).toHaveLength(1)
    expect(w.mails).toHaveLength(1)
  })

  it('a page added to the list later starts its own baseline', async () => {
    const watched = [PRICING]
    const w = world({ watched })
    await w.day()
    w.pages[`${HOME}private/x`] = { body: NOINDEX }
    watched.push(`${HOME}private/x`)
    await w.day()
    await w.day()
    expect(w.incidents).toEqual([])
  })
})

describe('one problem, one incident', () => {
  it('noindex on every page is one incident and one email', async () => {
    const w = world()
    await w.day()
    w.pages[HOME] = { body: NOINDEX }
    w.pages[PRICING] = { body: NOINDEX }
    await w.day()
    expect(w.incidents).toHaveLength(1)
    expect(w.incidents[0].evidence.map((e) => e.url)).toEqual([HOME, PRICING])
    expect(w.mails.map((m) => m.subject)).toEqual([`${DOMAIN}: your homepage and 1 more page are now blocked from Google (noindex)`])
    // Half fixed is not fixed.
    w.pages[HOME] = { body: html() }
    await w.day()
    expect(w.open()).toHaveLength(1)
  })

  it('a whole site returning 500 is one incident', async () => {
    const w = world()
    await w.day()
    for (const u of [HOME, PRICING, ROBOTS, SITEMAP]) w.pages[u] = { status: 500 }
    await w.day()
    expect(w.incidents.map((i) => i.kind)).toEqual(['site-down'])
    expect(w.mails).toHaveLength(1)
  })

  it('one reminder after three days', async () => {
    const w = world()
    await w.day()
    w.pages[HOME] = { body: NOINDEX }
    await w.day()
    for (let i = 0; i < 8; i++) await w.day()
    expect(w.mails.map((m) => m.subject.split(':')[0])).toEqual([DOMAIN, 'Still open'])
  })

  it('certificate: 14 days, 3 days and expired each alert once', async () => {
    const w = world()
    await w.day()
    w.tls = { host: DOMAIN, validTo: new Date(w.now() + 15.5 * DAY).toISOString() }
    for (let i = 0; i < 19; i++) await w.day()
    const subjects = w.mails.map((m) => m.subject).filter((s) => !s.startsWith('Still open'))
    expect(subjects).toEqual([
      `${DOMAIN}: your security certificate expires within 14 days`,
      `${DOMAIN}: your security certificate expires within 3 days`,
      `${DOMAIN}: your security certificate has expired`,
    ])
    expect(w.open().map((i) => i.kind)).toEqual(['tls-expired'])
  })
})

describe('content that disappears from the HTML', () => {
  const words = (n: number) => 'word '.repeat(n)
  const links = '<a href="/a">a</a><a href="/b">b</a><a href="/c">c</a>'
  const served = html('', `<h1>Pricing</h1>${links}${words(400)}`)
  const shell = html('<script type="module" src="/assets/index-a1b2c3d4.js"></script>', '<div id="root"></div>')

  it('a deploy that switches a page to client-only rendering is informational, digest only, and recovers', async () => {
    const w = world()
    w.pages[PRICING] = { body: served }
    await w.day()
    w.pages[PRICING] = { body: shell }
    await w.day()
    expect(w.incidents.map((i) => [i.kind, i.severity, i.subject])).toEqual([['not-readable', 'info', PRICING]])
    expect(w.incidents[0].evidence).toEqual([
      { url: PRICING, before: '404 words and 3 internal links in the HTML', after: '0 words and 0 internal links in the HTML' },
    ])
    expect(w.mails).toHaveLength(0)
    await w.run(DAY)
    expect(w.mails.map((m) => m.subject)).toEqual([`${DOMAIN}: daily summary, 1 change`])
    w.pages[PRICING] = { body: served }
    await w.day()
    expect(w.incidents[0].resolution).toBe('recovered')
  })

  it('an ordinary edit, and a page that was client-only from the start, say nothing', async () => {
    const w = world()
    w.pages[PRICING] = { body: served }
    w.pages[HOME] = { body: shell }
    await w.day()
    w.pages[PRICING] = { body: html('', `${links}${words(200)}`) }
    await w.day()
    expect(w.incidents).toEqual([])
  })
})

describe('AI crawlers', () => {
  const blockGpt = `User-agent: *\nDisallow: /private\n\nUser-agent: GPTBot\nDisallow: /\n\nSitemap: ${SITEMAP}\n`

  it('a new block is informational and goes to the digest only', async () => {
    const w = world()
    await w.day()
    w.pages[ROBOTS] = robots(blockGpt)
    await w.day()
    expect(w.incidents.map((i) => [i.kind, i.severity, i.subject])).toEqual([['ai-blocked', 'info', 'GPTBot']])
    expect(w.mails).toHaveLength(0)
    await w.run(DAY)
    expect(w.mails.map((m) => m.subject)).toEqual([`${DOMAIN}: daily summary, 1 change`])
    expect(w.mails[0].text).toContain(
      'Your robots.txt now blocks GPTBot from your site. AI assistants that use it may stop citing your pages.',
    )
  })

  it('blocked at the baseline is the site’s choice', async () => {
    const w = world()
    w.pages[ROBOTS] = robots(blockGpt)
    await w.day()
    await w.day()
    expect(w.incidents).toEqual([])
    expect(w.state.baseline?.robots?.ai).toEqual(['GPTBot'])
  })

  it('names a documented source for every token', () => {
    expect(AI_CRAWLERS.map((b) => b.token)).toEqual(['GPTBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended', 'CCBot'])
    for (const b of AI_CRAWLERS) expect(b.source).toMatch(/^https:\/\//)
  })
})

describe('email delivery', () => {
  async function broken(change: (w: World) => void) {
    const w = world()
    await w.day()
    change(w)
    await w.day()
    return w
  }
  const breakPricing = (w: World) => (w.pages[PRICING] = { status: 404 })
  const breakHome = (w: World) => (w.pages[HOME] = { body: NOINDEX })

  it('digest preference: non-critical waits, critical does not', async () => {
    const w = await broken((x) => {
      x.prefs.noncritical_delivery = 'digest'
      breakPricing(x)
      breakHome(x)
    })
    expect(w.mails.map((m) => m.subject)).toEqual([`${DOMAIN}: your homepage is now blocked from Google (noindex)`])
    await w.run(DAY)
    expect(w.mails.map((m) => m.subject)[1]).toBe(`${DOMAIN}: daily summary, 1 change`)
  })

  it('over 80% of the daily limit: non-critical moves to the digest, with a warning', async () => {
    const w = await broken((x) => {
      x.usage.day = 81
      breakPricing(x)
      breakHome(x)
    })
    expect(w.mails).toHaveLength(1)
    expect(w.mails[0].subject).toContain('homepage')
    expect(w.warnings.join()).toContain('over 80% of the email limit')
    expect(w.outbox.find((r) => r.incident.kind === 'page-error')).toMatchObject({ status: 'queued', reason: 'Waiting for the daily digest' })
  })

  it('at the limit nothing is dropped: it waits and goes out later', async () => {
    const w = await broken((x) => {
      x.usage.day = EMAIL_DAILY_LIMIT
      breakHome(x)
    })
    expect(w.mails).toHaveLength(0)
    expect(w.outbox[0]).toMatchObject({ status: 'queued', reason: 'The email limit for today is reached' })
    w.usage.day = 0
    await w.tick()
    expect(w.mails).toHaveLength(1)
  })

  it('an alert that cannot be sent is recorded as unsent with the reason', async () => {
    const w = await broken((x) => {
      x.sendResult = { ok: false, reason: 'RESEND_API_KEY is not set', quota: false }
      breakHome(x)
    })
    await w.run(2 * DAY + 60 * MIN)
    expect(w.outbox[0]).toMatchObject({ status: 'unsent', reason: 'Not sent within 48 hours: RESEND_API_KEY is not set' })
  })

  it('unsubscribed or switched off: no email, and the reason is recorded', async () => {
    const w = await broken((x) => {
      x.prefs.email_enabled = false
      breakHome(x)
    })
    expect(w.incidents).toHaveLength(1)
    expect(w.mails).toHaveLength(0)
    expect(w.outbox[0]).toMatchObject({ status: 'unsent', reason: 'Emails are turned off for this site' })
  })

  it('every email has the evidence, the next step, the incident link and a way out', async () => {
    const w = await broken(breakHome)
    const m = w.mails[0]
    for (const part of [m.text, m.html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')]) {
      expect(part).toContain(HOME)
      expect(part).toContain('Before: No noindex rule')
      expect(part).toContain('Now: <meta name="robots" content="noindex">')
      expect(part).toContain('First seen 3 Mar 2026')
      expect(part).toContain('Remove the noindex rule')
      expect(part).toContain(`https://app.example/dashboard?site=${w.state.site_id}#incident-inc-1`)
      expect(part).toContain(`https://app.example/unsubscribe/${w.prefs.unsubscribe_token}`)
    }
    expect(m.html).not.toContain('<meta name="robots"')
    expect(m.unsubscribePostUrl).toContain('/api/public/monitor/unsubscribe?token=')
  })
})

describe('plans and cost', () => {
  it('the free plan checks weekly', async () => {
    const w = world({ plan: { sites: 1, everyDays: 7, watchedPages: 3 } })
    await w.day()
    const days = (Date.parse(w.state.next_check_at) - w.now()) / DAY
    expect(days).toBeGreaterThan(6.4)
    expect(days).toBeLessThan(7.6)
  })

  it('a site outside the plan is not checked', async () => {
    const w = world({ plan: { sites: 1, everyDays: 7, watchedPages: 3 } })
    w.order.unshift('another-site')
    await w.day()
    expect(w.checks).toEqual([])
    expect(w.state.last_outcome).toBe('not_in_plan')
  })

  it('without plan data nothing is checked, and it is logged', async () => {
    const w = world()
    w.planError = new Error('Subscription price matches none')
    await w.tick()
    expect(w.checks).toEqual([])
    expect(w.errors).toHaveLength(1)
  })

  it('stays within the request budget with 10 pages and an index of 30 sitemaps', async () => {
    const watched = Array.from({ length: 9 }, (_, i) => `${HOME}page-${i}`)
    const w = world({ watched })
    for (const u of watched) w.pages[u] = { body: html() }
    const kids = Array.from({ length: 30 }, (_, i) => `${HOME}map-${i}.xml`)
    for (const k of kids) w.pages[k] = { body: sitemapOf(5) }
    w.pages[SITEMAP] = {
      body: `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${kids.map((k) => `<sitemap><loc>${k}</loc></sitemap>`).join('')}</sitemapindex>`,
    }
    const read = new Set<string>()
    for (let i = 0; i < 30; i++) {
      await w.day()
      w.checks.at(-1)?.values.sitemaps?.forEach((s) => read.add(s.url))
    }
    expect(Math.max(...w.checks.map((c) => c.requests))).toBeLessThanOrEqual(MAX_REQUESTS_PER_CHECK)
    expect(read.size).toBe(31) // every child gets its turn
    expect(w.incidents).toEqual([])
    // 90 days of these records, plus the row around them, is far below 1 MB a month.
    const bytes = JSON.stringify(w.checks[0].values).length
    expect(bytes * 31).toBeLessThan(200_000)
  })

  it('stores no page bodies', async () => {
    const w = world()
    w.pages[HOME] = { body: html('', 'SECRET-BODY-TEXT') }
    await w.day()
    expect(JSON.stringify([w.checks, w.state])).not.toContain('SECRET-BODY-TEXT')
  })
})
