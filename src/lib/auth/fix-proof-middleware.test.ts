import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// The real ownership check reads Supabase through the user's session (RLS).
// Here it is replaced so the test pins the HTTP status middleware returns.
const ownerCheck = vi.hoisted(() => ({
  owners: new Map<string, string>(), // itemId → session cookie value of its owner
  calls: [] as string[],
}))

vi.mock('./fix-proof-middleware', async (importOriginal) => {
  const real = await importOriginal<typeof import('./fix-proof-middleware')>()
  const isFixProofOwnerRequest = async (request: NextRequest, itemId: string) => {
    ownerCheck.calls.push(itemId)
    const cookie = request.cookies.getAll().find((c) => c.name.includes('-auth-token'))
    return Boolean(cookie && ownerCheck.owners.get(itemId) === cookie.value)
  }
  return {
    ...real,
    isFixProofOwnerRequest,
    fixProofGate: (req: NextRequest, opts: Parameters<typeof real.fixProofGate>[1]) =>
      real.fixProofGate(req, { isOwner: isFixProofOwnerRequest, ...opts }),
  }
})

const { middleware } = await import('@/middleware')
const { fixProofGate, fixProofPathSegment } = await import('./fix-proof-middleware')
const { middlewareNotFound } = await import('./admin-route-middleware')

const OWNER_ITEM = '826628d1-bd2e-465a-9ed2-914fd53e4167'
const MISSING_ITEM = '00000000-0000-0000-0000-000000000000'

function req(path: string, session?: string) {
  const r = new NextRequest(new URL(path, 'https://www.seoranko.com'))
  if (session) r.cookies.set('sb-ddfboapzwclecbdjoqex-auth-token', session)
  return r
}

afterEach(() => {
  ownerCheck.owners.clear()
  ownerCheck.calls.length = 0
})

describe('fixProofPathSegment', () => {
  it('matches only the proof page, not the receipts list', () => {
    expect(fixProofPathSegment(`/dashboard/receipts/${OWNER_ITEM}`)).toBe(OWNER_ITEM)
    expect(fixProofPathSegment(`/dashboard/receipts/${OWNER_ITEM}/`)).toBe(OWNER_ITEM)
    expect(fixProofPathSegment('/dashboard/receipts')).toBeNull()
    expect(fixProofPathSegment(`/dashboard/receipts/${OWNER_ITEM}/x`)).toBeNull()
    expect(fixProofPathSegment('/dashboard/findings/abc')).toBeNull()
  })
})

describe('middleware — fix proof page HTTP status', () => {
  it('returns HTTP 404 to a signed-in user who does not own the item', async () => {
    ownerCheck.owners.set(OWNER_ITEM, 'owner-session')
    const res = await middleware(req(`/dashboard/receipts/${OWNER_ITEM}`, 'audit-user-session'))
    expect(res.status).toBe(404)
    // Rewritten to Next's not-found page: no owner page is rendered.
    expect(res.headers.get('x-middleware-rewrite')).toBe('https://www.seoranko.com/__not-found')
  })

  it('returns HTTP 404 for a missing item, even to a signed-in owner of other items', async () => {
    ownerCheck.owners.set(OWNER_ITEM, 'owner-session')
    const res = await middleware(req(`/dashboard/receipts/${MISSING_ITEM}`, 'owner-session'))
    expect(res.status).toBe(404)
  })

  it('returns HTTP 404 for a malformed id without querying', async () => {
    const res = await middleware(req('/dashboard/receipts/not-a-uuid', 'owner-session'))
    expect(res.status).toBe(404)
    expect(ownerCheck.calls).toEqual([])
  })

  it('lets the owner through (HTTP 200, no rewrite)', async () => {
    ownerCheck.owners.set(OWNER_ITEM, 'owner-session')
    const res = await middleware(req(`/dashboard/receipts/${OWNER_ITEM}`, 'owner-session'))
    expect(res.status).toBe(200)
    expect(res.headers.get('x-middleware-rewrite')).toBeNull()
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('signed out: redirected to /login (same for any item, reveals nothing)', async () => {
    const res = await middleware(req(`/dashboard/receipts/${OWNER_ITEM}`))
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('https://www.seoranko.com/login')
    expect(ownerCheck.calls).toEqual([])
  })

  it('does not gate the receipts list', async () => {
    const res = await middleware(req('/dashboard/receipts', 'audit-user-session'))
    expect(res.status).toBe(200)
    expect(ownerCheck.calls).toEqual([])
  })
})

describe('fixProofGate', () => {
  it('returns 404 whenever the ownership check says no', async () => {
    const res = await fixProofGate(req(`/dashboard/receipts/${OWNER_ITEM}`, 's'), {
      isAuthenticated: true,
      notFound: middlewareNotFound,
      isOwner: async () => false,
    })
    expect(res?.status).toBe(404)
  })
})
