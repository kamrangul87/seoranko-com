import { describe, expect, it } from 'vitest'
import { fixMySiteCard } from './site-fix-status'

describe('Fix my site card follows the site', () => {
  it('WordPress (detected, not connected): platform message, no button, never "connect GitHub"', () => {
    const c = fixMySiteCard({ connectionCmsType: null, detectedPlatform: 'wordpress', readyCount: 0 })
    expect(c.message).toBe(
      "Automatic fixes aren't available for WordPress sites yet. SEORANKO audits this site and shows you what to change.",
    )
    expect(c.showButton).toBe(false)
    expect(c.message).not.toMatch(/GitHub/)
  })

  it('Shopify: same pattern', () => {
    const c = fixMySiteCard({ connectionCmsType: null, detectedPlatform: 'shopify', readyCount: 3 })
    expect(c.message).toBe(
      "Automatic fixes aren't available for Shopify sites yet. SEORANKO audits this site and shows you what to change.",
    )
    expect(c.showButton).toBe(false)
  })

  it('Webflow and a WordPress connection also get the platform message', () => {
    expect(fixMySiteCard({ connectionCmsType: null, detectedPlatform: 'webflow', readyCount: 1 }).message).toMatch(/for Webflow sites yet/)
    expect(fixMySiteCard({ connectionCmsType: 'wordpress', detectedPlatform: null, readyCount: 1 }).message).toMatch(/for WordPress sites yet/)
  })

  it('unconnected GitHub-hostable site (no CMS detected): told to connect GitHub', () => {
    const c = fixMySiteCard({ connectionCmsType: null, detectedPlatform: null, readyCount: 4 })
    expect(c.kind).toBe('connect_github')
    expect(c.message).toMatch(/Connect GitHub/)
    expect(c.showButton).toBe(false)
  })

  it('connected GitHub site: button with fixes; "Nothing to fix" with none', () => {
    const ready = fixMySiteCard({ connectionCmsType: 'github', detectedPlatform: null, readyCount: 4 })
    expect(ready).toEqual({ kind: 'ready', message: null, showButton: true })
    const none = fixMySiteCard({ connectionCmsType: 'github', detectedPlatform: null, readyCount: 0 })
    expect(none.message).toBe('Nothing to fix automatically right now.')
    expect(none.showButton).toBe(false)
  })
})
