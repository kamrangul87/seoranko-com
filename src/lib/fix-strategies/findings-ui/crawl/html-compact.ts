/**
 * Stored page HTML is working data for post-crawl checks, deleted when the
 * run finishes. It keeps every tag and attribute those checks read (links,
 * canonical, meta robots, hreflang, script/link src, JSON-LD), but drops the
 * contents of <style> and <svg> blocks: 47 % (CSS) + 6.5 % (SVG paths) of a
 * WooCommerce page on minsofurniture.co.uk (24 Dec, 20 pages measured).
 *
 * Every post-crawl reader of stored HTML already strips <style> contents
 * (content-sameness, topic 1 successor similarity, topic 39); head-inspect
 * only needs the element to exist, so the empty tag stays. Per-page detectors
 * run on the full in-memory HTML and are unaffected.
 */

const STYLE_BLOCK = /(<style\b[^>]*>)[\s\S]*?(<\/style\s*>)/gi
const SVG_BLOCK = /(<svg\b[^>]*>)[\s\S]*?(<\/svg\s*>)/gi

export function compactStoredHtml(html: string): string {
  if (!html) return html
  return html.replace(STYLE_BLOCK, '$1$2').replace(SVG_BLOCK, '$1$2')
}
