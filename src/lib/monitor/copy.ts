/**
 * What an alert says. Facts about the site and what the search engine reads,
 * never a promise about what fixing it leads to (docs/POSITIONING.md).
 */
import type { SitePlatform } from '@/lib/site-fix-status'
import type { Evidence, Incident, IncidentKind } from './types'

export type AlertCopy = {
  /** Completes "<domain>: …" and stands alone as the in-app title. */
  title: string
  /** Completes "Fixed: <domain> …". */
  fixed: string
  why: string
  next: string
}

type Input = { kind: IncidentKind; domain: string; evidence: Evidence[] }

/** "your homepage", "/pricing" or "4 pages". */
function subjectOf(e: Evidence[], plural = 'pages'): { name: string; isAre: string; home: boolean } {
  const paths = e.map((x) => pathOf(x.url))
  const home = paths.includes('/')
  if (paths.length === 1) return { name: home ? 'your homepage' : paths[0], isAre: 'is', home }
  if (home) return { name: `your homepage and ${paths.length - 1} more page${paths.length > 2 ? 's' : ''}`, isAre: 'are', home }
  return { name: `${paths.length} ${plural}`, isAre: 'are', home }
}

export function pathOf(url: string): string {
  try {
    const u = new URL(url)
    return u.pathname + u.search
  } catch {
    return url
  }
}

