/**
 * Finding classification — the one place that decides whether a finding is
 * about indexing.
 *
 * Product promise: "Finds the technical problems that stop Google indexing
 * your site properly, fixes them, and proves the fix is live."
 *
 *  - BLOCKS_INDEXING: stops crawling, indexing, canonicalisation or
 *    rendering. The only class that can be actionable ("Ready to fix" /
 *    "Needs you").
 *  - QUALITY: real, but Google still crawls and indexes the page.
 *    Informational, collapsed by default.
 *  - ENHANCEMENT: optional structured data / rich-result markup.
 *    Informational, collapsed by default.
 *  - NOT_A_FINDING: checked, but not something Google Search asks for (legal
 *    compliance, tags Google ignores). Never shown to customers: engineering
 *    view only.
 *  - TOOL_LIMITATION: SEORANKO could not measure something. Never a site
 *    finding: it is counted in the run's coverage note.
 *
 * Every code carries a primary source (Google Search Central unless stated).
 * docs/FINDINGS-CLASSIFICATION.md is generated from this table
 * (scripts/generate-findings-classification.ts) and a test keeps them equal.
 */

export type FindingClass = 'BLOCKS_INDEXING' | 'QUALITY' | 'ENHANCEMENT' | 'NOT_A_FINDING' | 'TOOL_LIMITATION'

export type FindingSource = { title: string; url: string }

export type FindingClassEntry = {
  /** Finding code (detector kind). */
  kind: string
  topicIds: string[]
  cls: FindingClass
  /** Plain-English title for customers. Never a code name. */
  title: string
  /** One sentence on why it matters for indexing (or why it doesn't block it). */
  why: string
  source: FindingSource
  /** Further sources for this code, shown after `source` (never other codes'). */
  extraSources?: FindingSource[]
  /** Verdict-specific class where one code covers cases of different weight. */
  verdictClass?: Record<string, FindingClass>
  /** Title and reason for verdicts that detect something else than the code's own title says. */
  verdictCopy?: Record<string, { title: string; why: string }>
  /** Note for the classification doc (why this class). */
  note?: string
}

