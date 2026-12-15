import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('@/lib/require-signed-in-user', () => ({
  requireSignedInUser: vi.fn(),
}))
vi.mock('@/lib/supabase/service-role', () => ({
  createServiceRoleClient: vi.fn(),
}))

import { requireSignedInUser } from '@/lib/require-signed-in-user'
import { createServiceRoleClient } from '@/lib/supabase/service-role'
import { requireSiteOwner } from '@/lib/require-site-owner'

const SITE = '11111111-2222-3333-4444-555555555555'
const OWNER = 'aaaaaaaa-0000-0000-0000-000000000001'
const OTHER = 'aaaaaaaa-0000-0000-0000-000000000002'
const req = (path = '/api/gsc/opportunities') => new Request(`https://app.test${path}?siteId=${SITE}`)

function signedIn(id: string | null) {
  vi.mocked(requireSignedInUser).mockResolvedValue(
    id
      ? ({ ok: true, user: { id } } as never)
      : { ok: false, response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) },
  )
}

function siteRow(row: { id: string; user_id: string; domain: string } | null, error: { message: string } | null = null) {
  const maybeSingle = vi.fn().mockResolvedValue({ data: row, error })
  const eq = vi.fn().mockReturnValue({ maybeSingle })
  const select = vi.fn().mockReturnValue({ eq })
  vi.mocked(createServiceRoleClient).mockReturnValue({ from: vi.fn().mockReturnValue({ select }) } as never)
}

describe('requireSiteOwner', () => {
  let warn: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.clearAllMocks()
    vi.restoreAllMocks()
  })

  it('no session → 401, one log line with user=anon', async () => {
    signedIn(null)
    const r = await requireSiteOwner(req(), SITE)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.response.status).toBe(401)
    expect(createServiceRoleClient).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toBe(
      `[requireSiteOwner] denied route=/api/gsc/opportunities reason=no_session siteId=${SITE} user=anon`,
    )
  })

  it('site owned by someone else → 404 (not 403)', async () => {
    signedIn(OTHER)
    siteRow({ id: SITE, user_id: OWNER, domain: 'example.com' })
    const r = await requireSiteOwner(req(), SITE)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.response.status).toBe(404)
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/reason=not_owner .*user=aaaaaaaa-0000-0000-0000-000000000002/)
  })

  it('site missing → 404', async () => {
    signedIn(OWNER)
    siteRow(null)
    const r = await requireSiteOwner(req(), SITE)
    if (!r.ok) expect(r.response.status).toBe(404)
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/reason=site_missing/)
  })

  it('not-owner and missing return identical bodies (no probing)', async () => {
    signedIn(OTHER)
    siteRow({ id: SITE, user_id: OWNER, domain: 'example.com' })
    const a = await requireSiteOwner(req(), SITE)
    siteRow(null)
    const b = await requireSiteOwner(req(), SITE)
    if (a.ok || b.ok) throw new Error('expected denials')
    expect(await a.response.text()).toBe(await b.response.text())
  })

  it('malformed or empty siteId → 404 without a DB lookup', async () => {
    signedIn(OWNER)
    for (const bad of ['', 'not-a-uuid', "1' or '1'='1"]) {
      const r = await requireSiteOwner(req(), bad)
      if (!r.ok) expect(r.response.status).toBe(404)
    }
    expect(createServiceRoleClient).not.toHaveBeenCalled()
    expect(warn.mock.calls.every((c) => /reason=invalid_site_id/.test(String(c[0])))).toBe(true)
  })

  it('lookup error → 404, fail closed, one log line', async () => {
    signedIn(OWNER)
    siteRow(null, { message: 'boom' })
    const r = await requireSiteOwner(req(), SITE)
    if (!r.ok) expect(r.response.status).toBe(404)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/reason=lookup_failed .*detail="boom"/)
  })

  it('owner → ok with user and site', async () => {
    signedIn(OWNER)
    siteRow({ id: SITE, user_id: OWNER, domain: 'example.com' })
    const r = await requireSiteOwner(req(), SITE)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.user.id).toBe(OWNER)
      expect(r.site).toEqual({ id: SITE, user_id: OWNER, domain: 'example.com' })
    }
    expect(warn).not.toHaveBeenCalled()
  })
})
