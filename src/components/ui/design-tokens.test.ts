/**
 * The signed-in app uses only the design tokens. Starting from every file in
 * src/app/dashboard, this follows imports to every component a signed-in page
 * can show, and scans those. Allow-list: see src/design/tokens.ts.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { NON_TEXT_PAIRS, STATUS, TEXT_PAIRS, TYPE } from '@/design/tokens'

const ROOT = path.resolve(__dirname, '../../..')
const TOKENS = 'src/design/tokens.ts'
const ALLOWED = new Set([TOKENS, 'src/components/SeorankoLogo.tsx'])

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith('@/')
    ? path.join(ROOT, 'src', spec.slice(2))
    : spec.startsWith('.')
      ? path.resolve(path.dirname(from), spec)
      : null
  if (!base) return null
  for (const c of [base, `${base}.tsx`, `${base}.ts`, `${base}/index.tsx`, `${base}/index.ts`]) {
    if (existsSync(c) && statSync(c).isFile()) return c
  }
  return null
}

/** Screens and components (not lib code, which draws nothing). */
function signedInFiles(): string[] {
  const queue = walk(path.join(ROOT, 'src/app/dashboard')).filter((f) => /\.(tsx?|css)$/.test(f) && !/\.test\./.test(f))
  const seen = new Set<string>()
  while (queue.length > 0) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const m of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const next = resolveImport(file, m[1])
      if (next && /src\/(app\/dashboard|components|design)\//.test(next)) queue.push(next)
    }
  }
  return [...seen].map((f) => path.relative(ROOT, f)).sort()
}

const files = signedInFiles()
const scanned = files.filter((f) => !ALLOWED.has(f))

function code(file: string): string {
  return readFileSync(path.join(ROOT, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
}

function hits(re: RegExp): string[] {
  return scanned.flatMap((f) => [...code(f).matchAll(re)].map((m) => `${f}: ${m[0]}`))
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('contrast', () => {
  it('computes known ratios', () => {
    expect(contrast('#FFFFFF', '#000000')).toBeCloseTo(21, 5)
    expect(contrast('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2)
  })
  it.each(TEXT_PAIRS.map((p) => [p.name, p] as const))('%s passes AA for text', (_n, p) => {
    expect(contrast(p.fg, p.bg)).toBeGreaterThanOrEqual(4.5)
  })
  it.each(NON_TEXT_PAIRS.map((p) => [p.name, p] as const))('%s passes AA for controls', (_n, p) => {
    expect(contrast(p.fg, p.bg)).toBeGreaterThanOrEqual(3)
  })
  it('covers every status', () => {
    for (const s of Object.values(STATUS)) {
      expect(TEXT_PAIRS.some((p) => p.fg === s.fg && p.bg === s.bg)).toBe(true)
    }
  })
})

describe('only tokens are used in the signed-in app', () => {
  it('finds the screens and the shared components', () => {
    expect(files).toContain('src/app/dashboard/findings/page.tsx')
    expect(files).toContain('src/components/ui/StatusChip.tsx')
    expect(files.length).toBeGreaterThan(40)
  })
  it('has no colour outside the tokens file', () => {
    expect(hits(/#[0-9a-fA-F]{3,8}\b(?=['"\s;\])])|\b(?:rgba?|hsla?)\(/g)).toEqual([])
  })
  it('has no font size outside the tokens file', () => {
    expect(hits(/text-\[\d[^\]]*\]|\bfontSize\s*[:=]|font-size\s*:(?!\s*theme\()|(?<![\w-])text-(?:xs|sm|base|lg|xl|\dxl)\b/g)).toEqual([])
  })
  it('has no default palette or older colour names', () => {
    expect(
      hits(
        /(?<![\w-])(?:bg|text|border|ring|outline|divide|fill|stroke|from|to|via)-(?:(?:gray|slate|zinc|neutral|stone|red|green|emerald|lime|amber|yellow|blue|cyan|orange|indigo|violet|purple|pink|rose|sky|teal|fuchsia)-\d+|white\b|black\b)/g,
      ),
    ).toEqual([])
  })
  it('keeps the smallest size for uppercase labels', () => {
    expect(TYPE.meta[0]).toBe('12px')
    const loose = scanned.flatMap((f) =>
      code(f)
        .split('\n')
        .filter((l) => /(?<![\w-])text-meta\b/.test(l) && !/\buppercase\b/.test(l))
        .map((l) => `${f}: ${l.trim()}`),
    )
    expect(loose).toEqual([])
  })
})

describe('no internal wording on signed-in screens', () => {
  it('has none of the removed labels', () => {
    expect(hits(/\bCap \d|\bCap \{|\bCap \$|\bChunk\b|\d internal\b|\}\s*internal\b|\brendered`|privacy notice assembler/gi)).toEqual([])
  })
  it('no signed-in page can show the privacy notice assembler', () => {
    expect(files).not.toContain('src/components/PrivacyNoticeAssembler.tsx')
  })
  it('has no internal code names', () => {
    expect(hits(/>[^<{}]*\b(?:dossier|topic \d+|orchestrator|post-crawl|bucket|verdict)\b[^<{}]*</gi)).toEqual([])
  })
})
