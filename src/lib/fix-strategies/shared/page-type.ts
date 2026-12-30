/**
 * Deterministic page-type detection from on-page signals.
 *
 * Structured-data checks follow the page type: Article markup is only
 * suggested for real article pages, Product markup is only validated where
 * it exists, and legal / contact / shop pages are never told to add
 * article markup.
 *
 * Signal order (strongest first): explicit platform markers (WooCommerce
 * body classes, Shopify page type), schema.org types in JSON-LD or
 * microdata, Open Graph / article meta, then URL patterns as a fallback.
 * No site, brand, market or language is assumed — URL words are matched in
 * the generic form most CMSs emit.
 */

import type { StructuredDataExtraction } from './structured-data-extract'

export type PageType =
  | 'home'
  | 'product'
  | 'category'
  | 'article'
  | 'legal'
  | 'contact'
  /** Cart, checkout, account, delivery, FAQ, about: never an article. */
  | 'service'
  | 'other'

export type PageTypeResult = {
  type: PageType
  /** Why — the signals that decided it, for evidence and tests. */
  signals: string[]
}

const PRODUCT_TYPES = /^(Product|ProductGroup|IndividualProduct|ProductModel|Car|Vehicle)$/
const CATEGORY_TYPES = /^(CollectionPage|OfferCatalog|SearchResultsPage)$/
const ARTICLE_TYPES = /^(Article|BlogPosting|NewsArticle|TechArticle|Report|ScholarlyArticle|LiveBlogPosting)$/
const CONTACT_TYPES = /^ContactPage$/

const LEGAL_PATH =
  /(^|\/)(privacy|privacy-policy|cookie|cookies|cookie-policy|terms|terms-and-conditions|terms-of-service|terms-of-use|conditions|legal|imprint|impressum|disclaimer|gdpr|returns?|returns-policy|refund|refund-policy|refunds|shipping-policy|delivery-policy|accessibility)(\/|\.html?$|$|-)/i
const LEGAL_TITLE =
  /\b(privacy policy|cookie policy|cookies policy|terms (and|&) conditions|terms of (service|use)|refund policy|returns? policy|shipping policy|delivery policy|legal notice|imprint|disclaimer)\b/i
const CONTACT_PATH = /(^|\/)(contact|contact-us|contactus|get-in-touch)(\/|\.html?$|$)/i
const SHOP_UTILITY_PATH =
  /(^|\/)(cart|basket|bag|checkout|order-received|order-pay|account|my-account|myaccount|customer|login|log-in|sign-in|register|wishlist|track-order|order-tracking|compare)(\/|\.html?$|$)/i
/** Service information at the site's top level: /delivery-assembly/, /faq, /size-guide/. */
const SERVICE_PATH =
  /^\/(?:pages\/|info\/|help\/)?(?:(?:delivery|shipping|postage|assembly|installation|warranty|guarantee|payment|finance|faqs?|help|support|customer-service|about|about-us|showroom|size-guide|sizing|track|store-locator|stores)(?:-(?:and-)?(?:information|info|details|options|policy|charges|costs?|times?|returns?|delivery|shipping|assembly|installation|collection|methods|us|locator))*)(?:\.html?)?\/?$/i
const PRODUCT_PATH = /(^|\/)(product|products|item|p)\/[^/]+/i
const CATEGORY_PATH =
  /(^|\/)(product-category|product-tag|collections?|category|categories|shop|store|catalog|catalogue|department)(\/|$)/i
const ARTICLE_PATH = /(^|\/)(blog|news|articles?|posts?|stories|journal|insights|guides?)\/[^/]+/i
const DATED_PATH = /\/(19|20)\d{2}\/(0?[1-9]|1[0-2])\/[^/]+/

function bodyClass(html: string): string {
  return html.match(/<body\b[^>]*\bclass=["']([^"']*)["']/i)?.[1] ?? ''
}

/**
 * Whole class names. A word-boundary match read the theme class
 * `ast-single-post`, which this theme puts on every page, as `single-post`.
 */
function hasClass(classes: ReadonlySet<string>, ...names: string[]): boolean {
  return names.some((n) => classes.has(n))
}

/**
 * True when the URL alone says the page can't be an article: shop utility,
 * legal, contact or service information.
 */
export function isNeverArticleUrl(url: string): boolean {
  const path = pathOf(url)
  return [SHOP_UTILITY_PATH, SERVICE_PATH, LEGAL_PATH, CONTACT_PATH].some((re) => re.test(path))
}

function metaProperty(html: string, prop: string): string | null {
  const re = new RegExp(
    `<meta\\s+[^>]*(?:property|name)=["']${prop.replace(/[.:]/g, '\\$&')}["'][^>]*content=["']([^"']*)["']|<meta\\s+[^>]*content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop.replace(/[.:]/g, '\\$&')}["']`,
    'i',
  )
  const m = html.match(re)
  return m ? (m[1] ?? m[2] ?? '').trim() : null
}

function titleText(html: string): string {
  const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ''
  const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? ''
  return `${t} ${h1}`.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
}

