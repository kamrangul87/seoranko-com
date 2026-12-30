import { NextRequest } from 'next/server'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EmailAlertsOff } from './EmailAlertsOff'

/** One stored preference row, changed only through the real routes. */
const row = { email_enabled: true }
const updates: Array<Record<string, unknown>> = []

vi.mock('@/lib/supabase/service-role', () => ({
  createServiceRoleClient: () => ({
    from: () => ({
      update: (patch: { email_enabled: boolean }) => {
        updates.push(patch)
        row.email_enabled = patch.email_enabled
        const chain = {
          eq: () => chain,
          select: () => chain,
          maybeSingle: async () => ({ data: { connected_sites: { domain: 'shop.dev' } }, error: null }),
        }
        return chain
      },
      upsert: async (patch: { email_enabled: boolean }) => {
        updates.push(patch)
        row.email_enabled = patch.email_enabled
        return { error: null }
      },
    }),
  }),
}))
vi.mock('@/lib/require-site-owner', () => ({
  requireSiteOwner: async () => ({ ok: true, site: { id: 's1', user_id: 'u1', domain: 'shop.dev' } }),
}))
vi.mock('@/lib/monitor/owner-view', async (original) => ({
  ...(await original<typeof import('@/lib/monitor/owner-view')>()),
  loadMonitorView: async () => ({ enabled: true, emails: row.email_enabled, plan: { included: true } }),
}))

const { POST: unsubscribe } = await import('@/app/api/public/monitor/unsubscribe/route')
const { GET, PATCH } = await import('@/app/api/monitor/route')

const TOKEN = '11111111-2222-4333-8444-555555555555'
type View = { enabled: boolean; emails: boolean; plan: { included: boolean } }
const view = async (res: Response) => (await res.json()) as View
const html = (v: View) => renderToStaticMarkup(<EmailAlertsOff view={v} busy={false} onTurnOn={() => undefined} />)
const overview = async () => html(await view(await GET(new NextRequest('https://x.dev/api/monitor?siteId=s1'))))

beforeEach(() => {
  row.email_enabled = true
  updates.length = 0
})

describe('Email alerts are off for this site', () => {
  it('appears after the unsubscribe link and stays until emails are turned back on', async () => {
    expect(await overview()).toBe('')

    const off = await unsubscribe(new NextRequest(`https://x.dev/api/public/monitor/unsubscribe?token=${TOKEN}`, { method: 'POST' }))
    expect(off.status).toBe(200)
    for (let visit = 0; visit < 2; visit++) {
      const page = await overview()
      expect(page).toContain('Email alerts are off for this site')
      expect(page).toContain('Turn back on')
    }

    // What the button sends.
    const on = await PATCH(new NextRequest('https://x.dev/api/monitor', { method: 'PATCH', body: JSON.stringify({ siteId: 's1', emails: true }) }))
    expect((await view(on)).emails).toBe(true)
    expect(updates.at(-1)).toMatchObject({ email_enabled: true })
    // Only emails change: monitoring stays as the owner set it.
    expect(updates.at(-1)).not.toHaveProperty('monitoring_enabled')
    expect(await overview()).toBe('')
  })

  it('says nothing about emails when the site is not monitored', () => {
    expect(html({ enabled: false, emails: false, plan: { included: true } })).toBe('')
    expect(html({ enabled: true, emails: false, plan: { included: false } })).toBe('')
  })
})
