import { describe, expect, it } from 'vitest'
import { findingGuidance, type FindingGuidanceInput } from './finding-guidance'
import { recheckFindingLive } from './live-recheck'
import { persistedToUiFinding } from './map-persisted'
import type { PersistedFindingRow } from './crawl/constants'

const O = 'https://shop.example.test'
const TARGET = `${O}/wardrobes/hinged-wardrobes/`
const PLACEHOLDER = { summary: 'Review required: human-review', after: 'human-review' }

const noindexLink: FindingGuidanceInput = {
  topicId: '1',
  kind: 'broken-internal-link/200-noindex',
  verdict: 'human-review',
  bucket: 'actionable',
  autoFixable: false,
  pageUrl: `${O}/wardrobes/`,
  affectedUrlCount: 8,
  proposedDiff: PLACEHOLDER,
  evidenceValues: { href: TARGET },
}

const ERROR_SOURCE = /\b(404|410|4xx)\b|rfc9110|http-network-errors/i

describe('finding detail guidance', () => {
  it('noindex findings never cite 404/410/4xx sources; they cite the robots meta tag doc', () => {
    for (const kind of ['broken-internal-link/200-noindex', 'indexability/noindex-should-index']) {
      const g = findingGuidance({ ...noindexLink, kind, topicId: kind.startsWith('indexability') ? '19' : '1' })
      expect(g.sources.length).toBeGreaterThan(0)
      for (const s of g.sources) {
        expect(`${s.url} ${s.section}`, kind).not.toMatch(ERROR_SOURCE)
      }
      expect(g.sources[0]!.url).toBe('https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag')
    }
  })

  it('the stored 404/410 dossier sources are replaced on the UI finding', () => {
    const row = {
      id: '2000a592-ff93-467f-9f6b-79d4386c38fc',
      siteId: 's',
      topicId: '1',
      kind: 'broken-internal-link/200-noindex',
      verdict: 'human-review',
      severity: null,
      detail: '',
      pageUrl: `${O}/wardrobes/`,
      declarationSite: `link-target:${TARGET}`,
      affectedUrlCount: 8,
      bucket: 'actionable',
      surfaceClass: 'report-only',
      autoFixable: false,
      reportOnly: true,
      proposedDiff: PLACEHOLDER,
      evidenceValues: { href: TARGET },
      sourceRows: [
        { sourceId: 1, url: 'https://www.rfc-editor.org/rfc/rfc9110.html', section: '§15.5.5 (404 Not Found)', requirement: '', verifiedOn: '' },
        { sourceId: 2, url: 'https://www.rfc-editor.org/rfc/rfc9110.html', section: '§15.5.11 (410 Gone)', requirement: '', verifiedOn: '' },
      ],
      status: 'open',
    } as unknown as PersistedFindingRow
    const ui = persistedToUiFinding(row, [], { fixContext: { connection: null, platform: 'wordpress' } })
    for (const s of ui.sources) expect(`${s.url} ${s.section}`).not.toMatch(ERROR_SOURCE)
    expect(ui.plainChange).toEqual({ label: 'Robots setting on /wardrobes/hinged-wardrobes/', before: 'noindex', after: 'index' })
    expect(ui.whyNotAutoFixed).toContain('WordPress site: automatic fixes aren\'t available yet.')
    expect(JSON.stringify(ui)).not.toMatch(/"Review required: human-review"[^}]*plainChange/)
  })

  it('the "Review required" placeholder never becomes a proposed change', () => {
    const g = findingGuidance({ ...noindexLink, kind: 'broken-internal-link/404' })
    expect(g.change).toBeNull()
  })

  it('a real before/after is kept, in plain words', () => {
    const g = findingGuidance({
      ...noindexLink,
      kind: 'canonical/multiple-tags',
      autoFixable: true,
      proposedDiff: { summary: 'Keep one canonical tag', before: '2 canonical tags', after: '1 canonical tag' },
    })
    expect(g.change).toEqual({ label: 'Keep one canonical tag', before: '2 canonical tags', after: '1 canonical tag' })
  })

  it('why not fixed: the real reason per case', () => {
    const wp = findingGuidance(noindexLink, { connection: null, platform: 'wordpress' })
    expect(wp.whyNotFixed).toContain('Needs your decision: should /wardrobes/hinged-wardrobes/ appear in Google?')
    expect(wp.whyNotFixed).toContain("WordPress site: automatic fixes aren't available yet.")

    const unknown = findingGuidance(noindexLink, { connection: null, platform: null })
    expect(unknown.whyNotFixed).toContain('Site not connected')

    const repo = findingGuidance(noindexLink, { connection: 'github', platform: null })
    expect(repo.whyNotFixed).toMatch(/^Needs your decision/)
    expect(repo.whyNotFixed).not.toContain('not connected')

    const info = findingGuidance({ ...noindexLink, kind: 'head/meta-description', bucket: 'informational' }, null)
    expect(info.whyNotFixed).toMatch(/doesn't stop Google indexing/)
  })

  it('what to do: the concrete step', () => {
    const g = findingGuidance(noindexLink, { connection: null, platform: 'wordpress' })
    expect(g.whatToDo).toContain('in WordPress, edit /wardrobes/hinged-wardrobes/')
    expect(g.whatToDo).toContain('the 8 pages that link to it')
    expect(g.whatToDo).toContain('run a new crawl')
  })
})

