/**
 * Fix-run deployment race (20 / 22 Dec 2026): the Production deployment_status
 * webhook for the merge SHA arrived while a tick held the lease and was
 * dropped; the production wait then reported READY from commit statuses with
 * no deployment id. Now: the wait is strict (needs a deployment for the exact
 * SHA), the webhook records the deployment even when the lease is busy, and
 * the next tick verifies live and writes complete outcomes.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { memoryOutcomeRows } from './outcomes'
import {
  createMemoryFindingsStore,
  resetMemoryFindingsStore,
  useMemoryFindingsStore,
} from '../crawl/store'
import type { RolledPersistCandidate } from '../crawl/run-detectors'
import {
  recordMemoryProductionDeployment,
  resetMemoryFixRunStore,
  useMemoryFixRunStore,
} from './store'
import { startFixRun } from './start'
import { approveFixRun, tickFixRun, withinLivePropagationGrace, type TickDeps } from './tick'
import { createFixtureGithubRepo, FIXTURE_CREDS } from './fixture-github'
import { fakeRecrawlOps } from './fake-recrawl'
import type { GithubOps } from './github-ops'
import { handleFixRunEvent, parseFixRunEvent } from '@/lib/github-app/fix-run-events'

function finding(page: string): RolledPersistCandidate {
  return {
    topicId: 'fixture',
    kind: 'fixture/patch',
    verdict: 'auto-fixture-patch',
    severity: 'moderate',
    detail: `fixture defect ${page}`,
    pageUrl: `https://fixture.example/${page}`,
    declarationSite: null,
    rollupKey: `fixture|auto-fixture-patch|https://fixture.example/${page}`,
    affectedUrlCount: 1,
    rolledUp: false,
    bucket: 'actionable',
    autoFixable: true,
    reportOnly: false,
    surfaceClass: 'auto-fixable',
    proposedDiff: null,
    evidenceValues: { resolveNeedle: '<body' },
    sourceRows: [],
  }
}

async function seed() {
  const store = createMemoryFindingsStore()
  const crawl = await store.createRun({ siteId: 'site-race', userId: 'user-race', origin: 'https://fixture.example' })
  await store.upsertFindings({
    siteId: 'site-race',
    userId: 'user-race',
    runId: crawl.id,
    findings: [finding('a.html'), finding('b.html')],
    internalEvidence: [],
  })
  const rows = await store.listFindings({ siteId: 'site-race', includeInformational: false })
  for (const r of rows) {
    await store.updateFindingSourceResolution({
      findingId: r.id,
      sourcePath: `public/${r.pageUrl!.split('/').pop()}`,
      sourceBlobSha: `sha-${r.id}`,
      sourceResolvedAt: new Date().toISOString(),
      sourceUnresolvedReason: null,
      autoFixable: true,
      surfaceClass: 'auto-fixable',
    })
  }
}

describe('fix-run production deployment race', () => {
  beforeEach(() => {
    resetMemoryFindingsStore()
    useMemoryFindingsStore()
    resetMemoryFixRunStore()
    useMemoryFixRunStore()
    memoryOutcomeRows.length = 0
  })

  it('deployment_status arriving after the merge event (lease busy) still produces complete verified outcomes', async () => {
    await seed()
    const repo = createFixtureGithubRepo({
      'public/a.html': '<html><body>A</body></html>',
      'public/b.html': '<html><body>B</body></html>',
    })
    let polls = 0
    // GitHub has no Production deployment record for the SHA yet (the strict
    // wait never falls back to commit statuses).
    const ops: GithubOps = {
      ...repo.ops,
      async waitForProductionDeploy() {
        polls++
        return {
          ok: false,
          pending: true,
          error: 'No Production GitHub deployment with a success status for the merge SHA yet',
        }
      },
    }
    const deps: TickDeps = {
      ops,
      creds: FIXTURE_CREDS,
      siteOrigin: 'https://fixture.example',
      autoMergeEnabledOverride: false,
      fetchPage: async (url) => {
        const m = url.match(/\/(a|b)\.html/)
        const file = m ? `public/${m[1]}.html` : null
        if (!file) return { ok: false, body: '', status: 404 }
        if (/fix-run-preview-[a-z0-9]+\.vercel\.app/i.test(url)) {
          const body =
            repo.previewContent.get(file) ||
            repo.branches.get([...repo.branches.keys()][0] || '')?.get(file) ||
            ''
          return { ok: true, body, status: 200 }
        }
        const body = repo.productionContent.get(file) || repo.production.get(file) || ''
        return { ok: !!body, body, status: body ? 200 : 404 }
      },
      recrawl: fakeRecrawlOps(),
    }

    const started = await startFixRun({
      userId: 'user-race',
      siteId: 'site-race',
      siteDomain: 'fixture.example',
      githubConnected: true,
    })
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const runId = started.run.id

    let state = await tickFixRun({ runId, userId: 'user-race', deps })
    for (let i = 0; i < 40 && state.run.phase !== 'await_approval'; i++) {
      state = await tickFixRun({ runId, userId: 'user-race', deps })
    }
    expect(state.run.phase).toBe('await_approval')
    await approveFixRun({ runId, userId: 'user-race' })
    for (let i = 0; i < 6 && state.run.phase !== 'verify_production_next'; i++) {
      state = await tickFixRun({ runId, userId: 'user-race', deps })
    }
    expect(state.run.phase).toBe('verify_production_next')
    const mergeSha = state.run.mergeSha!
    expect(mergeSha).toBeTruthy()

    // Strict wait: no deployment record → nothing verified, nothing failed.
    state = await tickFixRun({ runId, userId: 'user-race', deps })
    expect(state.advanced).toBe(false)
    expect(polls).toBeGreaterThanOrEqual(1)
    expect(state.run.items.every((i) => i.status !== 'verified_live' && i.status !== 'failed')).toBe(true)

    // The deployment_status webhook arrives while another tick holds the lease.
    const ev = parseFixRunEvent('deployment_status', {
      repository: { full_name: 'fixture/repo' },
      deployment_status: { state: 'success' },
      deployment: { id: 987654321, sha: mergeSha, ref: 'main', environment: 'Production' },
    })
    expect(ev).not.toBeNull()
    const res = await handleFixRunEvent(ev!, {
      findRuns: async () => [{ id: runId, userId: 'user-race', phase: 'verify_production_next' }],
      claim: async () => false, // lease busy → event skipped for ticking…
      release: async () => undefined,
      tick: async () => ({ advanced: false }),
      recordProductionDeployment: async (input) => recordMemoryProductionDeployment(input),
    })
    expect(res.leaseBusy).toEqual([runId]) // …but the deployment was recorded.

    for (let i = 0; i < 20 && state.run.phase !== 'done'; i++) {
      state = await tickFixRun({ runId, userId: 'user-race', deps })
    }
    expect(state.run.phase).toBe('done')
    expect(state.run.items.every((i) => i.status === 'verified_live')).toBe(true)

    const outcomes = memoryOutcomeRows.filter((r) => r.run_id === runId)
    expect(outcomes).toHaveLength(2)
    for (const o of outcomes) {
      expect(o.deployment_id).toBe('987654321')
      expect(o.terminal_step).toBe('recrawl_confirmed')
    }
  })

  it('a failed live check right after READY is retried, not failed; after the grace it stands', () => {
    const ready = '2026-12-20T06:14:13.000Z'
    expect(withinLivePropagationGrace({ __productionDeployReadyAt: ready }, '2026-12-20T06:14:16.000Z')).toBe(true)
    expect(withinLivePropagationGrace({ __productionDeployReadyAt: ready }, '2026-12-20T06:20:00.000Z')).toBe(false)
    expect(withinLivePropagationGrace({}, '2026-12-20T06:14:16.000Z')).toBe(false)
  })
})
