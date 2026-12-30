import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  cleanDetail,
  crawlLine,
  findingTone,
  groupProblems,
  leftAloneText,
  nextCrawlText,
  plainDuration,
  sinceLastCrawl,
  siteVerdict,
} from './site-view'
import type { FindingsListResponse, UiFinding, WhatChangedDigestUi } from './types'

type Crawl = NonNullable<FindingsListResponse['crawl']>

const crawl = (over: Partial<Crawl> = {}) =>
  ({
    status: 'complete',
    urlsDiscovered: 10,
    urlsCrawled: 10,
    urlsFailed: 0,
    startedAt: '2026-12-28T07:00:00Z',
    finishedAt: '2026-12-28T07:08:25Z',
    coverageNotes: [],
    ...over,
  }) as unknown as Crawl

const finding = (over: Partial<UiFinding> = {}) =>
  ({
    id: 'f1',
    kind: 'broken-internal-link/404',
    bucket: 'actionable',
    findingClass: 'BLOCKS_INDEXING',
    status: 'open',
    title: "Internal links point to pages that don't exist",
    urls: [],
    affectedUrls: ['https://example.com/a'],
    affectedUrlCount: 1,
    internalEvidence: [],
    ...over,
  }) as unknown as UiFinding

describe('siteVerdict', () => {
  it('says nothing is blocking only when nothing is', () => {
    const v = siteVerdict(crawl(), [])
    expect(v.status).toBe('live')
    expect(v.verdict).toBe('Nothing is blocking Google on the 10 pages we checked.')
    expect(siteVerdict(crawl(), groupProblems([finding()])).status).toBe('blocks')
  })
  it('names the pages it could not check', () => {
    expect(siteVerdict(crawl({ urlsCrawled: 9, urlsFailed: 1 }), []).detail).toMatch(/^1 page we found wasn't fully checked/)
  })
  it('gives no answer when no page was read', () => {
    expect(siteVerdict(crawl({ urlsCrawled: 0, urlsFailed: 10 }), []).status).toBe('needs')
    expect(siteVerdict(null, []).status).toBe('info')
    expect(siteVerdict(crawl({ status: 'running' }), []).status).toBe('working')
  })
})

describe('findings', () => {
  it('gives each finding one status', () => {
    expect(findingTone(finding())).toBe('blocks')
    expect(findingTone(finding({ status: 'resolved' } as Partial<UiFinding>))).toBe('live')
    expect(findingTone(finding({ bucket: 'informational' } as Partial<UiFinding>))).toBe('info')
  })
  it('groups by type and puts blocking problems first', () => {
    const g = groupProblems([
      finding({ id: 'i', bucket: 'informational', title: 'Small point' } as Partial<UiFinding>),
      finding({ id: 'a' }),
      finding({ id: 'b', affectedUrls: ['https://example.com/b'] } as Partial<UiFinding>),
    ])
    expect(g.map((p) => [p.tone, p.findings.length])).toEqual([
      ['blocks', 2],
      ['info', 1],
    ])
  })
  it('drops stored detail written for engineers', () => {
    expect(cleanDetail('human-review: classify via topic 17')).toBeNull()
    expect(cleanDetail('resolved at 2026-10-19T06:44:05.488+00:00')).toBeNull()
    expect(cleanDetail('The page has two canonical tags.')).toBe('The page has two canonical tags.')
  })
  it('explains what was left alone in plain words', () => {
    expect(leftAloneText({ verdict: 'external', whyNotFixed: '' })).toBe('Links to other websites.')
    expect(leftAloneText({ verdict: 'new_code', whyNotFixed: '' })).toBe('SEORANKO checked this and left it alone.')
  })
})

describe('crawl facts', () => {
  it('writes the crawl line in plain words', () => {
    expect(crawlLine(crawl())).toMatch(/^Checked 10 of 10 pages · 8 min 25 s · finished /)
    expect(plainDuration('2026-12-28T07:00:00Z', '2026-12-28T06:00:00Z')).toBeNull()
  })
  it('reports changes from the stored states, and nothing without an earlier crawl', () => {
    const w = { newFindings: [{}], regressedFindings: [], resolvedFindings: [{}, {}], notRecheckedCount: 3 }
    expect(sinceLastCrawl({ ...w, previousRunId: null } as unknown as WhatChangedDigestUi)).toBeNull()
    expect(sinceLastCrawl({ ...w, previousRunId: 'r' } as unknown as WhatChangedDigestUi)!.map((c) => c.count)).toEqual([1, 0, 2, 3])
  })
  it('shows the date the scheduler uses, and pg_cron runs every day', () => {
    const dir = path.resolve(__dirname, '../../../../supabase/migrations')
    const latest = readdirSync(dir)
      .sort()
      .map((f) => readFileSync(path.join(dir, f), 'utf8'))
      .filter((sql) => sql.includes("'seoranko-scheduled-recrawl',"))
      .pop()
    expect(latest).toMatch(/'seoranko-scheduled-recrawl',\s+'\*\/15 \* \* \* \*'/)
    const now = Date.parse('2026-12-29T12:00:00Z')
    expect(nextCrawlText(null, null, now)).toBeNull()
    expect(nextCrawlText('2026-12-29T11:59:00Z', null, now)).toMatch(/starting soon/)
    expect(nextCrawlText('2027-01-05T09:15:00Z', null, now)).toMatch(/^Next automatic crawl: .*5.*\.$/)
    // No date, and the reason in words.
    expect(nextCrawlText(null, 'not_in_plan', now)).toMatch(/free plan has no automatic crawls/)
    expect(nextCrawlText(null, 'switched_off', now)).toMatch(/off for this site/)
  })
})
