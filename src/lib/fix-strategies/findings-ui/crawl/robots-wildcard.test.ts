import { describe, expect, it } from 'vitest'
import {
  isDisallowedByRobots,
  parseRobotsForCrawler,
  robotsPatternMatches,
} from './crawler-identity'

/** A standard WooCommerce robots.txt (the shape crawled on 15 Dec 2026). */
const WOO_ROBOTS = `User-agent: *
Disallow: /*?*filter_
Disallow: /*?*query_type_
Disallow: /*?*orderby=
Disallow: /wp-content/uploads/wc-logs/
Disallow: /*?add-to-cart=
Disallow: /*?*add-to-cart=
Disallow: /wp-admin/
Allow: /wp-admin/admin-ajax.php

Sitemap: https://shop.example.test/sitemap_index.xml`

describe('robots.txt wildcard matching', () => {
  const rules = parseRobotsForCrawler(WOO_ROBOTS)

  it('blocks add-to-cart and filter URLs the 15 Dec crawl fetched anyway', () => {
    expect(isDisallowedByRobots('https://shop.example.test/sofas/corner-sofas/?add-to-cart=222&', rules)).toBe(true)
    expect(isDisallowedByRobots('https://shop.example.test/wardrobes/page/2/?add-to-cart=768&', rules)).toBe(true)
    expect(isDisallowedByRobots('https://shop.example.test/ottoman-beds/?filter_colour=beige&', rules)).toBe(true)
  })

  it('still allows normal pages and the explicit Allow', () => {
    expect(isDisallowedByRobots('https://shop.example.test/sofas/corner-sofas/', rules)).toBe(false)
    expect(isDisallowedByRobots('https://shop.example.test/wp-admin/admin-ajax.php', rules)).toBe(false)
    expect(isDisallowedByRobots('https://shop.example.test/wp-admin/options.php', rules)).toBe(true)
  })

  it('supports the $ end anchor', () => {
    expect(robotsPatternMatches('/*.pdf$', '/files/a.pdf')).toBe(true)
    expect(robotsPatternMatches('/*.pdf$', '/files/a.pdf?x=1')).toBe(false)
    expect(robotsPatternMatches('/private', '/private/x')).toBe(true)
  })

  it('parses Crawl-delay for the chosen group', () => {
    expect(rules.crawlDelaySeconds).toBeNull()
    const r = parseRobotsForCrawler('User-agent: *\nCrawl-delay: 10\nDisallow:\n')
    expect(r.crawlDelaySeconds).toBe(10)
  })
})
