import { describe, expect, it } from 'vitest'
import { MIN_EXTRA_RENDERED_WORDS, MIN_RENDERED_INTERNAL_LINKS, RAW_WORDS_MIN_SHARE, jsOnlyReasons } from '@/lib/crawl-render/page-facts'
import { summarisePage } from '@/lib/crawl-render/read-facts'
import { classifyFindingBucket } from '@/lib/fix-strategies/findings-ui/buckets'
import { classifyFinding, findingClassEntry } from '@/lib/fix-strategies/findings-ui/finding-class'
import { findingGuidance } from '@/lib/fix-strategies/findings-ui/finding-guidance'
import { BANNED_CLAIM_WORDS_RE } from '@/lib/copy-rules'
import { rollupAndClassify } from '@/lib/fix-strategies/findings-ui/crawl/run-detectors'
import { AI_LABEL, comparisonRows, detectJsOnlyContent, seenText, whatToDoText } from '.'

const ORIGIN = 'https://shop.example'
const text = (n: number) => `<p>${Array.from({ length: n }, (_, i) => `word${i}`).join(' ')}</p>`
const LINKS = '<nav><a href="/a">A</a><a href="/b">B</a><a href="/c">C</a></nav>'
const page = (o: { head?: string; title?: string; h1?: string; body: string }) =>
  `<!doctype html><html><head><title>${o.title ?? 'Oak tables'}</title>${o.head ?? ''}</head><body><h1>${o.h1 ?? 'Oak tables'}</h1>${o.body}</body></html>`
const canonical = (path: string) => `<link rel="canonical" href="${ORIGIN}${path}">`

/** What a Vite app sends for every URL, and what its JavaScript turns it into. */
const SHELL = `<!doctype html><html><head><title>Loading</title><script type="module" crossorigin src="/assets/index-B1x2c3.js"></script></head><body><div id="root"><h1>Loading</h1></div></body></html>`
const RENDERED = page({ body: LINKS + text(400) })

const at = (path: string, rawHtml: string, renderedHtml: string | null) => {
  const url = `${ORIGIN}${path}`
  return { url, summary: summarisePage({ url, rawHtml, renderedHtml }) }
}
const verdicts = (...pages: ReturnType<typeof at>[]) => detectJsOnlyContent({ pages }).map((f) => [f.pageUrl, f.verdict])