const G = 'https://developers.google.com/search/docs'
const S = {
  noindex: { title: 'Block Search indexing with noindex', url: `${G}/crawling-indexing/block-indexing` },
  robotsTxt: { title: 'How Google interprets the robots.txt specification', url: `${G}/crawling-indexing/robots/robots_txt` },
  robotsMeta: { title: 'Robots meta tag, data-nosnippet, and X-Robots-Tag specifications', url: `${G}/crawling-indexing/robots-meta-tag` },
  httpStatus: { title: 'How HTTP status codes, and network and DNS errors affect Google Search', url: `${G}/crawling-indexing/http-network-errors` },
  soft404: { title: 'Soft 404 errors (HTTP status codes and Google Search)', url: `${G}/crawling-indexing/http-network-errors#soft-404-errors` },
  redirects: { title: 'Redirects and Google Search', url: `${G}/crawling-indexing/301-redirects` },
  canonical: { title: 'How to specify a canonical URL with rel="canonical" and other methods', url: `${G}/crawling-indexing/consolidate-duplicate-urls` },
  canonicalization: { title: 'What is URL canonicalization', url: `${G}/crawling-indexing/canonicalization` },
  sitemaps: { title: 'Build and submit a sitemap', url: `${G}/crawling-indexing/sitemaps/build-sitemap` },
  sitemapsOverview: { title: 'Learn about sitemaps', url: `${G}/crawling-indexing/sitemaps/overview` },
  links: { title: 'Link best practices for Google (crawlable links)', url: `${G}/crawling-indexing/links-crawlable` },
  jsBasics: { title: 'Understand JavaScript SEO basics', url: `${G}/crawling-indexing/javascript/javascript-seo-basics` },
  jsFix: { title: 'Fix Search-related JavaScript problems', url: `${G}/crawling-indexing/javascript/fix-search-javascript` },
  hreflang: { title: 'Tell Google about localized versions of your page', url: `${G}/specialty/international/localized-versions` },
  multiRegional: { title: 'Managing multi-regional and multilingual sites', url: `${G}/specialty/international/managing-multi-regional-sites` },
  titleLink: { title: 'Influencing your title links in search results', url: `${G}/appearance/title-link` },
  snippet: { title: 'Control your snippets in search results', url: `${G}/appearance/snippet` },
  validHead: { title: 'Use valid HTML elements in the <head> (page metadata)', url: `${G}/crawling-indexing/valid-page-metadata` },
  sdIntro: { title: 'Introduction to structured data markup in Google Search', url: `${G}/appearance/structured-data/intro-structured-data` },
  sdPolicies: { title: 'General structured data guidelines', url: `${G}/appearance/structured-data/sd-policies` },
  article: { title: 'Article (Article, NewsArticle, BlogPosting) structured data', url: `${G}/appearance/structured-data/article` },
  faq: { title: 'FAQ (FAQPage) structured data — limited to well-known government and health sites since August 2023', url: 'https://developers.google.com/search/blog/2023/08/howto-faq-changes' },
  product: { title: 'Product structured data', url: `${G}/appearance/structured-data/product` },
  searchGallery: { title: 'Structured data markup that Google Search supports', url: `${G}/appearance/structured-data/search-gallery` },
  pageExperience: { title: 'Understanding page experience in Google Search results', url: `${G}/appearance/page-experience` },
  pagination: { title: 'Pagination, incremental page loading, and their impact on Google Search', url: `${G}/specialty/ecommerce/pagination-and-incremental-page-loading` },
  siteStructure: { title: 'Help Google understand your ecommerce site structure', url: `${G}/specialty/ecommerce/help-google-understand-your-ecommerce-site-structure` },
  urlStructure: { title: 'URL structure best practices for Google', url: `${G}/crawling-indexing/url-structure` },
  pageIndexing: { title: 'Page indexing report (Search Console Help)', url: 'https://support.google.com/webmasters/answer/7440203' },
  urlInspection: { title: 'URL Inspection tool (Search Console Help)', url: 'https://support.google.com/webmasters/answer/9012289' },
  essentials: { title: 'Google Search Essentials', url: `${G}/essentials` },
  commonCrawl: { title: 'Common Crawl FAQ: how its crawler, CCBot, reads pages', url: 'https://commoncrawl.org/faq' },
  howSearchWorks: { title: 'In-depth guide to how Google Search works (crawling)', url: `${G}/fundamentals/how-search-works` },
} as const satisfies Record<string, FindingSource>

