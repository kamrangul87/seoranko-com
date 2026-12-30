import { createHash } from 'node:crypto'

/**
 * Stable fingerprint of a finding's observable content. When a re-crawl
 * upserts with a different fingerprint, any prior "Mark as OK" is cleared
 * so the finding returns to Needs you.
 */
export function findingAcceptanceFingerprint(input: {
  detail: string
  pageUrl: string | null
  evidenceValues: unknown
}): string {
  let evidence = input.evidenceValues ?? null
  if (evidence && typeof evidence === 'object' && 'pageStatus' in evidence) {
    // The page's status is context, not the problem that was accepted.
    const { pageStatus: _status, ...rest } = evidence as Record<string, unknown>
    void _status
    evidence = Object.keys(rest).length > 0 ? rest : null
  }
  const payload = JSON.stringify({
    d: input.detail,
    p: input.pageUrl,
    e: evidence,
  })
  return createHash('sha256').update(payload).digest('hex')
}
