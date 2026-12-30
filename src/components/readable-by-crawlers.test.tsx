import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { readablePages } from '@/lib/crawl-render/readability'
import { summarisePage } from '@/lib/crawl-render/read-facts'
import { BANNED_CLAIM_WORDS_RE } from '@/lib/copy-rules'
import { ReadableByCrawlers } from './ReadableByCrawlers'

const O = 'https://shop.example'
const html = (n: number, h1 = 'Shop') => `<title>Shop</title><h1>${h1}</h1><a href="/a">a</a>${'word '.repeat(n)}`
const job = (path: string, raw: number, rendered: number | null, host = O) => ({
  url: `${host}${path}`,
  final_url: `${host}${path}`,
  page_summary: summarisePage({ url: `${host}${path}`, rawHtml: html(raw), renderedHtml: rendered == null ? null : html(rendered, 'Tables') }),
})
const pages = readablePages([`${O}/`, `${O}/pricing`, `${O}/blog/`, `${O}/new`], [
  job('/', 60, 505),
  job('/pricing/', 480, 500, 'https://www.shop.example'),
  job('/blog', 300, null),
])
const show = (view: Parameters<typeof ReadableByCrawlers>[0]['view']) =>
  renderToStaticMarkup(<ReadableByCrawlers view={view} />).replace(/<!-- -->/g, '')

describe('Readable by crawlers', () => {
  it('judges each key page, whatever spelling the crawl stored', () => {
    expect(pages.map((p) => p.state)).toEqual(['not_readable', 'readable', 'not_compared', 'not_compared'])
  })

  it('counts the pages, shows both versions and the robots.txt answer', () => {
    const out = show({ readable: { checkedAt: '2026-12-30T00:00:00Z', pages }, aiBlockedByChoice: ['GPTBot'], watchingSince: '2026-12-01' })
    expect(out).toContain('AI crawlers can read')
    expect(out).toContain('1 of 4')
    expect(out).toContain('key pages, 2 not compared')
    expect(out).toContain('63 words in the HTML, 508 after JavaScript. Title same, main heading different, links present.')
    expect(out).toContain('4 of 5')
    expect(out).toContain('Blocked: GPTBot')
    expect(out).toContain('AI crawlers may not see this')
    expect(out).toContain('HTML your server sends')
    expect(out.replace(/<[^>]+>/g, ' ')).not.toMatch(BANNED_CLAIM_WORDS_RE)
  })

  it('never shows an unknown as zero', () => {
    const out = show({ readable: null, aiBlockedByChoice: [], watchingSince: null })
    expect(out).toContain('Known after the next crawl')
    expect(out).toContain('Known after the first monitoring check')
    expect(out).not.toMatch(/\b0 of/)
  })
})
