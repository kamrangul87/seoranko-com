import { describe, expect, it } from 'vitest'
import { AUDIT_LABEL, NOT_CONNECTED_LABEL, detectPlatformFromHtml, fixesStateFor } from './site-fix-status'

describe('Sites row: audit vs fixes', () => {
  it('audit label is the same for every site', () => {
    expect(AUDIT_LABEL).toBe('Audit: works on any public site, no connection needed')
  })

  it('GitHub-connected site → "Connected via GitHub"', () => {
    expect(fixesStateFor({ connectionCmsType: 'github', detectedPlatform: null }).label).toBe(
      'Connected via GitHub',
    )
  })

  it('unconnected WordPress site → "Not available for WordPress yet"', () => {
    const html = '<html><head><link rel="stylesheet" href="https://shop.example.test/wp-content/themes/x/style.css"></head></html>'
    const platform = detectPlatformFromHtml(html)
    expect(platform).toBe('wordpress')
    expect(fixesStateFor({ connectionCmsType: null, detectedPlatform: platform }).label).toBe(
      'Not available for WordPress yet',
    )
    // The REST API Link header alone is enough.
    expect(
      detectPlatformFromHtml('<html></html>', new Headers({ link: '<https://x/wp-json/>; rel="https://api.w.org/"' })),
    ).toBe('wordpress')
  })

  it('unsupported platform from the connection → "Not available for Shopify yet"', () => {
    expect(fixesStateFor({ connectionCmsType: 'shopify', detectedPlatform: null }).label).toBe(
      'Not available for Shopify yet',
    )
  })

  it('unknown platform, no connection → invite to connect for fixes', () => {
    expect(detectPlatformFromHtml('<html><body><div id="root"></div></body></html>')).toBeNull()
    expect(fixesStateFor({ connectionCmsType: null, detectedPlatform: null }).label).toBe(NOT_CONNECTED_LABEL)
  })
})
