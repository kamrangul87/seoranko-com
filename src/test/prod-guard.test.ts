import { describe, expect, it } from 'vitest'
import {
  assertRequestAllowed,
  assertTestEnvironmentSafe,
  PRODUCTION_PROJECT_REF,
  productionAccessVars,
} from './prod-guard'

const PROD_URL = `https://${PRODUCTION_PROJECT_REF}.supabase.co`
const jwt = (payload: object) =>
  ['{"alg":"HS256"}', JSON.stringify(payload), 'sig'].map((p) => Buffer.from(p).toString('base64url')).join('.')

describe('test environment guard', () => {
  it('passes a clean environment and one pointing elsewhere', () => {
    expect(() => assertTestEnvironmentSafe({ PATH: '/bin' })).not.toThrow()
    expect(() => assertTestEnvironmentSafe({ NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co' })).not.toThrow()
    // Prose that mentions the project grants nothing.
    expect(() => assertTestEnvironmentSafe({ NOTE: `hosts allowed: ${PRODUCTION_PROJECT_REF}.supabase.co and more` })).not.toThrow()
  })

  it.each([
    ['production URL under any name', { ANY_NAME: PROD_URL }],
    ['a production URL inside a longer value', { CFG: `url = ${PROD_URL} ;` }],
    ['a service-role key, whatever its value', { SUPABASE_SERVICE_ROLE_KEY: 'x' }],
    ['a service-role token under another name', { DB_TOKEN: jwt({ role: 'service_role' }) }],
    ['a production anon token', { ANON: jwt({ role: 'anon', ref: PRODUCTION_PROJECT_REF }) }],
    ['a new-style secret key', { K: 'sb_secret_abc' }],
  ])('refuses %s', (_label, env) => {
    expect(() => assertTestEnvironmentSafe(env)).toThrow(/refused to start/)
  })

  it('names the variables and never prints their values', () => {
    const env = { SUPABASE_SERVICE_ROLE_KEY: 'super-secret-value', B: PROD_URL }
    expect(productionAccessVars(env)).toEqual(['B', 'SUPABASE_SERVICE_ROLE_KEY'])
    try {
      assertTestEnvironmentSafe(env)
      expect.unreachable()
    } catch (e) {
      expect(String(e)).toContain('-u SUPABASE_SERVICE_ROLE_KEY')
      expect(String(e)).not.toContain('super-secret-value')
    }
  })

  it('the read-only flag lets the run start, but not with a direct database URL', () => {
    expect(() => assertTestEnvironmentSafe({ ALLOW_PROD_READONLY: '1', U: PROD_URL })).not.toThrow()
    expect(() =>
      assertTestEnvironmentSafe({
        ALLOW_PROD_READONLY: '1',
        DATABASE_URL: `postgresql://u:p@db.${PRODUCTION_PROJECT_REF}.supabase.co/postgres`,
      }),
    ).toThrow(/direct database connection/)
  })

  it('requests: production refused, reads only with the flag, writes never', () => {
    expect(() => assertRequestAllowed('https://example.com', 'POST', {})).not.toThrow()
    expect(() => assertRequestAllowed(PROD_URL, 'GET', {})).toThrow(/Refused/)
    expect(() => assertRequestAllowed(PROD_URL, 'GET', { ALLOW_PROD_READONLY: '1' })).not.toThrow()
    expect(() => assertRequestAllowed(PROD_URL, 'POST', { ALLOW_PROD_READONLY: '1' })).toThrow(/Refused/)
  })

  it('is installed on fetch in every test file', async () => {
    await expect(fetch(`${PROD_URL}/rest/v1/x`, { method: 'POST' })).rejects.toThrow(/production/)
  })
})