export const FINDING_CLASSIFICATION: readonly FindingClassEntry[] = [
  // ── Status codes, soft 404s ────────────────────────────────────────────
  { kind: 'status/5xx', topicIds: ['3'], cls: 'BLOCKS_INDEXING', title: 'Pages return a server error', why: 'Google slows crawling and drops URLs that keep returning 5xx errors from the index.', source: S.httpStatus },
  { kind: 'soft-404/potential', topicIds: ['2b'], cls: 'BLOCKS_INDEXING', title: 'Page looks like an error page but returns 200', why: 'Google treats pages that say "not found" with a 200 status as soft 404s and leaves them out of the index.', source: S.soft404 },
  { kind: 'indexability/soft-404', topicIds: ['2'], cls: 'BLOCKS_INDEXING', title: 'Page looks like an error page but returns 200', why: 'Google treats pages that say "not found" with a 200 status as soft 404s and leaves them out of the index.', source: S.soft404 },
  { kind: 'indexability/potential-soft-404', topicIds: ['2'], cls: 'BLOCKS_INDEXING', title: 'Page may be a soft 404', why: 'Google treats pages that say "not found" with a 200 status as soft 404s and leaves them out of the index.', source: S.soft404 },

  // ── Internal links to dead pages ──────────────────────────────────────
  { kind: 'broken-internal-link/404', topicIds: ['1'], cls: 'BLOCKS_INDEXING', title: 'Internal links point to pages that don\'t exist', why: 'A linked page that returns 404 cannot be indexed, so the page you meant to link is missing from Google.', source: S.httpStatus },
  { kind: 'broken-internal-link/410', topicIds: ['1'], cls: 'BLOCKS_INDEXING', title: 'Internal links point to removed pages', why: 'A linked page that returns 410 is dropped from the index.', source: S.httpStatus },
  { kind: 'broken-internal-link/soft-404', topicIds: ['1'], cls: 'BLOCKS_INDEXING', title: 'Internal links point to pages that look like errors', why: 'Google leaves soft-404 pages out of the index, so the page you meant to link is missing from Google.', source: S.soft404 },
  { kind: 'broken-internal-link/200-noindex', topicIds: ['1'], cls: 'BLOCKS_INDEXING', title: 'Internal links point to pages marked noindex', why: 'Google won\'t index a page with noindex, so these links lead to pages that can\'t appear in search.', source: S.robotsMeta, extraSources: [S.noindex] },
  { kind: 'internal-links/broken', topicIds: ['1'], cls: 'BLOCKS_INDEXING', title: 'Internal links point to pages that can\'t be indexed', why: 'A linked page that returns an error or noindex cannot appear in Google.', source: S.httpStatus, extraSources: [S.robotsMeta] },
  { kind: 'internal-links/origin-prefixed-external-href', topicIds: ['74'], cls: 'QUALITY', title: 'External links have your domain glued in front', why: 'These links lead visitors and Google to URLs that don\'t exist; the linking page itself is still indexed.', source: S.links },

  // ── Redirects ─────────────────────────────────────────────────────────
  { kind: 'redirect/chain', topicIds: ['4'], cls: 'QUALITY', verdictClass: { 'hard-failure-over-10': 'BLOCKS_INDEXING' }, title: 'Redirect chain', why: 'Google follows up to 10 redirect hops; a chain longer than that is not followed and the target is not indexed. Shorter chains only slow crawling.', source: S.redirects, note: 'Only chains over Google\'s 10-hop limit block indexing.' },
  { kind: 'redirect/loop', topicIds: ['5'], cls: 'BLOCKS_INDEXING', title: 'Redirect loop', why: 'A URL that redirects to itself never reaches a page Google can index.', source: S.redirects },
  { kind: 'redirect/target-not-200', topicIds: ['7'], cls: 'BLOCKS_INDEXING', title: 'Redirect ends on an error page', why: 'A redirect that lands on a 4xx/5xx gives Google nothing to index.', source: S.redirects },
  { kind: 'redirect/temporary-where-permanent', topicIds: ['6'], cls: 'QUALITY', title: 'Temporary redirect used for a permanent move', why: 'Google follows both kinds; a temporary redirect only makes it slower to treat the new URL as canonical.', source: S.redirects },
  { kind: 'internal-link/points-at-redirect', topicIds: ['42'], cls: 'QUALITY', title: 'Internal links go through a redirect', why: 'Google follows the redirect and indexes the target; linking straight to it only saves a crawl hop.', source: S.redirects },
  { kind: 'internal-links/through-redirects', topicIds: ['42'], cls: 'QUALITY', title: 'Internal links go through a redirect', why: 'Google follows the redirect and indexes the target; linking straight to it only saves a crawl hop.', source: S.redirects },

  // ── Duplicate URLs and canonicals ─────────────────────────────────────
  { kind: 'duplicate-url/trailing-slash', topicIds: ['8'], cls: 'BLOCKS_INDEXING', title: 'Same page at two URLs (with and without a trailing slash)', why: 'Google has to pick one version to index and may pick the one you don\'t want.', source: S.canonical },
  { kind: 'duplicate-url/index-html', topicIds: ['8'], cls: 'BLOCKS_INDEXING', title: 'Same page at /folder/ and /folder/index.html', why: 'Google has to pick one version to index and may pick the one you don\'t want.', source: S.canonical },
  { kind: 'duplicate-url/http-https', topicIds: ['9'], cls: 'BLOCKS_INDEXING', title: 'Same page on http and https', why: 'Google has to pick one version to index; without a redirect it may index the insecure one.', source: S.canonical },
  { kind: 'duplicate-url/www-non-www', topicIds: ['10'], cls: 'BLOCKS_INDEXING', title: 'Same page with and without www', why: 'Google has to pick one host to index and splits signals between the two.', source: S.canonical },
  { kind: 'duplicate-url/path-case', topicIds: ['11'], cls: 'BLOCKS_INDEXING', title: 'Same page at upper- and lower-case URLs', why: 'URLs are case-sensitive to Google, so each case variant is a separate duplicate.', source: S.urlStructure },
  { kind: 'duplicate-url/query-params', topicIds: ['12'], cls: 'BLOCKS_INDEXING', title: 'Same page at URLs with extra parameters', why: 'Parameter variants are duplicates Google must canonicalise.', source: S.canonical },
  { kind: 'canonical/tag-absent', topicIds: ['13'], cls: 'QUALITY', verdictClass: { 'finding-absent-duplicates-proven': 'BLOCKS_INDEXING', 'finding-body-misplaced': 'BLOCKS_INDEXING' }, title: 'No canonical tag', why: 'Without a canonical Google chooses one itself; it only blocks indexing when duplicates of the page are proven.', source: S.canonical, note: 'Blocking only with proven duplicates or a canonical Google ignores (in <body>).' },
  { kind: 'canonical/body-misplaced', topicIds: ['13'], cls: 'BLOCKS_INDEXING', title: 'Canonical tag is in the page body', why: 'Google ignores a rel=canonical outside the <head>.', source: S.canonical },
  { kind: 'canonical/target-not-200', topicIds: ['14'], cls: 'BLOCKS_INDEXING', title: 'Canonical points to a page that doesn\'t load', why: 'Google can\'t use a canonical that points to an error or redirect, so it ignores your choice.', source: S.canonical },
  { kind: 'canonical/points-elsewhere', topicIds: ['14'], cls: 'BLOCKS_INDEXING', title: 'Canonical points to a different page', why: 'A canonical on another URL asks Google to index that URL instead of this page.', source: S.canonical },
  { kind: 'canonical/soft-404-target', topicIds: ['14'], cls: 'BLOCKS_INDEXING', title: 'Canonical points to a page that looks like an error', why: 'Google can\'t use a soft-404 page as the canonical.', source: S.canonical },
  { kind: 'canonical/chain', topicIds: ['14'], cls: 'BLOCKS_INDEXING', title: 'Canonical points to a page with its own different canonical', why: 'Chained canonicals are unreliable signals and Google may ignore them.', source: S.canonical },
  { kind: 'canonical/points-to-noindexed', topicIds: ['15'], cls: 'BLOCKS_INDEXING', verdictClass: { 'human-review-indeterminate': 'TOOL_LIMITATION' }, title: 'Canonical points to a page marked noindex', why: 'Canonical and noindex conflict: Google may drop both pages.', source: S.canonical, extraSources: [S.robotsMeta] },
  { kind: 'canonical/html-header-disagree', topicIds: ['16'], cls: 'BLOCKS_INDEXING', title: 'HTML and HTTP header give different canonicals', why: 'Conflicting canonical signals make Google ignore them.', source: S.canonical },
  { kind: 'canonical/multiple-tags', topicIds: ['17'], cls: 'BLOCKS_INDEXING', title: 'Page has more than one canonical tag', why: 'With several canonicals Google ignores all of them.', source: S.canonical },
  { kind: 'gsc/google-chosen-canonical-mismatch', topicIds: ['55'], cls: 'BLOCKS_INDEXING', title: 'Google chose a different canonical', why: 'Search Console shows Google indexing another URL instead of the one you declared.', source: S.urlInspection },
  { kind: 'pagination/series-misconfigured', topicIds: ['71'], cls: 'BLOCKS_INDEXING', title: 'Paginated pages canonicalise to page 1', why: 'Pointing page 2+ at page 1 hides the items on later pages from Google.', source: S.pagination,
    verdictClass: { 'informational-rel-next-prev-unused-by-google': 'NOT_A_FINDING' },
    verdictCopy: {
      'fragment-only-pagination': { title: 'Page numbers use # links Google ignores', why: 'Google ignores everything after #, so later pages may never be found.' },
      'noncrawlable-next-without-href': { title: 'The next page has no link Google can follow', why: 'Google follows links, not buttons, so later pages may never be found.' },
    },
    note: 'rel="next"/"prev" links alone are not a problem: Google no longer uses them.' },

  // ── Noindex / robots ──────────────────────────────────────────────────
  { kind: 'indexability/noindex-should-index', topicIds: ['19'], cls: 'BLOCKS_INDEXING', verdictClass: { 'indeterminate-generateMetadata': 'TOOL_LIMITATION' }, title: 'Page you want in Google is marked noindex', why: 'Google will not index a page with a noindex directive.', source: S.robotsMeta, extraSources: [S.noindex] },
  { kind: 'indexability/meta-header-disagree', topicIds: ['20'], cls: 'BLOCKS_INDEXING', title: 'Robots meta tag and X-Robots-Tag disagree', why: 'Google applies the most restrictive directive, so a stray noindex in either place wins.', source: S.robotsMeta, extraSources: [S.noindex] },
  { kind: 'robots/invalid-or-unreachable', topicIds: ['22'], cls: 'BLOCKS_INDEXING', verdictClass: { 'auto-remove-crawl-delay': 'QUALITY', 'auto-set-text-plain': 'QUALITY' }, title: 'robots.txt can\'t be read', why: 'If robots.txt returns a server error Google stops crawling the site.', source: S.robotsTxt, note: 'crawl-delay is ignored by Google and a wrong content type does not stop parsing: those verdicts are QUALITY.' },
  { kind: 'robots/syntax-invalid', topicIds: ['22'], cls: 'BLOCKS_INDEXING', title: 'robots.txt has rules Google can\'t parse', why: 'Unparseable rules are ignored or can block more than intended.', source: S.robotsTxt },
  { kind: 'robots/blocking-css-js', topicIds: ['21'], cls: 'BLOCKS_INDEXING', title: 'robots.txt blocks CSS or JavaScript the page needs', why: 'Google can\'t render the page properly when its CSS or JS is blocked.', source: S.jsFix },
  { kind: 'robots/blocked-render-resources', topicIds: ['21'], cls: 'BLOCKS_INDEXING', title: 'robots.txt blocks CSS or JavaScript the page needs', why: 'Google can\'t render the page properly when its CSS or JS is blocked.', source: S.jsFix },

  // ── Rendering ─────────────────────────────────────────────────────────
  { kind: 'content/client-rendered-shell', topicIds: ['32'], cls: 'BLOCKS_INDEXING', title: 'Page content only appears after JavaScript runs', why: 'The HTML Google first receives is empty; indexing waits on rendering and can miss content.', source: S.jsBasics },
  { kind: 'content/only-after-javascript', topicIds: ['75'], cls: 'BLOCKS_INDEXING', verdictClass: { 'human-review-js-only-content': 'QUALITY' }, title: 'Content only visible after JavaScript', why: 'Google runs JavaScript in a separate step after crawling, and says not all bots can run it. CCBot, one of the AI crawlers, doesn’t, so it gets the page without this content.', source: S.jsBasics, extraSources: [S.commonCrawl], note: 'Blocking only when the robots rule or canonical changes after JavaScript, or when the internal links exist only after it. Missing text and a different title or main heading are QUALITY.' },
  { kind: 'crawl/raw-render-mismatch', topicIds: ['67'], cls: 'QUALITY', title: 'Page changes a lot after JavaScript runs', why: 'Google renders JavaScript, so this alone doesn\'t block indexing; it is worth a look when key content or links move.', source: S.jsBasics, note: 'Kept as crawl evidence, not shown: content/only-after-javascript is the finding.' },
  { kind: 'crawlability/zero-raw-crawlable-anchors', topicIds: ['73'], cls: 'BLOCKS_INDEXING', title: 'No crawlable links in the page HTML', why: 'Google only follows <a href> links; without them it can\'t discover your other pages.', source: S.links },

  // ── Discovery: sitemaps, orphans ──────────────────────────────────────
  { kind: 'sitemap/missing-or-unreachable', topicIds: ['24'], cls: 'QUALITY', title: 'No sitemap found', why: 'A sitemap helps discovery but is optional for a well-linked site.', source: S.sitemapsOverview },
  { kind: 'sitemap/xml-invalid', topicIds: ['25'], cls: 'BLOCKS_INDEXING', verdictClass: { 'moderate-out-of-scope': 'QUALITY', 'moderate-bulk-identical-lastmod': 'QUALITY' }, title: 'Sitemap can\'t be read', why: 'Google can\'t use a sitemap that isn\'t valid XML or breaks the size limits.', source: S.sitemaps, note: 'Off-host URLs and identical lastmod values are ignored by Google, not errors: QUALITY.' },
  { kind: 'sitemap/not-indexable', topicIds: ['26'], cls: 'BLOCKS_INDEXING', title: 'Sitemap lists pages that can\'t be indexed', why: 'A sitemap should list only canonical, indexable URLs; errors, redirects and noindex pages there are reported as indexing problems.', source: S.sitemaps },
  { kind: 'sitemap/indexable-urls-absent', topicIds: ['27'], cls: 'QUALITY', verdictClass: { 'report-omission-orphaned': 'BLOCKS_INDEXING' }, title: 'Pages missing from the sitemap', why: 'Google still finds pages through links; a page that is neither linked nor in the sitemap can\'t be discovered.', source: S.sitemaps, note: 'Blocking only when the page is also not linked (orphaned).' },
  { kind: 'sitemap/not-referenced-in-robots', topicIds: ['28'], cls: 'QUALITY', title: 'robots.txt doesn\'t mention the sitemap', why: 'Optional: the sitemap can also be submitted in Search Console.', source: S.sitemaps },
  { kind: 'internal-links/orphan-pages', topicIds: ['43'], cls: 'BLOCKS_INDEXING', verdictClass: { 'finding-orphan-in-sitemap-lower': 'QUALITY', 'client_only-limited': 'TOOL_LIMITATION' }, title: 'Pages no other page links to', why: 'Google discovers pages through links and sitemaps; a page with neither can\'t be found.', source: S.links, note: 'An orphan that is in the sitemap is still discoverable: QUALITY.' },
  { kind: 'internal-links/crawl-depth', topicIds: ['45'], cls: 'QUALITY', verdictClass: { 'metric-pagination-pattern': 'NOT_A_FINDING' }, title: 'Pages are more than 4 clicks from the home page', why: 'Deep pages are still crawled; shallower ones are found and refreshed sooner.', source: S.siteStructure, note: '4 clicks is SEORANKO\'s own limit, not a Google rule. Counts crawled HTML pages only.' },
  { kind: 'internal-links/excessive-depth', topicIds: ['45'], cls: 'QUALITY', title: 'Pages are many clicks from the home page', why: 'Deep pages are still crawled; shallower ones are found and refreshed sooner.', source: S.siteStructure },
  { kind: 'internal-links/no-outbound-content-links', topicIds: ['related'], cls: 'QUALITY', title: 'Article doesn\'t link to related pages', why: 'Linking helps Google understand related content; it doesn\'t affect whether this page is indexed.', source: S.links },
  { kind: 'internal-links/related-articles', topicIds: ['related'], cls: 'QUALITY', title: 'Article doesn\'t link to related pages', why: 'Linking helps Google understand related content; it doesn\'t affect whether this page is indexed.', source: S.links },

  // ── hreflang ──────────────────────────────────────────────────────────
  { kind: 'hreflang/missing-return-links', topicIds: ['46'], cls: 'BLOCKS_INDEXING', title: 'Language versions don\'t link back to each other', why: 'Google ignores hreflang annotations that aren\'t confirmed by a return link.', source: S.hreflang },
  { kind: 'hreflang/invalid-language-region-codes', topicIds: ['47'], cls: 'BLOCKS_INDEXING', title: 'hreflang uses invalid language or region codes', why: 'Google ignores hreflang values that aren\'t valid ISO codes.', source: S.hreflang },
  { kind: 'hreflang/alternate-target-not-indexable', topicIds: ['48'], cls: 'BLOCKS_INDEXING', title: 'hreflang points to pages that can\'t be indexed', why: 'An alternate that errors or is noindex can\'t be shown for that language.', source: S.hreflang },
  { kind: 'hreflang/non-200-or-noindexed', topicIds: ['48'], cls: 'BLOCKS_INDEXING', title: 'hreflang points to pages that can\'t be indexed', why: 'An alternate that errors or is noindex can\'t be shown for that language.', source: S.hreflang },

  // ── <head> and on-page quality ────────────────────────────────────────
  { kind: 'head/tags-outside-head', topicIds: ['29'], cls: 'QUALITY', verdictClass: { 'critical-canonical-casualty': 'BLOCKS_INDEXING', 'critical-hreflang-casualty': 'BLOCKS_INDEXING', 'low-robots-casualty': 'BLOCKS_INDEXING' }, title: 'Head tags end up in the page body', why: 'Google stops reading <head> metadata at the first invalid element, so canonical, hreflang or robots tags after it are ignored.', source: S.validHead, note: 'Blocking only when the lost tag is canonical, hreflang or robots.' },
  { kind: 'head/title-missing-or-malformed', topicIds: ['30'], cls: 'QUALITY', title: 'Page title missing or empty', why: 'Google still indexes the page and writes its own title link.', source: S.titleLink },
  { kind: 'head/missing-or-malformed-title', topicIds: ['30'], cls: 'QUALITY', title: 'Page title missing or empty', why: 'Google still indexes the page and writes its own title link.', source: S.titleLink },
  { kind: 'head/meta-description', topicIds: ['31'], cls: 'QUALITY', title: 'Meta description missing', why: 'Google still indexes the page and builds a snippet from its content.', source: S.snippet },
  { kind: 'head/missing-meta-description', topicIds: ['31'], cls: 'QUALITY', title: 'Meta description missing', why: 'Google still indexes the page and builds a snippet from its content.', source: S.snippet },
  { kind: 'head/duplicate-titles-descriptions', topicIds: ['33'], cls: 'QUALITY', title: 'Several pages share a title or description', why: 'Distinct titles help searchers; duplicates don\'t stop indexing.', source: S.titleLink },
  { kind: 'head/lang-declaration', topicIds: ['34'], cls: 'QUALITY', title: 'Page language not declared', why: 'Google detects language from the visible content and doesn\'t use the lang attribute.', source: S.multiRegional },
  { kind: 'head/missing-or-wrong-lang', topicIds: ['34'], cls: 'QUALITY', title: 'Page language not declared', why: 'Google detects language from the visible content and doesn\'t use the lang attribute.', source: S.multiRegional },
  { kind: 'performance/img-missing-dimensions', topicIds: ['49'], cls: 'QUALITY', verdictClass: { 'human-review-unreadable-dimensions': 'TOOL_LIMITATION' }, title: 'Images without width and height', why: 'Missing sizes cause layout shift (a page-experience signal); they don\'t stop indexing.',
    verdictCopy: {
      'finding-wrong-ratio': { title: 'Image width and height don\'t match the image file\'s shape', why: 'The browser reserves the wrong space, so the image is stretched or the page shifts; it doesn\'t stop indexing.' },
      'finding-srcset-ratio-mismatch': { title: 'Versions of one image have different shapes', why: 'The space reserved fits only some screen sizes, so the page can shift; it doesn\'t stop indexing.' },
    }, source: S.pageExperience, note: '"Unreadable dimensions" means SEORANKO could not read the image file: a tool limitation.' },

  // ── Structured data (rich results) ────────────────────────────────────
  { kind: 'structured-data/required-properties-absent', topicIds: ['35'], cls: 'ENHANCEMENT', title: 'Structured data is missing properties Google needs for a rich result', why: 'Without them the page is still indexed but can\'t show that rich result.', source: S.searchGallery },
  { kind: 'structured-data/urls-dont-resolve', topicIds: ['36'], cls: 'ENHANCEMENT', title: 'Structured data links to URLs that don\'t load', why: 'Affects rich-result eligibility, not indexing.', source: S.sdPolicies },
  { kind: 'structured-data/invalid-or-mismatched-type', topicIds: ['37'], cls: 'ENHANCEMENT', title: 'Structured data uses a type or property Google can\'t read', why: 'Invalid markup only costs rich-result eligibility; the page is still indexed.', source: S.sdIntro },
  { kind: 'structured-data/contradicts-visible-page', topicIds: ['38'], cls: 'ENHANCEMENT', title: 'Structured data doesn\'t match what the page shows', why: 'Google\'s guidelines require markup to describe visible content; mismatches cost rich results, not indexing.', source: S.sdPolicies },
  { kind: 'structured-data/deprecated-types', topicIds: ['39'], cls: 'ENHANCEMENT', title: 'Structured data type Google no longer shows', why: 'Harmless for indexing; the rich result for it is no longer shown.', source: S.searchGallery },
  { kind: 'structured-data/missing-article', topicIds: ['40'], cls: 'ENHANCEMENT', title: 'Article page has no Article markup', why: 'Optional: helps Google show the headline, date and image; only checked on real article pages.', source: S.article },
  { kind: 'structured-data/missing-faq', topicIds: ['41'], cls: 'ENHANCEMENT', title: 'FAQ markup (no longer suggested)', why: 'Google shows FAQ rich results only for well-known government and health sites, so SEORANKO never suggests adding it.', source: S.faq, note: 'Detector disabled; the auto-fix is removed.' },

  // ── Search Console ────────────────────────────────────────────────────
  { kind: 'gsc/crawled-not-indexed', topicIds: ['57'], cls: 'BLOCKS_INDEXING', title: 'Google crawled these pages but didn\'t index them', why: 'Reported by Search Console: the pages are known to Google and not in the index.', source: S.pageIndexing },
  { kind: 'gsc/discovered-not-indexed', topicIds: ['56'], cls: 'BLOCKS_INDEXING', title: 'Google found these pages but hasn\'t crawled them', why: 'Reported by Search Console: the pages are known to Google and not in the index.', source: S.pageIndexing },
  { kind: 'gsc/googles-view-problem', topicIds: ['55'], cls: 'BLOCKS_INDEXING', title: 'Search Console reports an indexing problem', why: 'Google\'s own inspection says the page isn\'t indexed as declared.', source: S.urlInspection },
  { kind: 'gsc/indexed-vs-crawl-mismatch', topicIds: ['58'], cls: 'QUALITY', title: 'Google and the crawl see different pages', why: 'A difference worth knowing; it doesn\'t by itself stop a page being indexed.', source: S.pageIndexing },
  { kind: 'gsc/impressions-no-internal-links', topicIds: ['59'], cls: 'QUALITY', title: 'Pages getting search impressions have no internal links', why: 'Linking to pages that already earn impressions helps Google weigh them; they are indexed already.', source: S.links },

  // ── Not a search issue ────────────────────────────────────────────────
  { kind: 'privacy/consent', topicIds: ['72'], cls: 'NOT_A_FINDING', title: 'Privacy and consent check', why: 'A legal-compliance check, not a Google Search requirement: it never affects indexing.', source: S.essentials, note: 'Google Search Essentials lists no privacy or consent requirement. Legal compliance is out of scope: engineering view only.' },
]

