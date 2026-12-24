import { describe, expect, it } from 'vitest'
import {
  CRAWL_ETA_MIN_SAMPLE_PAGES,
  crawlPhaseLabel,
  crawlProgressView,
  formatEta,
} from './crawl-progress-ui'

describe('crawl progress view (Audit page)', () => {
  const start = '2026-12-23T10:00:00.000Z'
  it('computes percent and ETA from the measured rate', () => {
    const v = crawlProgressView({
      urlsCrawled: 300,
      urlsFailed: 100,
      urlsDiscovered: 2000,
      startedAt: start,
      nowMs: Date.parse(start) + 10 * 60_000,
    })
    expect(v.attempted).toBe(400)
    expect(v.percent).toBe(20)
    expect(v.pagesPerMinute).toBe(40)
    expect(v.etaMinutes).toBe(40)
    expect(formatEta(v.etaMinutes)).toBe('about 40 min')
  })

  it('no ETA before enough pages are measured', () => {
    const v = crawlProgressView({
      urlsCrawled: CRAWL_ETA_MIN_SAMPLE_PAGES - 1,
      urlsDiscovered: 100,
      startedAt: start,
      nowMs: Date.parse(start) + 60_000,
    })
    expect(v.etaMinutes).toBeNull()
  })

  it('never shows more than 100 % even if counters disagree', () => {
    const v = crawlProgressView({ urlsCrawled: 1533, urlsDiscovered: 1000 })
    expect(v.percent).toBe(100)
    expect(v.discovered).toBe(1533)
  })

  it('labels phases in plain words', () => {
    expect(crawlPhaseLabel('post_crawl')).toBe('Checking the whole site')
    expect(crawlPhaseLabel(null, 'queued')).toBe('Starting')
  })
})

describe('one status label per run', () => {
  it('a finished run shows the header label in the progress panel too', async () => {
    const { crawlPhaseLabel, crawlProgressLabel } = await import('./crawl-progress-ui')
    const run = {
      status: 'partial',
      partialReason: "Complete with errors: Blocked CSS/JS check didn't finish: results for it aren't included",
      progressPhase: 'partial',
    }
    expect(crawlProgressLabel(run as never)).toBe('Complete with errors')
    expect(crawlPhaseLabel(run.progressPhase, run.status, run as never)).toBe('Complete with errors')
  })
})