const list = (names: string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

export function alertCopy({ kind, domain, evidence }: Input): AlertCopy {
  const s = subjectOf(evidence)
  const own = s.name.replace('your ', '')
  const first = evidence[0]
  switch (kind) {
    case 'site-down':
      return {
        title: `your site is not loading (${first.after})`,
        fixed: 'is loading again',
        why: 'A page that returns an error cannot be read or indexed, and pages that keep failing drop out of the index.',
        next: 'Check your hosting status and the last deployment or plugin update, then load the homepage yourself.',
      }
    case 'page-error':
      return {
        title: `${s.name} ${s.isAre} returning an error (${first.after})`,
        fixed: `${own} ${s.isAre} loading again`,
        why: 'A page that returns an error cannot be indexed, and pages that keep failing drop out of the index.',
        next: 'If you removed the page on purpose, redirect it to the closest replacement. If not, restore it.',
      }
    case 'redirect':
      return {
        title: `${s.name} now redirect${s.isAre === 'is' ? 's' : ''} to a different page`,
        fixed: `${own} no longer redirect${s.isAre === 'is' ? 's' : ''} elsewhere`,
        why: 'A redirect tells search engines to index the page it leads to instead of this one.',
        next: 'If you did not set this redirect, look for it in your redirect plugin, hosting rules or last deployment and remove it.',
      }
    case 'noindex':
      return {
        title: `${s.name} ${s.isAre} now blocked from Google (noindex)`,
        fixed: `${own} ${s.isAre} indexable again`,
        why: 'noindex tells search engines to leave a page out of their results, and they follow it the next time they read the page.',
        next: 'Remove the noindex rule. It is usually a search engine setting in your site platform, an SEO plugin, or a staging setting that went live.',
      }
    case 'canonical':
      return {
        title: `${s.name} now name${s.isAre === 'is' ? 's' : ''} a different page as the original (canonical)`,
        fixed: `${own} ${s.isAre} the canonical again`,
        why: 'The canonical link asks search engines to index the address it names instead of this one.',
        next: 'Set the canonical back to the page’s own address. A staging address or the wrong domain in your site settings is the usual cause.',
      }
    case 'robots-blocks':
      return {
        title: s.home
          ? 'robots.txt now blocks Google from your homepage'
          : `robots.txt now blocks Google from ${s.name}`,
        fixed: `robots.txt no longer blocks ${s.home ? 'the homepage' : own}`,
        why: 'Google does not fetch a page that robots.txt disallows, so it cannot read what is on it.',
        next: 'Open your robots.txt and remove the rule. A staging robots.txt that went live is the usual cause.',
      }
    case 'robots-error':
      return {
        title: `robots.txt is returning a server error (${first.after})`,
        fixed: 'robots.txt is loading again',
        why: 'When robots.txt returns a server error, Google treats the whole site as off limits until the file loads again.',
        next: 'Make robots.txt load, or return 404 if you do not need one. Check your hosting and the last deployment.',
      }
    case 'sitemap-error':
      return {
        title: `your sitemap stopped working (${first.after})`,
        fixed: 'sitemap is working again',
        why: 'Search engines use the sitemap to find your pages. While it is broken they rely on links alone.',
        next: 'Open the sitemap address in your browser. If a plugin or build step creates it, run that again.',
      }
    case 'sitemap-shrunk':
      return {
        title: `your sitemap lost many of its pages (${first.before} before, ${first.after} now)`,
        fixed: 'sitemap lists its pages again',
        why: 'Pages missing from the sitemap are harder for search engines to find.',
        next: 'If you did not remove those pages, check the plugin or build step that creates the sitemap.',
      }
    case 'tls-14':
    case 'tls-3':
      return {
        title: `your security certificate expires ${kind === 'tls-3' ? 'within 3 days' : 'within 14 days'}`,
        fixed: 'security certificate is renewed',
        why: 'Once it expires, browsers and search engines cannot open your site safely. It usually renews by itself, so automatic renewal may have failed.',
        next: 'Renew the certificate in your hosting or CDN panel, and check that automatic renewal is on.',
      }
    case 'tls-expired':
      return {
        title: 'your security certificate has expired',
        fixed: 'security certificate is renewed',
        why: 'Browsers show a warning instead of your site, and search engines cannot open it safely.',
        next: 'Renew the certificate in your hosting or CDN panel now, then turn on automatic renewal.',
      }
    case 'ai-blocked': {
      const bots = list(evidence.map((e) => e.url))
      return {
        title: `your robots.txt now blocks ${bots}`,
        fixed: `robots.txt no longer blocks ${bots}`,
        why: `Your robots.txt now blocks ${bots} from your site. AI assistants that use it may stop citing your pages.`,
        next: 'If this wasn’t intentional, remove the rule.',
      }
    }
    case 'not-readable': {
      const one = s.isAre === 'is'
      return {
        title: `${s.name} ${one ? 'has' : 'have'} lost most of ${one ? 'its' : 'their'} content without JavaScript`,
        fixed: `${own} ${one ? 'has its' : 'have their'} content in the HTML again`,
        // developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics
        why: 'Most of the text or links are no longer in the HTML your server sends. Google says not all bots can run JavaScript, so AI crawlers may not see what JavaScript adds.',
        next: 'If a deployment moved the page to rendering in the browser, render it on the server or prerender it. If you removed the content on purpose, mark this as intended.',
      }
    }
    case 'unreachable':
      return {
        title: 'we couldn’t reach your site',
        fixed: 'can be reached again',
        why: `Our daily check has had no answer from ${domain} on three days in a row, so we can’t tell whether search engines can read it.`,
        next: 'Open the site yourself. If it loads for you, a firewall may be refusing our checker, SEORANKOBot.',
      }
  }
}

const ROBOTS_STEP: Partial<Record<SitePlatform, string>> = {
  wordpress: 'In WordPress, check your SEO plugin’s robots.txt editor or a robots.txt file in your site root.',
  // help.shopify.com/en/manual/promoting-marketing/seo/editing-robots-txt
  shopify: 'In Shopify, check the robots.txt.liquid template in your theme code.',
  // help.webflow.com/hc/en-us/articles/33961368603539
  webflow: 'In Webflow, check the robots.txt rules in Site settings → SEO → Indexing.',
  // support.wix.com/en/article/editing-your-sites-robotstxt-file
  wix: 'In Wix, check the Robots.txt Editor in your SEO dashboard, under Tools and settings.',
}

/**
 * Where the setting lives on the site's platform. Only names the vendor
 * documents (read 2026-12-29); a platform or problem without one gets the
 * general advice alone.
 */
const PLATFORM_STEP: Partial<Record<IncidentKind, Partial<Record<SitePlatform, string>>>> = {
  noindex: {
    wordpress:
      'In WordPress, check Settings → Reading → “Discourage search engines from indexing this site”, and your SEO plugin’s settings for this page (Rank Math or Yoast → Advanced → Robots).',
    // help.shopify.com/en/manual/promoting-marketing/seo/hide-a-page-from-search-engines
    shopify: 'In Shopify, check theme.liquid in your theme code for a noindex tag, and the page’s seo.hidden metafield.',
    // help.webflow.com/hc/en-us/articles/33961368603539
    webflow: 'In Webflow, check the page’s settings → SEO → Sitemap indexing: when it is off, Webflow adds noindex.',
    // support.wix.com/en/article/wix-editor-preventing-search-engines-from-indexing-your-page
    wix: 'In Wix, check the page’s SEO basics → “Let search engines index this page”, and the site-wide setting in your SEO settings.',
  },
  'robots-blocks': ROBOTS_STEP,
  'ai-blocked': ROBOTS_STEP,
}

export function platformStep(kind: IncidentKind, platform: SitePlatform | null | undefined): string | null {
  return (platform && PLATFORM_STEP[kind]?.[platform]) || null
}

export const incidentCopy = (i: Pick<Incident, 'kind' | 'evidence'>, domain: string) =>
  alertCopy({ kind: i.kind, evidence: i.evidence, domain })

/** Changes an owner may have made on purpose. The rest are never "intended". */
export const ACCEPTABLE_KINDS: ReadonlySet<IncidentKind> = new Set([
  'page-error',
  'redirect',
  'noindex',
  'canonical',
  'robots-blocks',
  'sitemap-error',
  'sitemap-shrunk',
  'ai-blocked',
  'not-readable',
])

export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
