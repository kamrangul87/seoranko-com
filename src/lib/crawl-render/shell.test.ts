import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  SHELL_MAX_VISIBLE_WORDS,
  SHELL_MIN_BUNDLE_SCRIPTS,
  SHELL_MISMATCH_MIN_EXTRA_WORDS,
  detectSpaShell,
  visibleWordCount,
} from './shell'
import { detectRenderNeeded } from './detect'
import { buildRawRenderMismatch } from './raw-render-mismatch'
import { resolvePageRender } from './resolve'

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ')

/** Shape of autodun.com's Vite homepage on 17 Dec 2026: pre-render fallback inside #root. */
const VITE_SHELL_WITH_FALLBACK = `<!doctype html>
<html lang="en"><head>
<meta charset="UTF-8" />
<title>Example | Free tools</title>
<meta name="description" content="Tools." />
<link rel="canonical" href="https://example.test/" />
<script src="/consent.js"></script>
<script type="module" crossorigin src="/assets/index-uTJXMqbz.js"></script>
<link rel="stylesheet" href="/assets/index-dP9qyrZK.css">
</head>
<body>
<div id="root"><h1>Example | Free tools for drivers</h1>
<nav><p>Free tools: <a href="https://a.example.test">A</a> and <a href="https://b.example.test">B</a>.</p>
<ul>
<li><a href="/blog">Blog</a></li><li><a href="/about">About</a></li><li><a href="/contact">Contact</a></li>
<li><a href="/privacy">Privacy Policy</a></li>
<li><a href="/blog/one.html">Guide one about something useful</a></li>
<li><a href="/blog/two.html">Guide two about something else</a></li>
<li><a href="/blog/three.html">Guide three on another topic entirely</a></li>
</ul></nav></div>
<script type="application/ld+json">{"@type":"Organization","name":"x"}</script>
</body></html>`

const SERVER_RENDERED = `<!doctype html><html><head><title>Article</title>
<script src="/js/analytics.js"></script></head>
<body><header><a href="/">Home</a></header><main><h1>A real article</h1>
<p>${words(400)}</p></main></body></html>`

