import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { renderFindingsClassificationDoc } from './finding-class-doc'
import { FINDING_CLASSIFICATION, classifyFinding } from './finding-class'

const DOC = join(process.cwd(), 'docs', 'FINDINGS-CLASSIFICATION.md')

describe('docs/FINDINGS-CLASSIFICATION.md', () => {
  it('matches the classification table (npm run docs:findings-classification)', () => {
    const rendered = renderFindingsClassificationDoc()
    if (process.env.UPDATE_DOCS === '1') writeFileSync(DOC, rendered)
    expect(readFileSync(DOC, 'utf8')).toBe(rendered)
  })

  it('every code has exactly one class and a primary source', () => {
    const kinds = new Set<string>()
    for (const e of FINDING_CLASSIFICATION) {
      expect(kinds.has(e.kind), e.kind).toBe(false)
      kinds.add(e.kind)
      expect(['BLOCKS_INDEXING', 'QUALITY', 'ENHANCEMENT', 'NOT_A_FINDING', 'TOOL_LIMITATION']).toContain(e.cls)
      expect(e.source.url).toMatch(/^https:\/\/(developers\.google\.com\/search|support\.google\.com\/webmasters)/)
      expect(e.title).not.toMatch(/[a-z]+-[a-z]+-[a-z]+/) // no kebab-case code names
      expect(e.why.length).toBeGreaterThan(20)
    }
  })

  it('FAQ and Article markup are never indexing blockers; noindex is', () => {
    expect(classifyFinding({ kind: 'structured-data/missing-faq', verdict: 'auto-add-faq-json-ld' })).toBe('ENHANCEMENT')
    expect(classifyFinding({ kind: 'structured-data/missing-article', verdict: 'auto-add-article-json-ld' })).toBe('ENHANCEMENT')
    expect(classifyFinding({ kind: 'indexability/noindex-should-index', verdict: 'human-review-x' })).toBe('BLOCKS_INDEXING')
    expect(classifyFinding({ kind: 'performance/img-missing-dimensions', verdict: 'human-review-unreadable-dimensions' })).toBe('TOOL_LIMITATION')
    expect(classifyFinding({ kind: 'not/a-known-code', verdict: 'auto-x' })).toBe('QUALITY')
  })

  it('customer titles and explanations name no domain, brand or market (CLAUDE.md privacy rule)', () => {
    for (const e of FINDING_CLASSIFICATION) {
      const text = `${e.title} ${e.why}`
      expect(text, e.kind).not.toMatch(/\b[a-z0-9-]+\.(com|co\.uk|org|net|io|uk)\b/i)
      expect(text, e.kind).not.toMatch(/autodun|gov\.uk|\bMOT\b|WordPress|Shopify|WooCommerce|Vercel|Yoast/i)
    }
  })
})
