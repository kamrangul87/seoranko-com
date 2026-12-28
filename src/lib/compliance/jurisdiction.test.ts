import { describe, expect, it } from 'vitest'
import {
  SITE_JURISDICTION_OPTIONS,
  jurisdictionSettingsHref,
  normalizeSiteJurisdiction,
} from './jurisdiction'

describe('normalizeSiteJurisdiction', () => {
  it('accepts UK / EU / US and refuses a silent default', () => {
    expect(normalizeSiteJurisdiction('UK')).toBe('UK')
    expect(normalizeSiteJurisdiction('EU')).toBe('EU')
    expect(normalizeSiteJurisdiction('US')).toBe('US')
    expect(normalizeSiteJurisdiction('')).toBeNull()
    expect(normalizeSiteJurisdiction('Atlantis')).toBeNull()
  })
})

describe('SITE_JURISDICTION_OPTIONS', () => {
  it('is the full ISO 3166-1 list, once each, and every option can be saved', () => {
    expect(SITE_JURISDICTION_OPTIONS).toHaveLength(249)
    expect(new Set(SITE_JURISDICTION_OPTIONS.map((o) => o.value)).size).toBe(249)
    expect(new Set(SITE_JURISDICTION_OPTIONS.map((o) => o.label)).size).toBe(249)
    for (const o of SITE_JURISDICTION_OPTIONS) {
      expect(normalizeSiteJurisdiction(o.value), o.label).toBe(o.value)
    }
  })

  it('keeps the values saved before the list grew', () => {
    expect(normalizeSiteJurisdiction('GB')).toBe('UK')
    expect(SITE_JURISDICTION_OPTIONS.find((o) => o.value === 'UK')?.label).toBe('United Kingdom')
    expect(SITE_JURISDICTION_OPTIONS.some((o) => o.value === 'EU')).toBe(false)
  })
})

describe('jurisdictionSettingsHref', () => {
  it('links the Topic 72 finding to Sites settings', () => {
    expect(jurisdictionSettingsHref('site-1')).toBe(
      '/dashboard/settings#site-jurisdiction-site-1',
    )
  })
})
