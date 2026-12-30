import { describe, expect, it, vi } from 'vitest'
import { summarisePage } from '@/lib/crawl-render/read-facts'
import type { CrawlJobSummary } from './constants'
import { JS_COMPARE_MAX_FAILURES_IN_A_ROW, JS_COMPARE_MAX_RENDERS, JS_COMPARE_MAX_YIELDS, runJsContentPhase } from './js-content-phase'

const O = 'https://shop.example'
const html = (n: number) => `<!doctype html><title>T</title><h1>H</h1><a href="/a">a</a>${'word '.repeat(n)}`
const job = (path: string, rendered?: number): CrawlJobSummary =>
  ({
    id: path,
    url: `${O}${path}`,
    finalUrl: `${O}${path}`,
    status: 'crawled',
    httpStatus: 200,
    pageSummary: summarisePage({ url: `${O}${path}`, rawHtml: html(40), renderedHtml: rendered ? html(rendered) : null }),
  }) as unknown as CrawlJobSummary

function run(jobs: CrawlJobSummary[], o: { key?: string[]; ok?: boolean; msLeft?: number; yields?: number } = {}) {
  const rendered: string[] = []
  const saved: string[] = []
  const done = runJsContentPhase({
    jobs,
    htmlByUrl: new Map(jobs.map((j) => [j.url, html(40)])),
    deadlineAt: o.msLeft ?? 200_000,
    now: () => 0,
    yields: o.yields,
    deps: {
      keyPages: async () => (o.key ?? ['/']).map((p) => `${O}${p}`),
      render: async (url) => {
        rendered.push(url.slice(O.length))
        return o.ok === false ? { ok: false, error: 'no browser' } : { ok: true, html: html(400) }
      },
      save: async (id) => void saved.push(id),
    },
  })
  return { done, rendered, saved }
}

describe('js_content phase', () => {
  it('renders key pages first, then one page per template not yet compared', async () => {
    const jobs = ['/blog/1', '/blog/2', '/shop/1', '/', '/shop/2', '/about'].map((p) => job(p))
    jobs.push(job('/docs/1', 400), job('/docs/2'))
    const r = run(jobs, { key: ['/', '/shop/2'] })
    const { done, findings } = await r.done
    expect(done).toBe(true)
    expect(r.rendered).toEqual(['/', '/shop/2', '/blog/1', '/about'])
    expect(r.saved).toEqual(r.rendered)
    expect(findings.map((f) => f.pageUrl.slice(O.length)).sort()).toEqual(['/', '/about', '/blog/1', '/docs/1', '/shop/2'])
  })

  it('a second tick goes on where the first stopped', async () => {
    const jobs = [job('/'), job('/blog/1')]
    expect((await run(jobs, { msLeft: 5_000 }).done).done).toBe(false)
    await run(jobs).done
    expect(run(jobs).rendered).toEqual([])
  })

  it('never holds a crawl up when no tick has time', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const r = run([job('/')], { msLeft: 5_000, yields: JS_COMPARE_MAX_YIELDS })
    expect(await r.done).toEqual({ done: true, findings: [] })
  })

  it('never opens a sitemap', async () => {
    const r = runJsContentPhase({
      jobs: [job('/sitemap.xml')],
      htmlByUrl: new Map([[`${O}/sitemap.xml`, '<?xml version="1.0"?><urlset></urlset>']]),
      deadlineAt: 200_000,
      now: () => 0,
      deps: { keyPages: async () => [], render: async () => { throw new Error('rendered') }, save: async () => undefined },
    })
    expect(await r).toEqual({ done: true, findings: [] })
  })

  it('has a limit per crawl, and stops when the browser is broken', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const jobs = Array.from({ length: 60 }, (_, i) => job(`/t${i}/x`))
    const all = run(jobs)
    await all.done
    expect(all.rendered).toHaveLength(JS_COMPARE_MAX_RENDERS)
    const again = run(jobs)
    await again.done
    expect(again.rendered).toEqual([])
    const broken = run(Array.from({ length: 9 }, (_, i) => job(`/t${i}/x`)), { ok: false })
    expect((await broken.done).findings).toEqual([])
    expect(broken.rendered).toHaveLength(JS_COMPARE_MAX_FAILURES_IN_A_ROW)
  })
})