describe('SPA shell detection (raw HTML)', () => {
  it('a Vite shell with a pre-render fallback is a shell, and triggers rendering', () => {
    const s = detectSpaShell(VITE_SHELL_WITH_FALLBACK)
    expect(s.isShell).toBe(true)
    expect(s.mountNode).toBe('root')
    expect(s.bundleScripts).toBeGreaterThanOrEqual(1)
    expect(s.visibleWords).toBeLessThan(SHELL_MAX_VISIBLE_WORDS)
    expect(s.h1).toBe('Example | Free tools for drivers')
    const rn = detectRenderNeeded(VITE_SHELL_WITH_FALLBACK)
    expect(rn.reasons).toContain('spa_shell')
    expect(rn.needed).toBe(true)
  })

  it('the real autodun.com homepage from the 17 Dec crawl (0 renders) is now rendered', () => {
    const html = readFileSync(join(__dirname, '__fixtures__', 'vite-shell-autodun-home.html'), 'utf8')
    // Byte-identical to raw_html_hash of run 48471740 job https://autodun.com/.
    expect(createHash('sha256').update(html, 'utf8').digest('hex')).toBe(
      'c4ba1fff5b8a54f475be9f327cba4c437fe6994ac4c0fffcacb0de5008b25bb1',
    )
    const rn = detectRenderNeeded(html)
    // Every pre-Phase-4 reason passes on this page (fallback nav: 12 links,
    // ≥ 50 words, title + h1) — only the shell signal catches it.
    expect(rn.reasons).toEqual(['spa_shell'])
    const s = detectSpaShell(html)
    expect(s).toMatchObject({ isShell: true, mountNode: 'root' })
  })

  it('a normal server-rendered page is not a shell and does not trigger rendering', () => {
    expect(detectSpaShell(SERVER_RENDERED).isShell).toBe(false)
    expect(detectRenderNeeded(SERVER_RENDERED).needed).toBe(false)
  })

  it('threshold SHELL_MAX_VISIBLE_WORDS: at the threshold the page is not a shell', () => {
    const page = (n: number) =>
      `<html><body><div id="root"><p>${words(n)}</p></div><script type="module" src="/assets/index-abc12345.js"></script></body></html>`
    expect(detectSpaShell(page(SHELL_MAX_VISIBLE_WORDS - 1)).isShell).toBe(true)
    expect(detectSpaShell(page(SHELL_MAX_VISIBLE_WORDS)).isShell).toBe(false)
  })

  it('threshold mount node: no known mount node → not a shell', () => {
    const html = `<html><body><div id="content"><p>hi</p></div><script type="module" src="/assets/index-abc12345.js"></script></body></html>`
    expect(detectSpaShell(html).isShell).toBe(false)
    expect(detectSpaShell(html.replace('id="content"', 'id="__next"')).mountNode).toBe('__next')
    expect(detectSpaShell(html.replace('id="content"', 'id="__next"')).isShell).toBe(true)
  })

  it('threshold SHELL_MIN_BUNDLE_SCRIPTS: no bundle script → not a shell', () => {
    expect(SHELL_MIN_BUNDLE_SCRIPTS).toBe(1)
    const noBundle = `<html><body><div id="root"></div><script src="/js/analytics.js"></script></body></html>`
    expect(detectSpaShell(noBundle).bundleScripts).toBe(0)
    expect(detectSpaShell(noBundle).isShell).toBe(false)
    const nextBundle = noBundle.replace('/js/analytics.js', '/_next/static/chunks/main-1a2b3c.js')
    expect(detectSpaShell(nextBundle).isShell).toBe(true)
  })

  it('visible words ignore script, style, noscript and head', () => {
    const html = `<html><head><title>${words(500)}</title></head><body><script>${words(500)}</script><style>.a{}</style><noscript>${words(500)}</noscript><p>one two</p></body></html>`
    expect(visibleWordCount(html)).toBe(2)
  })

  it('skipRender on a shell records render_needed with the spa_shell reason (render deferred, not judged)', async () => {
    const ev = await resolvePageRender({
      url: 'https://example.test/',
      rawHtml: VITE_SHELL_WITH_FALLBACK,
      skipRender: true,
    })
    expect(ev.renderNeeded).toBe(true)
    expect(ev.renderNeededReasons).toContain('spa_shell')
    expect(ev.verdictSource).toBe('raw')
    expect(ev.shell?.raw.isShell).toBe(true)
  })

  it('RAW_RENDER_MISMATCH (dossier topic 67) fires on the shell signal when the rendered DOM adds content', () => {
    const rendered = VITE_SHELL_WITH_FALLBACK.replace(
      '</nav></div>',
      `</nav><main><h1>Rendered app</h1><p>${words(SHELL_MISMATCH_MIN_EXTRA_WORDS + 100)}</p></main></div>`,
    )
    const m = buildRawRenderMismatch({
      pageUrl: 'https://example.test/',
      originHost: 'example.test',
      evidence: {
        url: 'https://example.test/',
        renderMode: 'rendered',
        rawHtmlHash: 'a',
        renderedHtmlHash: 'b',
        renderNeeded: true,
        renderNeededReasons: ['spa_shell'],
        rawHtml: VITE_SHELL_WITH_FALLBACK,
        renderedHtml: rendered,
        renderError: null,
        renderTookMs: 1000,
      },
    })
    expect(m).not.toBeNull()
    expect(m!.bucket).toBe('informational')
    expect(m!.evidence.spaShell).toBe(true)
    expect(m!.evidence.mountNode).toBe('root')
    expect(m!.evidence.renderedVisibleWords!).toBeGreaterThan(m!.evidence.rawVisibleWords)
  })
})
