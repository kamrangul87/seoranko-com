import { describe, expect, it } from 'vitest'
import { detectInvalidOrMismatchedType } from './detect'

const page = (ld: unknown) =>
  `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body></body></html>`

describe('topic 37 — validation follows schema.org, not a partial list', () => {
  it('publisher given as an @id reference (Yoast graph) is not a missing type', () => {
    const r = detectInvalidOrMismatchedType({
      html: page({
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'Organization', '@id': 'https://shop.example/#organization', name: 'Shop', legalName: 'Shop Ltd', areaServed: 'GB' },
          { '@type': 'WebPage', '@id': 'https://shop.example/a/#webpage', name: 'A', publisher: { '@id': 'https://shop.example/#organization' } },
        ],
      }),
      pageUrl: 'https://shop.example/a/',
    })
    expect(r.findings.filter((f) => f.verdict === 'human-review-entity-kind')).toEqual([])
    expect(r.findings.filter((f) => f.verdict === 'human-review-invalid-property')).toEqual([])
  })

  it('WooCommerce Product/Offer merchant properties are valid', () => {
    const r = detectInvalidOrMismatchedType({
      html: page({
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: 'Sofa',
        category: 'Sofas',
        additionalProperty: [{ '@type': 'PropertyValue', name: 'Colour', value: 'Grey' }],
        offers: { '@type': 'Offer', price: '499', priceCurrency: 'GBP', itemCondition: 'https://schema.org/NewCondition', shippingDetails: {}, hasMerchantReturnPolicy: {} },
      }),
      pageUrl: 'https://shop.example/product/sofa/',
    })
    expect(r.findings.filter((f) => f.verdict === 'human-review-invalid-property')).toEqual([])
  })
})
