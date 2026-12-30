/**
 * What the site-wide checks read of a page, saved when it is crawled so they
 * never load its HTML again (a 167-page shop is 54 MB of HTML).
 *
 * `html` is a skeleton the checks parse exactly as they parse the page: head
 * metadata, h1, links, stylesheets and scripts in document order and in the
 * same head/body position, without text or styling. `page-digest.test.ts`
 * runs every site-wide check on both and compares the results.
 *
 * Two checks still read the full HTML, of a few pages: the duplicate-URL
 * comparison (12 sampled pages) and the privacy policy itself.
 */
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { scanPagePrivacy, type PagePrivacyScan } from '@/lib/compliance/inventory'
import { isPrivacyLinkText } from '@/lib/compliance/policy-diff'
import { indexDiagnosisWordCount } from '@/lib/fix-strategies/shared/index-diagnosis'
import { isSitemapXmlDocument } from '@/lib/fix-strategies/shared/sitemap-xml'
import { HREF_RE, withoutNonLinks } from '@/lib/fix-strategies/topic-1/extract-anchors'
import { detectPlatformFromHtml } from '@/lib/site-fix-status'

export const PAGE_DIGEST_VERSION = 1

export type PageDigest = {
  v: number
  html: string
  words: number
  privacy: PagePrivacyScan
  platform: string | null
}

type Element = DefaultTreeAdapterMap['element']
type AttrPositions = Record<string, { startOffset: number; endOffset: number }>
type Node = DefaultTreeAdapterMap['node']

/** Resource hints and icons: no check reads them. */
const LINK_REL_IGNORED = /^(?:preload|modulepreload|prefetch|preconnect|dns-prefetch|prerender|icon|shortcut icon|apple-touch-icon.*|mask-icon|manifest|pingback|profile)$/i
const ANCHOR_ATTRS = /^(?:href|rel|onclick|data-(?:page|paged|url|href))$/
/** The attributes a "next page" control without a link can carry. */
const PAGER_ATTRS = ['data-page', 'data-paged', 'data-url', 'data-href', 'onclick']
const PAGER_VALUE = /[?&]page(?:d|num)?=\d+|\/page\/\d+/i
const PAGER_TAGS = new Set(['button', 'div', 'span'])

export function buildPageDigest(html: string): PageDigest {
  return {
    v: PAGE_DIGEST_VERSION,
    html: skeleton(html),
    words: indexDiagnosisWordCount(html),
    privacy: scanPagePrivacy(html),
    platform: detectPlatformFromHtml(html),
  }
}

function skeleton(html: string): string {
  if (!html) return ''
  if (isSitemapXmlDocument(html)) {
    return /<urlset\b/i.test(html) ? '<?xml version="1.0"?><urlset></urlset>' : '<?xml version="1.0"?><sitemapindex></sitemapindex>'
  }
  const doc = parse(html, { sourceCodeLocationInfo: true })
  const root = doc.childNodes.find((n): n is Element => n.nodeName === 'html')
  const section = (name: string) => root?.childNodes.find((n): n is Element => n.nodeName === name)

  type Piece = { at: number; text: string }
  const head: Piece[] = []
  const body: Piece[] = []
  const anchorsAt = new Set<number>()
  // Links as the link checks see them, wherever they are in the source.
  const seenByRegex = new Map([...withoutNonLinks(html).matchAll(HREF_RE)].map((m) => [m.index!, m[0]]))
  const privacyLinks = new Set(
    [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["'][^"']+["'][^>]*>([\s\S]*?)<\/a>/gi)]
      .filter((m) => isPrivacyLinkText(m[1]!))
      .map((m) => m.index!),
  )

  const visit = (node: Node, out: Piece[]) => {
    if (!('tagName' in node)) return
    const el = node
    const start = el.sourceCodeLocation?.startTag ?? el.sourceCodeLocation
    if (start) {
      const text = keep(el, html.slice(start.startOffset, start.endOffset))
      if (text) out.push({ at: start.startOffset, text })
    }
    for (const child of el.childNodes) visit(child, out)
  }

  const attrsOf = (el: Element, wanted: (name: string) => boolean): string => {
    // Void elements carry the attribute positions on the element itself.
    const loc = el.sourceCodeLocation as { attrs?: AttrPositions; startTag?: { attrs?: AttrPositions } } | null | undefined
    const at = loc?.startTag?.attrs ?? loc?.attrs ?? {}
    return el.attrs
      .filter((a) => wanted(a.name) && at[a.name])
      .map((a) => ` ${html.slice(at[a.name]!.startOffset, at[a.name]!.endOffset)}`)
      .join('')
  }

  const keep = (el: Element, tag: string): string | null => {
    const attr = (n: string) => el.attrs.find((a) => a.name === n)?.value
    switch (el.tagName) {
      case 'a': {
        const at = el.sourceCodeLocation!.startTag!.startOffset
        const text = privacyLinks.has(at) ? 'privacy' : ''
        const kept = attrsOf(el, (n) => ANCHOR_ATTRS.test(n))
        anchorsAt.add(at)
        // A tag the link pattern reads differently from the parser stays whole.
        const plain = seenByRegex.has(at) === (attr('href') != null) && !tag.slice(0, -1).includes('>')
        return `${plain ? `<a${kept}>` : tag}${text}</a>`
      }
      case 'title':
      case 'h1':
        return `<${el.tagName}>${escapeText(textOf(el))}</${el.tagName}>`
      case 'meta':
      case 'base':
        return tag
      case 'link':
        return LINK_REL_IGNORED.test((attr('rel') ?? '').trim()) ? null : tag
      case 'script':
        return attr('src') || attr('id') === '__NEXT_DATA__' ? `<script${attrsOf(el, (n) => n === 'src' || n === 'id')}></script>` : null
      default: {
        if (!PAGER_TAGS.has(el.tagName)) return null
        if (!PAGER_VALUE.test(PAGER_ATTRS.map((n) => attr(n)).filter(Boolean).join(' '))) return null
        return `<${el.tagName}${attrsOf(el, (n) => PAGER_ATTRS.includes(n))}></${el.tagName}>`
      }
    }
  }

  for (const [el, out] of [[section('head'), head], [section('body'), body]] as const) {
    for (const child of el?.childNodes ?? []) visit(child, out)
  }
  // Links the parser does not see but the link pattern does: in <noscript>,
  // which the parser reads as text. There both stay true.
  for (const [at, match] of seenByRegex) {
    if (!anchorsAt.has(at)) body.push({ at, text: `<noscript>${match}></a></noscript>` })
  }
  const join = (p: Piece[]) => p.sort((a, b) => a.at - b.at).map((x) => x.text).join('\n')
  const htmlTag = root?.sourceCodeLocation?.startTag
  return `<!doctype html>${htmlTag ? html.slice(htmlTag.startOffset, htmlTag.endOffset) : '<html>'}<head>${join(head)}</head><body>${join(body)}</body></html>`
}

function textOf(node: Node): string {
  if (node.nodeName === '#text') return (node as DefaultTreeAdapterMap['textNode']).value
  return 'childNodes' in node ? node.childNodes.map(textOf).join('') : ''
}

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