describe('live re-check ("May already be fixed: recrawl to confirm")', () => {
  const page = (robots: string | null, status = 200) =>
    async () => ({
      ok: true as const,
      status,
      text: `<html><head>${robots ? `<meta name="robots" content="${robots}">` : ''}</head><body>x</body></html>`,
      headers: new Headers({ 'content-type': 'text/html' }),
    })

  it('noindex removed since the crawl → condition gone', async () => {
    const r = await recheckFindingLive(noindexLink, page('index, follow'))
    expect(r?.url).toBe(TARGET)
    expect(r?.conditionGone).toBe(true)
  })

  it('still noindex → condition still there', async () => {
    const r = await recheckFindingLive(noindexLink, page('noindex, follow'))
    expect(r?.conditionGone).toBe(false)
  })

  it('a dead link target that now loads → condition gone', async () => {
    const r = await recheckFindingLive({ ...noindexLink, kind: 'broken-internal-link/404' }, page(null, 200))
    expect(r?.conditionGone).toBe(true)
  })

  it('unsupported codes are not re-checked', async () => {
    expect(await recheckFindingLive({ ...noindexLink, kind: 'head/meta-description' }, page(null))).toBeNull()
  })
})

describe('finding detail evidence', () => {
  it('shows only rows from the finding\'s latest run about its own pages', async () => {
    const { evidenceAboutThisFinding } = await import('./map-persisted')
    const row = {
      pageUrl: `${O}/wardrobes/`,
      lastSeenRunId: 'run-now',
      evidenceValues: { memberUrls: [`${O}/wardrobes/`, `${O}/wardrobes/page/2/`] },
    }
    const ev = (runId: string, pageUrl: string | null, verdict: string) => ({
      id: `${runId}-${verdict}`, findingId: 'f', runId, topicId: '1', verdict, detail: '', pageUrl,
    })
    const kept = evidenceAboutThisFinding(row as never, [
      ev('run-old', `${O}/wardrobes/`, 'deliberate-utility-noindex'),
      ev('run-now', `${O}/product/sofa/`, 'deliberate-utility-noindex'),
      ev('run-now', null, 'healthy-200'),
      ev('run-now', `${O}/wardrobes/page/2/`, 'healthy-200'),
    ] as never)
    expect(kept.map((e) => `${e.runId}|${e.pageUrl}`)).toEqual([`run-now|${O}/wardrobes/page/2/`])
  })
})
