import { describe, expect, it } from 'vitest'
import { findingClassEntry } from '@/lib/fix-strategies/findings-ui/finding-class'

/** Search engines' and AI crawler operators' own documentation. Nothing else backs a claim. */
const ALLOWED_HOSTS = ['developers.google.com', 'commoncrawl.org']

const entry = findingClassEntry('content/only-after-javascript')!
const sources = [entry.source, ...(entry.extraSources ?? [])]

describe('sources of the JavaScript finding', () => {
  it('are on the allowed list', () => {
    expect(sources.length).toBeGreaterThan(1)
    for (const s of sources) expect(ALLOWED_HOSTS).toContain(new URL(s.url).hostname)
  })

  // Needs open internet: runs as its own CI step.
  it.runIf(process.env.CHECK_LIVE_SOURCES === '1').each(sources.map((s) => s.url))(
    '%s answers 200 and still says it',
    async (url) => {
      let res: Response | null = null
      for (let i = 0; i < 3 && res?.status !== 200; i++) {
        if (i) await new Promise((r) => setTimeout(r, 3_000))
        // Google picks the language from the runner's location unless asked (30 Dec: Turkish).
        const english = new URL(url)
        if (english.hostname === 'developers.google.com') english.searchParams.set('hl', 'en')
        res = await fetch(english, {
          headers: { 'user-agent': 'Mozilla/5.0 (compatible; SEORANKO-CI)', 'accept-language': 'en' },
        }).catch(() => null)
      }
      expect(res?.status).toBe(200)
      const text = (await res!.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
      expect(text).toMatch(url.includes('google') ? /not all bots can run JavaScript/i : /JavaScript is not executed|not execute JavaScript/i)
    },
    40_000,
  )
})
