import { createHmac } from 'crypto'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import {
  handleFixRunEvent,
  parseFixRunEvent,
  type FixRunEventDeps,
  type MatchedRun,
} from './fix-run-events'

const mergedPr = {
  action: 'closed',
  repository: { full_name: 'owner/site' },
  pull_request: {
    number: 12,
    merged: true,
    merge_commit_sha: 'abc123',
    head: { ref: 'seoranko/fix-run-site-xyz' },
  },
}

describe('parseFixRunEvent', () => {
  it('parses a merged pull_request close', () => {
    expect(parseFixRunEvent('pull_request', mergedPr, 'd1')).toEqual({
      kind: 'pull_request',
      action: 'closed',
      repo: 'owner/site',
      branch: 'seoranko/fix-run-site-xyz',
      prNumber: 12,
      merged: true,
      mergeSha: 'abc123',
      deliveryId: 'd1',
    })
  })

  it('parses a terminal deployment_status and ignores pending ones', () => {
    const base = {
      repository: { full_name: 'owner/site' },
      deployment: { id: 99, sha: 'abc123', ref: 'main', environment: 'Production' },
    }
    expect(
      parseFixRunEvent('deployment_status', { ...base, deployment_status: { state: 'success' } }),
    ).toMatchObject({ kind: 'deployment_status', sha: 'abc123', deploymentId: '99' })
    expect(
      parseFixRunEvent('deployment_status', { ...base, deployment_status: { state: 'pending' } }),
    ).toBeNull()
  })

  it('ignores unrelated events and PR actions', () => {
    expect(parseFixRunEvent('push', mergedPr)).toBeNull()
    expect(parseFixRunEvent('pull_request', { ...mergedPr, action: 'labeled' })).toBeNull()
  })
})

function fakeDeps(runs: MatchedRun[]) {
  // claim_run_tick semantics: compare-and-set on a lease.
  const leased = new Set<string>()
  const ticks: string[] = []
  const deps: FixRunEventDeps = {
    findRuns: vi.fn(async () => runs),
    async claim(id) {
      if (leased.has(id)) return false
      leased.add(id)
      return true
    },
    async release(id) {
      leased.delete(id)
    },
    async tick(id) {
      ticks.push(id)
      // Hold the lease while "working" so an overlapping delivery sees it.
      await new Promise((r) => setTimeout(r, 20))
      return { advanced: true, detail: 'customer-merged abc123' }
    },
  }
  return { deps, ticks }
}

describe('handleFixRunEvent', () => {
  const ev = parseFixRunEvent('pull_request', mergedPr, 'd1')!

  it('matches by branch / merge SHA and ticks the run once', async () => {
    const { deps, ticks } = fakeDeps([{ id: 'run-1', userId: 'u', phase: 'await_approval' }])
    const r = await handleFixRunEvent(ev, deps)
    expect(deps.findRuns).toHaveBeenCalledWith({
      branches: ['seoranko/fix-run-site-xyz'],
      mergeShas: ['abc123'],
      prNumber: 12,
    })
    expect(r.matched).toEqual(['run-1'])
    expect(ticks).toEqual(['run-1'])
  })

  it('a duplicate delivery does not double-advance (lease compare-and-set)', async () => {
    const { deps, ticks } = fakeDeps([{ id: 'run-1', userId: 'u', phase: 'await_approval' }])
    const [a, b] = await Promise.all([
      handleFixRunEvent(ev, deps),
      handleFixRunEvent({ ...ev, deliveryId: 'd1-redelivery' }, deps),
    ])
    expect(ticks).toEqual(['run-1'])
    expect([...a.leaseBusy, ...b.leaseBusy]).toEqual(['run-1'])
  })

  it('logs an event that matches no flow', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { deps, ticks } = fakeDeps([])
    const r = await handleFixRunEvent(ev, deps)
    expect(r.matched).toEqual([])
    expect(ticks).toEqual([])
    expect(info).toHaveBeenCalledWith(
      '[github-webhook] event matched no fix run',
      expect.objectContaining({ branch: 'seoranko/fix-run-site-xyz', deliveryId: 'd1' }),
    )
    info.mockRestore()
  })
})

describe('POST /api/webhooks/github signature gate', () => {
  const handle = vi.fn()
  beforeEach(() => {
    vi.resetModules()
    handle.mockReset()
    vi.doMock('@/lib/github-app/store', () => ({
      loadGithubAppRecord: async () => ({ webhookSecret: 'whsec' }),
      markInstallationUninstalled: vi.fn(),
      upsertInstallation: vi.fn(),
    }))
    vi.doMock('@vercel/functions', () => ({ waitUntil: (p: Promise<unknown>) => p }))
    vi.doMock('@/lib/github-app/fix-run-events', async (orig) => ({
      ...(await orig<typeof import('./fix-run-events')>()),
      handleFixRunEvent: handle,
      createSupabaseFixRunEventDeps: () => ({}),
    }))
  })

  async function post(body: string, sig: string | null) {
    const { POST } = await import('@/app/api/webhooks/github/route')
    const headers = new Headers({
      'x-github-event': 'pull_request',
      'x-github-delivery': 'd-test',
    })
    if (sig) headers.set('x-hub-signature-256', sig)
    const { NextRequest } = await import('next/server')
    return POST(
      new NextRequest('https://example.test/api/webhooks/github', {
        method: 'POST',
        body,
        headers,
      }),
    )
  }

  it('rejects a bad signature with 401 and advances nothing', async () => {
    const body = JSON.stringify(mergedPr)
    const res = await post(body, 'sha256=' + 'ab'.repeat(32))
    expect(res.status).toBe(401)
    const missing = await post(body, null)
    expect(missing.status).toBe(401)
    expect(handle).not.toHaveBeenCalled()
  })

  it('accepts a valid signature and hands the event to the fix-run handler', async () => {
    handle.mockResolvedValue({ matched: [], ticked: [], leaseBusy: [], errors: [] })
    const body = JSON.stringify(mergedPr)
    const sig = 'sha256=' + createHmac('sha256', 'whsec').update(body).digest('hex')
    const res = await post(body, sig)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, handled: 'pull_request:fix_run' })
    expect(handle).toHaveBeenCalledTimes(1)
  })
})
