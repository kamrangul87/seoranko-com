/**
 * RAW_RENDER_MISMATCH — content/link signals present only in raw pre-hydration
 * HTML (informational bucket, never actionable).
 */

import { detectRenderNeeded } from './detect'
import {
  SHELL_MISMATCH_MIN_EXTRA_WORDS,
  buildShellEvidence,
} from './shell'
import type { PageRenderEvidence } from './types'

function bodyWords(html: string): number {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.split(' ').filter(Boolean).length
}

function internalAnchorCount(html: string, originHost: string): number {
  const hrefs = Array.from(html.matchAll(/<a\s[^>]*href\s*=\s*["']([^"']+)["']/gi)).map(
    (m) => m[1],
  )
  return hrefs.filter((h) => {
    if (h.startsWith('/') && !h.startsWith('//')) return true
    try {
      return new URL(h, `https://${originHost}`).hostname.replace(/^www\./, '') ===
        originHost.replace(/^www\./, '')
    } catch {
      return false
    }
  }).length
}

export type RawRenderMismatchFinding = {
  code: 'RAW_RENDER_MISMATCH'
  bucket: 'informational'
  verdict: 'raw-render-mismatch'
  detail: string
  pageUrl: string
  evidence: {
    rawWords: number
    renderedWords: number
    rawInternalLinks: number
    renderedInternalLinks: number
    rawHtmlHash: string
    renderedHtmlHash: string | null
    renderMode: string
    /** Shell signal (dossier topic 67): raw HTML lacks what the rendered DOM has. */
    spaShell: boolean
    mountNode: string | null
    rawVisibleWords: number
    renderedVisibleWords: number | null
    rawTitle: string | null
    renderedTitle: string | null
    rawH1: string | null
    renderedH1: string | null
  }
}

/**
 * When rendered HTML is available and raw looked like a shell, surface an
 * informational mismatch instead of actionable thin-content / orphan-link findings.
 */
export function buildRawRenderMismatch(input: {
  pageUrl: string
  evidence: PageRenderEvidence
  originHost: string
}): RawRenderMismatchFinding | null {
  const { evidence } = input
  if (evidence.renderMode !== 'rendered' || !evidence.renderedHtml) return null
  if (!detectRenderNeeded(evidence.rawHtml).needed) return null

  const rawWords = bodyWords(evidence.rawHtml)
  const renderedWords = bodyWords(evidence.renderedHtml)
  const rawLinks = internalAnchorCount(evidence.rawHtml, input.originHost)
  const renderedLinks = internalAnchorCount(evidence.renderedHtml, input.originHost)

  const thinOnlyInRaw = rawWords < 50 && renderedWords >= 100
  const orphansOnlyInRaw = rawLinks === 0 && renderedLinks > 0
  const shell = evidence.shell ?? buildShellEvidence(evidence.rawHtml, evidence.renderedHtml)
  const renderedVisible = shell.rendered?.visibleWords ?? null
  const shellContentOnlyAfterRender =
    shell.raw.isShell &&
    renderedVisible != null &&
    renderedVisible - shell.raw.visibleWords >= SHELL_MISMATCH_MIN_EXTRA_WORDS
  if (!thinOnlyInRaw && !orphansOnlyInRaw && !shellContentOnlyAfterRender) return null

  const parts: string[] = []
  if (shellContentOnlyAfterRender) {
    parts.push(
      `app shell (#${shell.raw.mountNode}) serves ${shell.raw.visibleWords} visible words; rendered DOM has ${renderedVisible}`,
    )
  }
  if (thinOnlyInRaw) {
    parts.push(`raw body ${rawWords} words vs rendered ${renderedWords} words`)
  }
  if (orphansOnlyInRaw) {
    parts.push(`raw internal links ${rawLinks} vs rendered ${renderedLinks}`)
  }

  return {
    code: 'RAW_RENDER_MISMATCH',
    bucket: 'informational',
    verdict: 'raw-render-mismatch',
    detail: `Pre-hydration artefact: ${parts.join('; ')}. Judged from rendered DOM — not an actionable fix.`,
    pageUrl: input.pageUrl,
    evidence: {
      rawWords,
      renderedWords,
      rawInternalLinks: rawLinks,
      renderedInternalLinks: renderedLinks,
      rawHtmlHash: evidence.rawHtmlHash,
      renderedHtmlHash: evidence.renderedHtmlHash,
      renderMode: evidence.renderMode,
      spaShell: shell.raw.isShell,
      mountNode: shell.raw.mountNode,
      rawVisibleWords: shell.raw.visibleWords,
      renderedVisibleWords: renderedVisible,
      rawTitle: shell.raw.title,
      renderedTitle: shell.rendered?.title ?? null,
      rawH1: shell.raw.h1,
      renderedH1: shell.rendered?.h1 ?? null,
    },
  }
}
