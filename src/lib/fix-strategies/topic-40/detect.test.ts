import { describe, expect, it } from 'vitest'
import { detectArticleSchemaMissing } from './detect'

function page(body: string, head = '<title>Post</title>'): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`
}

describe('topic 40 — article JSON-LD missing', () => {
  it('proposes Article JSON-LD when page looks like an article and no JSON-LD exists', () => {
    const h = page(
      '<article><h1>Great news</h1><time datetime="2024-10-01">1 Oct 2024</time><p>Body.</p></article>',
      '<title>Great news</title><meta name="author" content="Jane Doe" /><meta property="article:published_time" content="2024-10-01T09:00:00Z" />',
    )
    const r = detectArticleSchemaMissing({ html: h, pageUrl: 'https://example.com/blog/great-news' })
    expect(r.findings.some((f) => f.verdict === 'auto-add-article-json-ld')).toBe(true)
    const f = r.findings[0]!
    const jl = f.proposed.jsonLd as {
      headline?: string
      author?: { name?: string }
      ['@type']?: string
    }
    expect(jl.headline).toBe('Great news')
    expect(jl.author?.name).toBe('Jane Doe')
    expect(jl['@type']).toBe('Article')
  })

  it('suppresses when JSON-LD already present', () => {
    const ld = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Article","headline":"Great news"}</script>`
    const h = page(
      `<article><h1>Great news</h1><p>Body.</p></article>${ld}`,
      '<title>Great news</title>',
    )
    const r = detectArticleSchemaMissing({ html: h, pageUrl: 'https://example.com/post' })
    expect(r.findings).toHaveLength(0)
    expect(r.suppressed.some((s) => s.verdict === 'ok')).toBe(true)
  })

  it('suppresses on non-article pages (e.g., index listing)', () => {
    const h = page('<h1>Blog</h1><p>Index.</p>')
    const r = detectArticleSchemaMissing({ html: h, pageUrl: 'https://example.com/blog/' })
    expect(r.findings).toHaveLength(0)
  })

  it('never suggests Article markup on legal, contact, product or category pages', () => {
    const wrap = (title: string, extra = '') =>
      page(`<article><h1>${title}</h1><time datetime="2024-10-01">1 Oct</time><p>Body.</p></article>${extra}`,
        `<title>${title}</title><meta property="og:type" content="article" /><meta name="author" content="Shop" />`)
    const cases: Array<[string, string]> = [
      [wrap('Privacy Policy'), 'https://shop.example/privacy-policy/'],
      [wrap('Terms and Conditions'), 'https://shop.example/terms/'],
      [wrap('Contact Us'), 'https://shop.example/contact/'],
      [wrap('Oak Table', '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Oak Table"}</script>'), 'https://shop.example/product/oak-table/'],
      [wrap('Sofas'), 'https://shop.example/product-category/sofas/'],
    ]
    for (const [html, url] of cases) {
      const r = detectArticleSchemaMissing({ html, pageUrl: url })
      expect(r.findings, url).toHaveLength(0)
      expect(r.suppressed[0]?.verdict).toBe('suppress-not-article')
    }
  })
})