describe('content only visible after JavaScript', () => {
  it('a server-rendered page: no finding', () => {
    const html = page({ head: canonical('/table'), body: LINKS + text(400) })
    expect(verdicts(at('/table', html, html))).toEqual([])
  })

  it('raw has 80% of the words: no finding', () => {
    expect(verdicts(at('/table', page({ body: LINKS + text(400) }), page({ body: LINKS + text(500) })))).toEqual([])
  })

  it('an app shell with everything after JavaScript: a finding with both versions', () => {
    const [f] = detectJsOnlyContent({ pages: [at('/', SHELL, RENDERED)] })
    expect(f).toMatchObject({ verdict: 'human-review-js-only-indexing', declarationSite: 'template:75:app:vite#root' })
    const e = f!.evidence.examples[0]!
    expect(e.reasons).toEqual(['links', 'content', 'title', 'h1'])
    expect([e.raw.words, e.rendered.words, e.raw.links, e.rendered.links]).toEqual([1, 405, 0, 3])
    expect(whatToDoText(f!.evidence)).toMatch(/Vite app.*prerender the key pages.*server-side rendering/)
    expect(seenText(e)).toBe('No internal links in the HTML, 3 after JavaScript; 1 word in the HTML, 405 after JavaScript; a different title; a different main heading')
  })

  it('missing text alone is QUALITY, labelled for AI crawlers', () => {
    const [f] = detectJsOnlyContent({ pages: [at('/x', page({ body: LINKS + text(40) }), page({ body: LINKS + text(500) }))] })
    expect(f!.verdict).toBe('human-review-js-only-content')
    expect(classifyFinding({ kind: f!.kind, verdict: f!.verdict, topicId: '75' })).toBe('QUALITY')
    expect(classifyFindingBucket({ kind: f!.kind, verdict: f!.verdict, topicId: '75' })).toBe('informational')
    expect(AI_LABEL).toBe('AI crawlers may not see this')
  })

  it('only the canonical or only the robots rule changes: BLOCKS_INDEXING', () => {
    const body = LINKS + text(300)
    const plain = page({ head: canonical('/x'), body })
    const cases: Array<[string, string, string[]]> = [
      [plain, page({ head: canonical('/other'), body }), ['canonical']],
      [page({ body }), page({ head: canonical('/other'), body }), ['canonical']],
      [plain, page({ head: `${canonical('/x')}<meta name="robots" content="noindex">`, body }), ['robots']],
      [page({ head: `${canonical('/x')}<meta name="robots" content="noindex">`, body }), plain, ['robots']],
    ]
    for (const [raw, rendered, reasons] of cases) {
      const [f] = detectJsOnlyContent({ pages: [at('/x', raw, rendered)] })
      expect(f!.evidence.examples[0]!.reasons).toEqual(reasons)
      expect(classifyFinding({ kind: f!.kind, verdict: f!.verdict, topicId: '75' })).toBe('BLOCKS_INDEXING')
      expect(classifyFindingBucket({ kind: f!.kind, verdict: f!.verdict, topicId: '75' })).toBe('actionable')
    }
    // JavaScript adding a canonical that names the page itself changes nothing.
    expect(verdicts(at('/x', page({ body }), plain))).toEqual([])
  })

  it('a page that was not rendered is never judged', () => {
    expect(verdicts(at('/', SHELL, null))).toEqual([])
  })

  it('the thresholds are the constants', () => {
    const s = (raw: number, rendered: number) => ({
      raw: { words: raw, title: 't', h1: 'h', canonical: null, robots: null, noindex: false, links: 5, structuredData: [] },
      rendered: { words: rendered, title: 't', h1: 'h', canonical: null, robots: null, noindex: false, links: 5, structuredData: [] },
    })
    const share = 1000 * RAW_WORDS_MIN_SHARE
    expect(jsOnlyReasons(ORIGIN, s(share, 1000))).toEqual([])
    expect(jsOnlyReasons(ORIGIN, s(share - 1, 1000))).toEqual(['content'])
    expect(jsOnlyReasons(ORIGIN, s(0, MIN_EXTRA_RENDERED_WORDS - 1))).toEqual([])
    expect(jsOnlyReasons(ORIGIN, s(0, MIN_EXTRA_RENDERED_WORDS))).toEqual(['content'])
    const links = s(900, 1000)
    links.raw.links = 0
    links.rendered.links = MIN_RENDERED_INTERNAL_LINKS - 1
    expect(jsOnlyReasons(ORIGIN, links)).toEqual([])
    links.rendered.links = MIN_RENDERED_INTERNAL_LINKS
    expect(jsOnlyReasons(ORIGIN, links)).toEqual(['links'])
  })

  it('one finding per template, with the count and the worst pages first', () => {
    const thin = (n: number) => page({ body: LINKS + text(n) })
    const full = page({ body: LINKS + text(900) })
    const pages = [
      at('/', SHELL, RENDERED),
      at('/about', SHELL, RENDERED),
      at('/pricing/plans', SHELL, RENDERED),
      ...[90, 10, 50, 70, 30, 60, 20].map((n) => at(`/blog/${n}`, thin(n), full)),
      at('/docs/ok', full, full),
    ]
    const emits = detectJsOnlyContent({ pages }).map((f) => ({
      ...f,
      topicId: '75',
      bucket: classifyFindingBucket({ kind: f.kind, verdict: f.verdict, topicId: '75' }),
      proposedDiff: null,
      evidenceValues: f.evidence as unknown as Record<string, unknown>,
    }))
    const { findings } = rollupAndClassify(emits)
    expect(findings.map((f) => [f.declarationSite, f.affectedUrlCount, f.bucket, f.autoFixable])).toEqual([
      ['template:75:app:vite#root', 3, 'actionable', false],
      ['template:75:path:/blog', 7, 'informational', false],
    ])
    const ev = findings[1]!.evidenceValues as { examples: Array<{ url: string }>; comparedPages: number }
    expect(ev.examples.map((e) => e.url)).toEqual([10, 20, 30, 50, 60].map((n) => `${ORIGIN}/blog/${n}`))
    expect(ev.comparedPages).toBe(11)
  })

  it('says only what its sources say, and promises nothing', () => {
    const entry = findingClassEntry('content/only-after-javascript')!
    const [f] = detectJsOnlyContent({ pages: [at('/', SHELL, RENDERED)] })
    const g = findingGuidance({
      ...f!,
      topicId: '75',
      bucket: 'informational',
      affectedUrlCount: 1,
      proposedDiff: null,
      evidenceValues: f!.evidence as unknown as Record<string, unknown>,
    })
    for (const t of [entry.title, entry.why, g.whatToDo!, g.whyNotFixed!, AI_LABEL]) expect(t).not.toMatch(BANNED_CLAIM_WORDS_RE)
    expect(g.sources.map((s) => s.url)).toEqual([entry.source.url, ...entry.extraSources!.map((s) => s.url)])
  })

  it('names the framework in the fix', () => {
    const fix = (framework: string | null) =>
      whatToDoText({ framework, comparedPages: 1, crawledPages: 1, examples: detectJsOnlyContent({ pages: [at('/', SHELL, RENDERED)] })[0]!.evidence.examples })
    expect(fix('next')).toMatch(/Next\.js site.*server components/)
    expect(fix(null)).toMatch(/render the key pages on the server, or prerender them/)
  })

  it('compares every value side by side', () => {
    const { summary } = at('/', SHELL, RENDERED)
    const rows = comparisonRows(summary.raw, summary.rendered)
    expect(rows.map((r) => [r.label, r.raw, r.rendered, r.same])).toEqual([
      ['Words', '1', '405', false],
      ['Title', 'Loading', 'Oak tables', false],
      ['Main heading (H1)', 'Loading', 'Oak tables', false],
      ['Canonical', 'None', 'None', true],
      ['Robots', 'No rule', 'No rule', true],
      ['Internal links', '0', '3', false],
      ['Structured data', 'None', 'None', true],
    ])
  })
})
