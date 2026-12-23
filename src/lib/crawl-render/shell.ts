/**
 * Deterministic single-page-app shell detection on RAW served HTML.
 *
 * A page is a shell when all three hold:
 *   1. visible body text is below SHELL_MAX_VISIBLE_WORDS,
 *   2. the body has a known client mount node (SHELL_MOUNT_NODE_IDS), and
 *   3. it loads at least SHELL_MIN_BUNDLE_SCRIPTS application bundle(s)
 *      (`<script type="module" src>` or a src matching SHELL_BUNDLE_SRC_PATTERNS).
 *
 * Why this exists: the older render trigger only looked at "≥ 50 words",
 * "≥ 1 anchor" and "title + h1 present". autodun.com's Vite homepage ships a
 * pre-render fallback inside #root (an h1 plus a nav of 12 links, ~75 words),
 * which passed all three, so the page was never rendered and its content
 * detectors judged the fallback instead of what the app renders (0 renders on
 * every December crawl).
 *
 * Pure function; no network. Thresholds are product constants with a test each.
 */

/** Visible words in raw HTML at or above this → not a shell (server-rendered content). */
export const SHELL_MAX_VISIBLE_WORDS = 150

/** Element ids client frameworks mount into. */
export const SHELL_MOUNT_NODE_IDS = [
  'root',
  'app',
  '__next',
  '__nuxt',
  '___gatsby',
  'svelte',
  'q-app',
] as const

/** Minimum application bundle scripts for the shell signal. */
export const SHELL_MIN_BUNDLE_SCRIPTS = 1

/** Script src shapes emitted by common bundlers (Vite, Next, CRA, Nuxt, generic). */
export const SHELL_BUNDLE_SRC_PATTERNS: readonly RegExp[] = [
  /\/assets\/[^"'?#]+\.m?js(?:[?#]|$)/i,
  /\/_next\/static\//i,
  /\/_nuxt\//i,
  /\/static\/js\/[^"'?#]+\.js(?:[?#]|$)/i,
  /\/build\/[^"'?#]+\.js(?:[?#]|$)/i,
  /(?:^|\/)(?:main|app|index|bundle|chunk|vendors?)[.-][a-z0-9_-]{6,}\.m?js(?:[?#]|$)/i,
]

/**
 * Rendered DOM must add at least this many visible words over raw before the
 * shell is reported as a raw/rendered mismatch (dossier topic 67).
 */
export const SHELL_MISMATCH_MIN_EXTRA_WORDS = 50

export type ShellSignal = {
  isShell: boolean
  visibleWords: number
  /** First mount node id found, e.g. "root". */
  mountNode: string | null
  bundleScripts: number
  title: string | null
  h1: string | null
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
}

function bodyOf(html: string): string {
  const m = html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)
  return m ? m[1]! : html
}

/** Visible words in a document body: no script/style/noscript/template/head. */
export function visibleWordCount(html: string): number {
  const text = decodeBasicEntities(
    bodyOf(html)
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<template\b[\s\S]*?<\/template>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
}

export function firstTitle(html: string): string | null {
  const m = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  const t = m ? decodeBasicEntities(m[1]!.replace(/\s+/g, ' ').trim()) : ''
  return t || null
}

export function firstH1(html: string): string | null {
  const m = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)
  const t = m
    ? decodeBasicEntities(m[1]!.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    : ''
  return t || null
}

function findMountNode(html: string): string | null {
  for (const id of SHELL_MOUNT_NODE_IDS) {
    const re = new RegExp(`<[a-z][a-z0-9-]*\\b[^>]*\\bid\\s*=\\s*["']${id.replace(/[$]/g, '\\$')}["']`, 'i')
    if (re.test(html)) return id
  }
  return null
}

function countBundleScripts(html: string): number {
  let n = 0
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
    const attrs = m[1] ?? ''
    const src = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1]
    if (!src) continue
    const isModule = /\btype\s*=\s*["']module["']/i.test(attrs)
    if (isModule || SHELL_BUNDLE_SRC_PATTERNS.some((re) => re.test(src))) n++
  }
  return n
}

export function detectSpaShell(rawHtml: string): ShellSignal {
  const visibleWords = visibleWordCount(rawHtml)
  const mountNode = findMountNode(rawHtml)
  const bundleScripts = countBundleScripts(rawHtml)
  return {
    isShell:
      visibleWords < SHELL_MAX_VISIBLE_WORDS &&
      mountNode != null &&
      bundleScripts >= SHELL_MIN_BUNDLE_SCRIPTS,
    visibleWords,
    mountNode,
    bundleScripts,
    title: firstTitle(rawHtml),
    h1: firstH1(rawHtml),
  }
}

/** Raw vs rendered comparison stored as per-page evidence. */
export type ShellEvidence = {
  raw: ShellSignal
  rendered: { visibleWords: number; title: string | null; h1: string | null } | null
}

export function buildShellEvidence(rawHtml: string, renderedHtml: string | null): ShellEvidence {
  return {
    raw: detectSpaShell(rawHtml),
    rendered: renderedHtml
      ? {
          visibleWords: visibleWordCount(renderedHtml),
          title: firstTitle(renderedHtml),
          h1: firstH1(renderedHtml),
        }
      : null,
  }
}
