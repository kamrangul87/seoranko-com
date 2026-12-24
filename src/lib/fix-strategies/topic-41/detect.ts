/**
 * Topic 41 — FAQPage markup. RETIRED as a suggestion.
 *
 * Since August 2023 Google shows FAQ rich results only for well-known,
 * authoritative government and health sites
 * (https://developers.google.com/search/blog/2023/08/howto-faq-changes).
 * Suggesting FAQ JSON-LD to any other site promises a result Google won't
 * show, so SEORANKO never suggests it and the auto-fix is removed. The
 * detector stays only so stored findings keep a defined code; it never emits.
 */

import type { StructuredDataExtraction } from '@/lib/fix-strategies/shared'

export type Topic41Verdict = 'suppress-faq-rich-results-restricted'

export type Topic41Finding = never

export type DetectTopic41Result = {
  findings: Topic41Finding[]
  suppressed: Array<{ verdict: Topic41Verdict; detail: string }>
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- kept for callers' signature
export function detectFaqSchemaMissing(_input: {
  html: string
  pageUrl: string
  extraction?: StructuredDataExtraction
}): DetectTopic41Result {
  return {
    findings: [],
    suppressed: [
      {
        verdict: 'suppress-faq-rich-results-restricted',
        detail: 'FAQ rich results are limited to well-known government and health sites; never suggested',
      },
    ],
  }
}
