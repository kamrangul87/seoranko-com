/**
 * Which pages a click-depth finding may list: pages a reader opens to read or
 * buy. Never files, never cart / checkout / account pages, and only beyond the
 * product's own threshold (Google publishes none).
 */
import { FIX_STRATEGY_PRODUCT_DECISIONS } from '@/lib/fix-strategies/product-decisions'
import { isDeliberateNoindexUtilityPath } from '@/lib/fix-strategies/topic-1/detect'

/** Pages more than this many clicks from the home page are reported. */
export const MAX_NORMAL_CLICK_DEPTH: number = FIX_STRATEGY_PRODUCT_DECISIONS.clickDepthReportingThreshold

const FILE_RE = /\.(?!(?:html?|php|aspx?|jsp)$)[a-z0-9]{2,5}$/i

export function isDepthPage(url: string): boolean {
  try {
    const path = new URL(url).pathname
    return !FILE_RE.test(path) && !isDeliberateNoindexUtilityPath(path)
  } catch {
    return false
  }
}

export function isReportableDepth(depth: number | null | undefined): boolean {
  return typeof depth === 'number' && depth > MAX_NORMAL_CLICK_DEPTH
}
