// src/lib/html-document-guard.ts
// Strips stray document-wrapper tags (<!DOCTYPE>, <html>, <head>, <body>)
// from an HTML body fragment so later mutations do not land outside the
// real document. Used by fix-agent-html-mutations.

export interface DocumentGuardResult {
  html: string
  stripped: boolean
  strippedTags: string[]
}

/**
 * Removes stray document-wrapper tags, keeping their inner content — except
 * the whole <head> block, which is dropped entirely (its <title>/<meta>
 * children are either redundant with the H1 or duplicated by the pipeline's
 * own canonical/OG/schema injection later in the pipeline).
 */
export function stripStrayDocumentWrapperTags(html: string): DocumentGuardResult {
  if (!html) return { html, stripped: false, strippedTags: [] }

  let out = html
  const strippedTags: string[] = []

  if (/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi.test(out)) strippedTags.push('head')
  out = out.replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, '')

  if (/<!DOCTYPE\s+html[^>]*>/gi.test(out)) strippedTags.push('doctype')
  out = out.replace(/<!DOCTYPE\s+html[^>]*>/gi, '')

  if (/<\/?html\b[^>]*>/gi.test(out)) strippedTags.push('html')
  out = out.replace(/<\/?html\b[^>]*>/gi, '')

  if (/<\/?body\b[^>]*>/gi.test(out)) strippedTags.push('body')
  out = out.replace(/<\/?body\b[^>]*>/gi, '')

  out = out.replace(/\n{3,}/g, '\n\n').trim()

  return { html: out, stripped: strippedTags.length > 0, strippedTags }
}

/**
 * Post-condition: the final artifact must never contain a document-wrapper
 * tag. Returns a blocking reason when one is found — never silently ship
 * broken structure.
 */
export function assertNoDocumentWrapperTags(html: string): string | undefined {
  const found: string[] = []
  if (/<!DOCTYPE\s+html/i.test(html)) found.push('<!DOCTYPE html>')
  if (/<\/?html\b/i.test(html)) found.push('<html>')
  if (/<\/?head\b/i.test(html)) found.push('<head>')
  if (/<\/?body\b/i.test(html)) found.push('<body>')
  if (found.length === 0) return undefined
  return `Document-structure post-condition failed: article content contains stray ${found.join(', ')} tag(s) — articles.content is a body-only fragment; the live page supplies its own <head>/<body>.`
}
