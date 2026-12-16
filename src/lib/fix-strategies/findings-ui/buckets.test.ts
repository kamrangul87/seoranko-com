import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DOSSIER_ACTIONABLE_VERDICTS,
  classifyVerdictBucket,
  isRecognisedVerdict,
  logUnrecognisedVerdicts,
} from './buckets'

const DOSSIER_DIR = join(__dirname, '../../../../docs/fix-strategies')

afterEach(() => {
  vi.restoreAllMocks()
})

describe('classifyVerdictBucket — explicit allowlist', () => {
  it('an unknown verdict is informational, never actionable', () => {
    expect(classifyVerdictBucket('totally-new-detector-verdict')).toBe('informational')
    expect(classifyVerdictBucket('finding-not-in-any-dossier')).toBe('informational')
    expect(isRecognisedVerdict('totally-new-detector-verdict')).toBe(false)
  })

  it('fixable and human-review families stay actionable', () => {
    expect(classifyVerdictBucket('auto-set-dimensions')).toBe('actionable')
    expect(classifyVerdictBucket('human-review')).toBe('actionable')
    expect(classifyVerdictBucket('human-review-jurisdiction-not-set')).toBe('actionable')
    expect(classifyVerdictBucket('observation-potential-soft-404')).toBe('actionable')
    expect(classifyVerdictBucket('finding-wrong-ratio')).toBe('actionable')
  })

  it('verdicts whose dossier is report-only / connection-required are informational', () => {
    expect(classifyVerdictBucket('in-gsc-not-in-crawl')).toBe('informational')
    expect(classifyVerdictBucket('report-duplicate-titles')).toBe('informational')
    expect(classifyVerdictBucket('indeterminate-generateMetadata')).toBe('informational')
    expect(classifyVerdictBucket('googles-view-problem')).toBe('informational')
  })

  it('internal and informational rules are unchanged', () => {
    expect(classifyVerdictBucket('ok')).toBe('internal')
    expect(classifyVerdictBucket('suppress-unknown-type')).toBe('internal')
    expect(classifyVerdictBucket('route-topic-16')).toBe('internal')
    expect(classifyVerdictBucket('metric-click-depth')).toBe('informational')
    expect(classifyVerdictBucket('informational-deprecated-type')).toBe('informational')
  })

  it('every dossier-mapped verdict points at a dossier that marks fixable or human-review', () => {
    for (const [verdict, slug] of Object.entries(DOSSIER_ACTIONABLE_VERDICTS)) {
      const file = join(DOSSIER_DIR, `${slug}.md`)
      expect(existsSync(file), `${verdict} → ${slug}.md`).toBe(true)
      const md = readFileSync(file, 'utf8')
      const section = md.split(/^## verdict\s*$/im)[1]?.split(/^## /m)[0] ?? ''
      expect(section, `${slug} verdict section`).toMatch(/auto-fixable|human-review/)
      expect(classifyVerdictBucket(verdict)).toBe('actionable')
    }
  })
})

describe('logUnrecognisedVerdicts', () => {
  it('logs one warning per (run, kind, verdict) and skips recognised verdicts', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const emits = [
      { topicId: '99', kind: 'new/kind', verdict: 'brand-new-verdict' },
      { topicId: '99', kind: 'new/kind', verdict: 'brand-new-verdict' },
      { topicId: '1', kind: 'internal-links/broken', verdict: 'auto-rewrite' },
    ]
    expect(logUnrecognisedVerdicts(emits, 'run-a')).toEqual(['run-a|new/kind|brand-new-verdict'])
    expect(logUnrecognisedVerdicts(emits, 'run-a')).toEqual([])
    expect(logUnrecognisedVerdicts(emits, 'run-b')).toEqual(['run-b|new/kind|brand-new-verdict'])
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledWith('[findings-buckets] unrecognised verdict → informational', {
      runId: 'run-a',
      topicId: '99',
      kind: 'new/kind',
      verdict: 'brand-new-verdict',
    })
  })
})
