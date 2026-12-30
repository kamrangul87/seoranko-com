/** What the owner reads about topic 75. Every claim is in the sources of finding-class.ts. */
import { contentMissing, type JsOnlyReason, type PageFacts } from '@/lib/crawl-render/page-facts'
import type { JsOnlyEvidence, JsOnlyExample } from './detect'

export const AI_LABEL = 'AI crawlers may not see this'

const n = (x: number) => x.toLocaleString('en-US')
const words = (x: number) => `${n(x)} word${x === 1 ? '' : 's'}`

export function comparisonRows(raw: PageFacts, rendered: PageFacts | null): Array<{ label: string; raw: string; rendered: string; same: boolean }> {
  const row = (label: string, get: (f: PageFacts) => string, same?: boolean) => {
    const a = get(raw)
    const b = rendered ? get(rendered) : 'Not compared'
    return { label, raw: a, rendered: b, same: same ?? (rendered == null || a.toLowerCase() === b.toLowerCase()) }
  }
  return [
    row('Words', (f) => n(f.words), rendered == null || !contentMissing(raw, rendered)),
    row('Title', (f) => f.title ?? 'None'),
    row('Main heading (H1)', (f) => f.h1 ?? 'None'),
    row('Canonical', (f) => f.canonical ?? 'None'),
    row('Robots', (f) => f.robots ?? 'No rule'),
    row('Internal links', (f) => n(f.links), rendered == null || !(raw.links === 0 && rendered.links > 0)),
    row('Structured data', (f) => f.structuredData.join(', ') || 'None'),
  ]
}

const SEEN: Record<JsOnlyReason, (e: JsOnlyExample) => string> = {
  robots: (e) => (e.raw.noindex ? 'noindex in the HTML, removed by JavaScript' : 'noindex added by JavaScript'),
  canonical: (e) => `canonical ${e.raw.canonical ?? 'missing'} in the HTML, ${e.rendered.canonical ?? 'missing'} after JavaScript`,
  links: (e) => `no internal links in the HTML, ${n(e.rendered.links)} after JavaScript`,
  content: (e) => `${words(e.raw.words)} in the HTML, ${n(e.rendered.words)} after JavaScript`,
  title: () => 'a different title',
  h1: () => 'a different main heading',
}

export function seenText(e: JsOnlyExample): string {
  const s = e.reasons.map((r) => SEEN[r](e)).join('; ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

const BUILD_FIX: Record<string, string> = {
  next: 'This is a Next.js site: load this content in server components, so it is in the HTML, instead of fetching it in client-only components.',
  nuxt: 'This is a Nuxt site: keep server rendering (ssr) on for these pages and load their content on the server.',
  gatsby: 'This is a Gatsby site: load this content when the site is built, not in the browser.',
  vite: 'This site is a Vite app that builds its pages in the browser: prerender the key pages at build time, or add server-side rendering (SSR).',
  react: 'This site is a React app that builds its pages in the browser: prerender the key pages at build time, or add server-side rendering (SSR).',
  angular: 'This is an Angular app: turn on server-side rendering or prerendering for the key pages.',
  vue: 'This site is a Vue app that builds its pages in the browser: prerender the key pages at build time, or add server-side rendering (SSR).',
}
const ANY_FIX = 'Put this content in the HTML your server sends: render the key pages on the server, or prerender them.'

export function whatToDoText(ev: JsOnlyEvidence): string {
  const reasons = new Set(ev.examples.flatMap((e) => e.reasons))
  const steps: string[] = []
  if (reasons.has('robots')) steps.push('Set the robots tag in the HTML itself: JavaScript can’t be relied on to change it.')
  if (reasons.has('canonical')) steps.push('Set one canonical in the HTML and keep JavaScript from changing it.')
  if (reasons.has('links')) steps.push('Put your menu and main links in the HTML as ordinary links.')
  if (['links', 'content', 'title', 'h1'].some((r) => reasons.has(r as JsOnlyReason))) steps.push(BUILD_FIX[ev.framework ?? ''] ?? ANY_FIX)
  return `${steps.join(' ')} Then run a new crawl.`
}

export function jsOnlyEvidence(kind: string, ev: Record<string, unknown> | null | undefined): JsOnlyEvidence | null {
  if (kind !== 'content/only-after-javascript') return null
  const e = ev as Partial<JsOnlyEvidence> | null | undefined
  return Array.isArray(e?.examples) && e.examples.length ? (e as JsOnlyEvidence) : null
}
