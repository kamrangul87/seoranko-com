// src/lib/site-adapters/index.ts

import { CMSAdapter } from './types'
import { wordpressAdapter } from './wordpress-adapter'
import { shopifyAdapter } from './shopify-adapter'
import { webflowAdapter } from './webflow-adapter'
import { githubAdapter } from './github-adapter'

export { detectCMS } from './detect-cms'
export type { DetectCmsResult, DetectedPlatform } from './detect-cms'
export type { CMSAdapter, SiteCredentials, PageContent, FixApplyResult } from './types'

export const SUPPORTED_PLATFORMS = ['wordpress', 'shopify', 'webflow', 'github'] as const

export function getAdapter(platform: string): CMSAdapter {
  switch (platform) {
    case 'wordpress': return wordpressAdapter
    case 'shopify':   return shopifyAdapter
    case 'webflow':   return webflowAdapter
    case 'github':    return githubAdapter
    default:
      // The script-tag connector was removed (Phase 1). No silent fallback.
      console.warn('[site-adapters] unsupported platform', { platform })
      throw new Error(`Unsupported site platform: ${platform}`)
  }
}
