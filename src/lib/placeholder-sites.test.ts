import { describe, expect, it, vi } from 'vitest'
import { domainResolves } from './domain-resolves'
import { addConnectedSite } from './connected-sites'
import { isPlaceholderDomain, isPlaceholderEmail } from './placeholder-sites'

describe('placeholder domains and addresses', () => {
  it.each(['safety-check.example', 'a.b.test', 'x.invalid', 'localhost', 'app.localhost', 'example.com', 'www.example.org', 'EXAMPLE.NET', 'a.example.'])(
    '%s is a placeholder',
    (d) => expect(isPlaceholderDomain(d)).toBe(true),
  )
  it.each(['test.co', 'example.co.uk', 'myexample.com', 'testing.dev', 'latest', 'seoranko-fixture.vercel.app', '', null])('%s is not', (d) =>
    expect(isPlaceholderDomain(d)).toBe(false),
  )
  it('addresses', () => {
    expect(isPlaceholderEmail('qa@seoranko.test')).toBe(true)
    expect(isPlaceholderEmail('Someone@Example.com')).toBe(true)
    expect(isPlaceholderEmail('test@seoranko.com')).toBe(false)
    expect(isPlaceholderEmail(null)).toBe(false)
  })
  it('cannot be added as a site', async () => {
    expect(await addConnectedSite(null, 'u', 'https://shop.example/', 'x')).toMatchObject({ success: false, error: expect.stringMatching(/reserved name/) })
  })
})

describe('domainResolves', () => {
  const fail = (code: string) => vi.fn(async () => Promise.reject(Object.assign(new Error(code), { code })))
  it('false only when neither name exists', async () => {
    const none = fail('ENOTFOUND')
    expect(await domainResolves('gone.com', none)).toBe(false)
    expect(none.mock.calls).toEqual([['gone.com'], ['www.gone.com']])
    expect(await domainResolves('a.com', async (h) => (h === 'www.a.com' ? {} : fail('ENOTFOUND')()))).toBe(true)
  })
  it('a DNS outage on our side is not a missing domain', async () => {
    expect(await domainResolves('a.com', fail('EAI_AGAIN'))).toBe(true)
  })
})
