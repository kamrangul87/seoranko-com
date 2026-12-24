import { describe, expect, it } from 'vitest'
import { detectFaqSchemaMissing } from './detect'

describe('topic 41 — FAQ markup is never suggested', () => {
  it('a page with a visible FAQ section gets no suggestion', () => {
    const html =
      '<html><body><h2>Frequently Asked Questions</h2>' +
      '<details><summary>Do you deliver?</summary><p>Yes.</p></details>' +
      '<details><summary>Can I return it?</summary><p>Within 30 days.</p></details></body></html>'
    const r = detectFaqSchemaMissing({ html, pageUrl: 'https://shop.example/faq/' })
    expect(r.findings).toHaveLength(0)
    expect(r.suppressed[0]?.verdict).toBe('suppress-faq-rich-results-restricted')
  })
})