function shopifyPageType(html: string): string | null {
  return (
    html.match(/["']?pageType["']?\s*:\s*["']([a-z_]+)["']/i)?.[1]?.toLowerCase() ??
    null
  )
}

/** Primary types only: skip site-wide Organization / WebSite / BreadcrumbList. */
function schemaTypes(extraction: StructuredDataExtraction | null | undefined): string[] {
  if (!extraction) return []
  const out: string[] = []
  for (const n of extraction.nodes) {
    for (const t of n.types) out.push(String(t).replace(/^https?:\/\/schema\.org\//, ''))
  }
  return out
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return url
  }
}

/**
 * Detect the page type. `extraction` is the shared structured-data parse
 * (pass it when the caller already has it; otherwise only HTML and URL
 * signals are used).
 */
export function detectPageType(input: {
  html: string
  url: string
  extraction?: StructuredDataExtraction | null
}): PageTypeResult {
  const html = input.html ?? ''
  const path = pathOf(input.url)
  const cls = new Set(bodyClass(html).split(/\s+/).filter(Boolean))
  const types = schemaTypes(input.extraction)
  const ogType = (metaProperty(html, 'og:type') ?? '').toLowerCase()
  const shopify = shopifyPageType(html)
  const title = titleText(html)

  // Home: the site root, whatever markup it carries.
  if (path === '/' || path === '' || /^\/index\.html?$/i.test(path)) {
    return { type: 'home', signals: ['path:/'] }
  }

  // Shop utility and service pages before everything a theme or SEO plugin
  // adds to every page. The platform's own body classes cover translated URLs.
  if (hasClass(cls, 'woocommerce-cart', 'woocommerce-checkout', 'woocommerce-account', 'woocommerce-order-received')) {
    return { type: 'service', signals: ['woocommerce:utility-page'] }
  }
  if (SHOP_UTILITY_PATH.test(path) || SERVICE_PATH.test(path)) return { type: 'service', signals: [`path:${path}`] }

  // Legal and contact before article: CMS pages are often wrapped in
  // <article> and tagged og:type=article by SEO plugins.
  if (LEGAL_PATH.test(path)) return { type: 'legal', signals: [`path:${path}`] }
  if (hasClass(cls, 'page-template-legal', 'privacy-policy')) {
    return { type: 'legal', signals: ['body-class'] }
  }
  if (LEGAL_TITLE.test(title)) return { type: 'legal', signals: ['title'] }
  if (types.some((t) => CONTACT_TYPES.test(t))) return { type: 'contact', signals: ['schema:ContactPage'] }
  if (CONTACT_PATH.test(path)) return { type: 'contact', signals: [`path:${path}`] }

  // Product — platform markers, then schema / OG, then URL.
  const productSignals: string[] = []
  if (hasClass(cls, 'single-product')) productSignals.push('woocommerce:single-product')
  if (shopify === 'product') productSignals.push('shopify:pageType=product')
  if (types.some((t) => PRODUCT_TYPES.test(t))) productSignals.push('schema:Product')
  if (ogType === 'product' || ogType === 'product.item' || ogType === 'og:product') {
    productSignals.push(`og:type=${ogType}`)
  }
  if (/itemtype=["']https?:\/\/schema\.org\/Product["']/i.test(html)) productSignals.push('microdata:Product')
  if (/<form\b[^>]*\bclass=["'][^"']*\bcart\b/i.test(html) && /name=["']add-to-cart["']/i.test(html)) {
    productSignals.push('woocommerce:add-to-cart')
  }
  if (productSignals.length > 0) return { type: 'product', signals: productSignals }

  // Category / listing.
  const categorySignals: string[] = []
  if (hasClass(cls, 'tax-product_cat', 'tax-product_tag', 'post-type-archive-product', 'woocommerce-shop')) {
    categorySignals.push('woocommerce:archive')
  }
  if (shopify === 'collection' || shopify === 'collections') categorySignals.push(`shopify:pageType=${shopify}`)
  if (types.some((t) => CATEGORY_TYPES.test(t))) categorySignals.push('schema:CollectionPage')
  if (categorySignals.length > 0) return { type: 'category', signals: categorySignals }

  // Article — needs an article-specific signal, not og:type alone.
  const articleSignals: string[] = []
  if (types.some((t) => ARTICLE_TYPES.test(t))) articleSignals.push('schema:Article')
  if (metaProperty(html, 'article:published_time')) articleSignals.push('article:published_time')
  if (hasClass(cls, 'single-post', 'post-template-default')) articleSignals.push('wordpress:single-post')
  if (shopify === 'article') articleSignals.push('shopify:pageType=article')
  if (
    /\brel=["']author["']|\bclass=["'][^"']*\b(byline|author-name|entry-author|post-author)\b/i.test(html) &&
    /<time\b[^>]*datetime=/i.test(html)
  ) {
    articleSignals.push('byline+date')
  }
  // WordPress marks a static page with `page` + `page-id-…`: never a post,
  // unless the page itself says it is an article.
  if (hasClass(cls, 'page') && Array.from(cls).some((c) => /^page-id-\d+$/.test(c)) && !articleSignals.includes('schema:Article')) {
    return { type: 'other', signals: ['wordpress:page'] }
  }
  if (articleSignals.length > 0) return { type: 'article', signals: articleSignals }

  // URL fallbacks (weakest).
  if (PRODUCT_PATH.test(path)) return { type: 'product', signals: [`path:${path}`] }
  if (CATEGORY_PATH.test(path)) return { type: 'category', signals: [`path:${path}`] }
  if (ARTICLE_PATH.test(path) || DATED_PATH.test(path)) {
    return { type: 'article', signals: [`path:${path}`] }
  }
  return { type: 'other', signals: [] }
}
