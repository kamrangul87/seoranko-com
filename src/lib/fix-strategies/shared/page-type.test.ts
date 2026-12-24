import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { detectPageType } from './page-type'
import { extractStructuredData } from './structured-data-extract'

const dir = join(__dirname, '__fixtures__', 'page-type')
const detect = (file: string, url: string) => {
  const html = readFileSync(join(dir, file), 'utf8')
  return detectPageType({ html, url, extraction: extractStructuredData(html, url) })
}

describe('detectPageType', () => {
  it('product: WooCommerce single-product + Product JSON-LD', () => {
    const r = detect('product-woocommerce.html', 'https://shop.example/product/oak-coffee-table/')
    expect(r.type).toBe('product')
    expect(r.signals).toContain('woocommerce:single-product')
    expect(r.signals).toContain('schema:Product')
  })

  it('product: Shopify page type, no schema', () => {
    expect(detect('product-shopify.html', 'https://shop.example/products/linen-cushion').type).toBe('product')
  })

  it('legal: privacy page tagged og:type=article by an SEO plugin is not an article', () => {
    const r = detect('legal-privacy.html', 'https://shop.example/privacy-policy/')
    expect(r.type).toBe('legal')
  })

  it('legal: detected from the title when the URL says nothing', () => {
    expect(detect('legal-privacy.html', 'https://shop.example/page-3/').type).toBe('legal')
  })

  it('article: published_time + single-post + byline', () => {
    const r = detect('article-blog.html', 'https://shop.example/how-to-care-for-oak/')
    expect(r.type).toBe('article')
    expect(r.signals).toEqual(expect.arrayContaining(['article:published_time', 'wordpress:single-post', 'byline+date']))
  })

  it('category: WooCommerce product_cat archive', () => {
    const r = detect('category-woocommerce.html', 'https://shop.example/product-category/sofas/')
    expect(r.type).toBe('category')
    expect(r.signals).toContain('woocommerce:archive')
  })

  it('category: Shopify collection', () => {
    expect(detect('category-shopify.html', 'https://shop.example/collections/cushions').type).toBe('category')
  })

  it('contact page wrapped in <article> is contact', () => {
    expect(detect('contact.html', 'https://shop.example/contact-us/').type).toBe('contact')
  })

  it('plain CMS page with og:type=article and <article> is not an article', () => {
    expect(detect('plain-page.html', 'https://shop.example/our-story/').type).toBe('other')
  })

  it('home: site root', () => {
    expect(detect('plain-page.html', 'https://shop.example/').type).toBe('home')
  })

  it('URL fallback only when no on-page signal', () => {
    const html = '<html><head><title>x</title></head><body><h1>x</h1></body></html>'
    expect(detectPageType({ html, url: 'https://s.example/blog/hello-world' }).type).toBe('article')
    expect(detectPageType({ html, url: 'https://s.example/product/thing' }).type).toBe('product')
    expect(detectPageType({ html, url: 'https://s.example/shop/' }).type).toBe('category')
  })
})