const BY_KIND = new Map<string, FindingClassEntry>(FINDING_CLASSIFICATION.map((e) => [e.kind, e]))
const BY_TOPIC = new Map<string, FindingClassEntry>()
for (const e of FINDING_CLASSIFICATION) for (const t of e.topicIds) if (!BY_TOPIC.has(t)) BY_TOPIC.set(t, e)

/** Verdicts that mean "SEORANKO couldn't measure", whatever the code. */
function isToolLimitationVerdict(verdict: string): boolean {
  return (
    verdict === 'human-review-unreadable-dimensions' ||
    verdict === 'client_only-limited' ||
    verdict === 'report-client-only-graph' ||
    verdict === 'variant-not-reachable' ||
    verdict.startsWith('indeterminate-') ||
    verdict === 'human-review-indeterminate'
  )
}

export function findingClassEntry(kind: string | null | undefined, topicId?: string | null): FindingClassEntry | null {
  if (kind && BY_KIND.has(kind)) return BY_KIND.get(kind)!
  if (topicId && BY_TOPIC.has(String(topicId))) return BY_TOPIC.get(String(topicId))!
  return null
}

/**
 * Class of one finding. Unknown codes are QUALITY — never inflate the
 * actionable list with a code nobody classified.
 */
export function classifyFinding(input: {
  kind?: string | null
  verdict: string
  topicId?: string | null
}): FindingClass {
  if (isToolLimitationVerdict(input.verdict)) return 'TOOL_LIMITATION'
  const entry = findingClassEntry(input.kind, input.topicId)
  if (!entry) return 'QUALITY'
  return entry.verdictClass?.[input.verdict] ?? entry.cls
}

/** Checks kept for engineers only: these topics never reach a customer's findings. */
export const ENGINEERING_ONLY_TOPICS: readonly string[] = FINDING_CLASSIFICATION.filter((e) => e.cls === 'NOT_A_FINDING').flatMap((e) => e.topicIds)

export function findingCopy(input: {
  kind?: string | null
  verdict: string
  topicId?: string | null
}): { title: string; why: string; source: FindingSource } | null {
  const e = findingClassEntry(input.kind, input.topicId)
  if (!e) return null
  const own = e.verdictCopy?.[input.verdict]
  return { title: own?.title ?? e.title, why: own?.why ?? e.why, source: e.source }
}

export const FINDING_CLASS_LABEL: Record<FindingClass, string> = {
  BLOCKS_INDEXING: 'Blocks indexing',
  QUALITY: 'Quality (doesn\'t block indexing)',
  ENHANCEMENT: 'Optional rich-result markup',
  NOT_A_FINDING: 'Checked, not a finding',
  TOOL_LIMITATION: 'Couldn\'t be measured',
}
