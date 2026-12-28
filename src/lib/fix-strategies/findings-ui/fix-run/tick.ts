/**
 * Advance one Fix Agent run tick (resumable — mirrors crawl start/tick).
 */

import {
  customerWriteGateUserMessage,
  isCustomerWriteGateError,
  withCustomerWriteGate,
} from '@/lib/customer-write-gate'
import { getFindingsStore } from '../crawl/store'
import type { PersistedFindingRow } from '../crawl/constants'
import {
  applyRegisteredTransform,
  resolveTransformPath,
  resolveVerifyUrl,
  verifyRegisteredTransform,
} from './apply-registry'
import {
  allRemainingPreviewVerified,
  canMergeRun,
  computeSummary,
  deriveRunStatus,
  itemsNeedingPreviewVerify,
  itemsNeedingProductionVerify,
  markItemCommitted,
  markItemFailed,
  nextPhaseAfterApply,
  nextPhaseAfterPreviewVerify,
  progressLabel,
} from './phases'
import {
  applyProgressFingerprint,
  bumpItemCursorAfterApply,
  clearProgressStall,
  mergeItemsForward,
  reclaimApplyingItems,
  recordNoProgressTick,
  selectNextApplyItem,
} from './apply-progress'
import * as Sentry from '@sentry/nextjs'
import { getFixRunStore } from './store'
import type { FixRun, FixRunPublicState } from './types'
import type { GithubOps, GithubPrCreds } from './github-ops'
import { createLiveGithubOps, isPlaceholderPreviewUrl } from './github-ops'
import {
  buildLiveEvidence,
  OUTCOME_KEYS,
  writeEvidence,
  type RecrawlResult,
} from './outcomes'
import {
  createDefaultRecrawlOps,
  RECRAWL_TIMEOUT_MS,
  type RecrawlOps,
} from './recrawl'
import {
  evaluateAutoMergeVerdictGate,
  resolveSiteAutoMergeEnabled,
} from '../fix-flow/auto-merge'
import { assessSingleFileBlastRadius } from '../fix-flow/blast-radius'
import {
  recordFixFailureSafe,
  type FixFailureStage,
} from './failure-learning'
import type { FetchPageResult } from './fetch-preview-page'

export type { FetchPageResult }

/** Branch / commit / PR writes — same purpose as per-finding fix-flow. */
function withFixRunPrGate<T>(fn: () => Promise<T>): Promise<T> {
  return withCustomerWriteGate('findings-pr-branch', { approved: true }, fn)
}

/** Merge after approval or auto-merge gates — same purpose as per-finding auto-merge. */
function withFixRunMergeGate<T>(fn: () => Promise<T>): Promise<T> {
  return withCustomerWriteGate(
    'findings-auto-merge',
    { autoMergeGatesOk: true },
    fn,
  )
}

export type TickDeps = {
  ops: GithubOps
  creds: GithubPrCreds
  /** Fetch HTML for preview/production verify (never throws on redirect loops). */
  fetchPage: (url: string) => Promise<FetchPageResult>
  /** Production site origin e.g. https://autodun.com */
  siteOrigin: string
  autoMergeEnabledOverride?: boolean | null
  /** Soft deadline — stop after one micro-step when exceeded (ms). */
  deadlineMs?: number
  /**
   * Post-fix recrawl (start + async confirm). Defaults to a real crawl run
   * drained by the heartbeat; tests inject a fake.
   */
  recrawl?: RecrawlOps
  now?: () => string
}

export type TickResult = {
  run: FixRunPublicState
  advanced: boolean
  detail: string
}

async function maybeAdvanceOnPrState(
  run: FixRun,
  deps: TickDeps,
  now: string,
): Promise<{ advanced: boolean; detail?: string }> {
  if (!run.prNumber || !deps.ops.getPullRequest) {
    return { advanced: false }
  }
  const pr = await deps.ops.getPullRequest({ creds: deps.creds, prNumber: run.prNumber })
  if (!pr.ok) return { advanced: false }
  if (pr.merged) {
    run.mergedByCustomer = true
    run.mergedAt = pr.mergedAt || now
    run.mergeSha = pr.mergedSha || run.mergeSha
    // Skip preview path entirely — proceed to production verification.
    run.prevContents = {
      ...run.prevContents,
      [PROD_DEPLOY_WAIT_STARTED_KEY]: now,
    }
    run.phase = 'verify_production_next'
    run.status = 'running'
    return { advanced: true, detail: `customer-merged ${String(run.mergeSha || '').slice(0,7)}` }
  }
  if (pr.state === 'closed') {
    run.closedByCustomer = true
    run.phase = 'done'
    // End cleanly with no generic failure.
    run.status = 'complete'
    return { advanced: true, detail: 'pr closed by customer' }
  }
  return { advanced: false }
}

function toPublic(run: FixRun): FixRunPublicState {
  const allPreview = allRemainingPreviewVerified(run.items)
  return {
    ...run,
    canApproveMerge:
      run.phase === 'await_approval' && allPreview && !run.approvedAt,
    progressLabel: progressLabel(run),
  }
}

async function loadFindingMap(
  findingIds: string[],
): Promise<Map<string, PersistedFindingRow>> {
  const store = getFindingsStore()
  const map = new Map<string, PersistedFindingRow>()
  for (const id of findingIds) {
    const f = await store.getFinding(id)
    if (f) map.set(id, f)
  }
  return map
}

function previewPageUrl(previewBase: string, pageUrl: string | null): string {
  if (!pageUrl) return previewBase
  try {
    const u = new URL(pageUrl)
    return `${previewBase.replace(/\/$/, '')}${u.pathname}${u.search}`
  } catch {
    return previewBase
  }
}

/** Stored on prevContents when wait_preview begins — drives tick timeout. */
const PREVIEW_WAIT_STARTED_KEY = '__previewWaitStartedAt'
/** SHA that `run.previewUrl` was resolved for — must match item.commitSha. */
const PREVIEW_COMMIT_SHA_KEY = '__previewCommitSha'
/** Bounded wait for a real preview URL signal (deployments / status / comment). */
const PREVIEW_WAIT_TIMEOUT_MS = 15 * 60 * 1000
/** Stored when production deploy wait begins after merge. */
const PROD_DEPLOY_WAIT_STARTED_KEY = '__productionDeployWaitStartedAt'
/** Set once production deploy for mergeSha is READY — then items may verify. */
const PROD_DEPLOY_READY_KEY = '__productionDeployReady'
/** Same bound as preview wait — fail remaining prod verifies if exceeded. */
const PROD_DEPLOY_WAIT_TIMEOUT_MS = 15 * 60 * 1000
/** When the production deployment for the merge SHA was confirmed READY (ISO). */
const PROD_DEPLOY_READY_AT_KEY = '__productionDeployReadyAt'
/**
 * After READY, the production alias can serve the previous build for a short
 * time (20 Dec 2026: about.html checked 3 s after READY still had the old
 * HTML). A failed live check inside this window is retried on the next tick;
 * after it, the failure stands.
 */
export const PROD_LIVE_PROPAGATION_GRACE_MS = 3 * 60 * 1000

function previewWaitStartedAt(run: FixRun): number | null {
  const raw = run.prevContents[PREVIEW_WAIT_STARTED_KEY]
  if (!raw) return null
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : null
}

function productionPageUrl(origin: string, pageUrl: string | null): string {
  if (!pageUrl) return origin
  try {
    const u = new URL(pageUrl)
    return `${origin.replace(/\/$/, '')}${u.pathname}${u.search}`
  } catch {
    return origin
  }
}

/**
 * Registry preview/production check against a re-fetched body.
 * Never mark verified without a successful re-fetch (caller must fetch first).
 */
async function verifyBodyForFinding(
  finding: PersistedFindingRow,
  body: string,
  liveUrl: string,
  stage: 'preview' | 'production',
  fetchImpl?: typeof fetch,
  deploymentSha?: string | null,
): Promise<{ ok: boolean; detail: string }> {
  return verifyRegisteredTransform({
    finding,
    body,
    liveUrl,
    stage,
    fetchImpl,
    deploymentSha,
  })
}

export async function tickFixRun(input: {
  runId: string
  userId: string
  deps: TickDeps
}): Promise<TickResult> {
  const store = getFixRunStore()
  let run = await store.getRun(input.runId, input.userId)
  if (!run) {
    throw new Error('Run not found')
  }
  // Self-heal contradictory states from historical pins: if phase is done but the run
  // isn’t complete and was merged by the customer, resume production verification.
  if (
    run.phase === 'done' &&
    run.status !== 'complete' &&
    run.mergedByCustomer &&
    run.items.some((i) => i.status === 'committed' || i.status === 'preview_verified')
  ) {
    run.phase = 'verify_production_next'
    run.status = 'running'
    run.prevContents = {
      ...run.prevContents,
      [PROD_DEPLOY_WAIT_STARTED_KEY]: input.deps.now?.() ?? new Date().toISOString(),
    }
    await store.saveRun(run, { caller: 'tick:self_heal_done_recovery' })
  }
  if (run.phase === 'done') {
    return { run: toPublic(run), advanced: false, detail: 'already done' }
  }

  const progressAtStart = applyProgressFingerprint(run)
  const now = input.deps.now?.() ?? new Date().toISOString()
  const findings = await loadFindingMap(run.items.map((i) => i.findingId))
  const { ops, creds } = input.deps
  let detail = 'noop'
  let advanced = false

  const noteFail = (opts: {
    stage: FixFailureStage
    reason: string
    findingId?: string | null
    topic?: string
    verdict?: string
    url?: string | null
    httpStatus?: number | null
    filePath?: string | null
    htmlSnippet?: string | null
  }) => {
    const f = opts.findingId ? findings.get(opts.findingId) : undefined
    recordFixFailureSafe({
      siteId: run!.siteId,
      runId: run!.id,
      findingId: opts.findingId ?? null,
      topic: opts.topic ?? f?.topicId ?? 'unknown',
      verdict: opts.verdict ?? f?.verdict ?? 'unknown',
      stage: opts.stage,
      reason: opts.reason,
      url: opts.url ?? f?.pageUrl ?? null,
      httpStatus: opts.httpStatus,
      filePath: opts.filePath ?? null,
      htmlSnippet: opts.htmlSnippet,
      userId: input.userId,
    })
  }

  const save = async (caller = 'tick') => {
    const current = run!
    current.status = deriveRunStatus(
      current.phase,
      current.items,
      current.errorDetail,
    )
    current.summary = computeSummary(current.items)
    run = await store.saveRun(current, { caller })
  }

  const finish = async (
    result: Pick<TickResult, 'advanced' | 'detail'>,
  ): Promise<TickResult> => {
    // Stall guard is apply_next only — wait_preview/verify legitimately poll
    // with no fingerprint change for many ticks.
    if (run!.phase === 'apply_next' || progressAtStart.startsWith('apply_next|')) {
      const endFp = applyProgressFingerprint(run!)
      if (endFp === progressAtStart && endFp.startsWith('apply_next|')) {
        const stall = recordNoProgressTick(run!.prevContents, endFp)
        if (stall.stalled) {
          try {
            Sentry.captureMessage(stall.reason, {
              level: 'error',
              tags: { fix_run: 'progress_stall' },
              extra: { runId: run!.id, fingerprint: endFp },
            })
          } catch {
            /* optional */
          }
          run!.phase = 'done'
          run!.status = 'failed'
          run!.errorDetail = stall.reason
          noteFail({ stage: 'stall', reason: stall.reason })
          await save('tick:stall_fail')
          return {
            run: toPublic(run!),
            advanced: true,
            detail: stall.reason,
          }
        }
        // Persist stall counter in summary._prevContents across invocations.
        await save('tick:stall_count')
      } else if (endFp !== progressAtStart) {
        clearProgressStall(run!.prevContents)
      }
    }
    if (result.advanced) {
      void import('@/lib/run-heartbeat/touch-progress').then(({ touchLastProgress }) =>
        touchLastProgress('fix', run!.id),
      )
    }
    return { run: toPublic(run!), ...result }
  }

  // ── create_branch ───────────────────────────────────────────────
  if (run.phase === 'create_branch') {
    if (!run.branchName) {
      run.branchName = `seoranko/fix-run-${Date.now().toString(36)}`
    }
    const branchName = run.branchName
    let created: Awaited<ReturnType<GithubOps['createBranch']>>
    try {
      created = await withFixRunPrGate(() =>
        ops.createBranch({
          creds,
          branchName,
        }),
      )
    } catch (err) {
      const msg = isCustomerWriteGateError(err)
        ? customerWriteGateUserMessage(err)
        : err instanceof Error
          ? err.message
          : 'create_branch failed'
      run.phase = 'done'
      run.status = 'failed'
      run.errorDetail = isCustomerWriteGateError(err)
        ? customerWriteGateUserMessage(err)
        : msg
      await save()
      return {
        run: toPublic(run),
        advanced: true,
        detail: `create_branch failed: ${run.errorDetail}`,
      }
    }
    if (!created.ok) {
      run.phase = 'done'
      run.status = 'failed'
      run.errorDetail = created.error
      await save()
      return {
        run: toPublic(run),
        advanced: true,
        detail: `create_branch failed: ${created.error}`,
      }
    }
    console.info('[fix-run] branch created', {
      runId: run.id,
      branchName: run.branchName,
    })
    run.phase = 'apply_next'
    run.status = 'running'
    advanced = true
    detail = 'branch created'
    await save()
    return finish({ advanced, detail })
  }

  // ── apply_next ──────────────────────────────────────────────────
  if (run.phase === 'apply_next') {
    const freshApply = await store.getRun(run.id, input.userId)
    if (freshApply) {
      run.items = mergeItemsForward(run.items, freshApply.items)
      run.itemCursor = Math.max(run.itemCursor, freshApply.itemCursor)
    }
    // Reclaim stranded applying rows so we never re-enter via status=applying.
    run.items = reclaimApplyingItems(run.items, run.itemCursor)

    const next = selectNextApplyItem(run.items, run.itemCursor)
    if (!next) {
      run.phase = nextPhaseAfterApply(run.items, run.itemCursor)
      advanced = true
      detail = 'no more items to apply'
      await save('tick:apply_done')
      return finish({ advanced, detail })
    }

    // Hard invariant: never touch an item behind the persisted cursor.
    if (next.position < run.itemCursor) {
      run.phase = 'done'
      run.status = 'failed'
      run.errorDetail = `apply_next selected position ${next.position} behind item_cursor ${run.itemCursor}`
      await save('tick:cursor_invariant')
      return finish({ advanced: true, detail: run.errorDetail })
    }

    if (next.status !== 'pending') {
      run.itemCursor = Math.max(run.itemCursor, next.position + 1)
      advanced = true
      detail = `apply skip — item ${next.findingId} already ${next.status}`
      await save('tick:apply_skip')
      return finish({ advanced, detail })
    }

    const finding = findings.get(next.findingId)
    if (!finding) {
      const idx = run.items.findIndex((i) => i.id === next.id)
      // Leave out of the run (noop) — not a failed apply.
      run.items[idx] = {
        ...next,
        status: 'noop',
        failureReason: 'Finding row missing — left out of run',
        updatedAt: now,
      }
      run.itemCursor = bumpItemCursorAfterApply(run.itemCursor, next, 'noop')
      console.info('[fix-run] apply skip', {
        runId: run.id,
        findingId: next.findingId,
        reason: 'finding missing',
      })
      advanced = true
      detail = `item ${next.findingId} left out: finding missing`
      await save()
      return finish({ advanced, detail })
    }

    // Re-check stored source before apply — never fail an item for missing path.
    if (!finding.sourcePath || !finding.sourceBlobSha) {
      const idx = run.items.findIndex((i) => i.id === next.id)
      const reason =
        finding.sourceUnresolvedReason ||
        'No stored source_path/source_blob_sha — left out of run'
      run.items[idx] = {
        ...next,
        status: 'noop',
        failureReason: reason,
        updatedAt: now,
      }
      run.itemCursor = bumpItemCursorAfterApply(run.itemCursor, next, 'noop')
      console.info('[fix-run] apply skip', {
        runId: run.id,
        findingId: next.findingId,
        reason,
      })
      advanced = true
      detail = `item ${next.findingId} left out: unresolved source`
      await save()
      return finish({ advanced, detail })
    }

    const path = resolveTransformPath(finding)
    if (!path || !run.branchName) {
      const idx = run.items.findIndex((i) => i.id === next.id)
      const reason = path
        ? 'Branch missing — left out of run'
        : 'Cannot resolve repo path for finding — left out of run'
      run.items[idx] = {
        ...next,
        status: 'noop',
        failureReason: reason,
        updatedAt: now,
      }
      run.itemCursor = bumpItemCursorAfterApply(run.itemCursor, next, 'noop')
      advanced = true
      detail = `item ${next.findingId} left out: path`
      await save()
      return finish({ advanced, detail })
    }

    const idx = run.items.findIndex((i) => i.id === next.id)
    // CAS: only one overlapping tick may claim a pending item.
    const claimed = await store.claimItemForApply(next.id, run.id)
    if (!claimed) {
      run.itemCursor = Math.max(run.itemCursor, next.position + 1)
      advanced = true
      detail = `apply skip — item ${next.findingId} already claimed`
      await save('tick:claim_miss')
      return finish({ advanced, detail })
    }
    run.items[idx] = { ...next, status: 'applying', updatedAt: now }
    await save('tick:applying')

    const read = await ops.readFile({
      creds,
      path,
      ref: run.branchName,
    })
    // Never create new static page files (shadows SPA routes on Vercel).
    if (!read.ok) {
      run.items[idx] = markItemFailed(run.items[idx]!, read.error, now)
      run.itemCursor = bumpItemCursorAfterApply(run.itemCursor, next, 'failed')
      noteFail({
        stage: 'apply',
        reason: read.error,
        findingId: next.findingId,
        filePath: path,
      })
      advanced = true
      detail = `item ${next.findingId} failed read: ${read.error}`
      await save()
      return finish({ advanced, detail })
    }

    const previousContent = read.content
    const applied = await applyRegisteredTransform({
      fileContent: previousContent,
      path,
      finding,
    })

    if (!applied.ok) {
      run.items[idx] = markItemFailed(run.items[idx]!, applied.error, now)
      run.itemCursor = bumpItemCursorAfterApply(run.itemCursor, next, 'failed')
      noteFail({
        stage: 'apply',
        reason: applied.error,
        findingId: next.findingId,
        filePath: path,
      })
      console.info('[fix-run] transform failed', {
        runId: run.id,
        findingId: next.findingId,
        error: applied.error,
      })
      advanced = true
      detail = `item ${next.findingId} transform failed`
      await save()
      return finish({ advanced, detail })
    }

    if (applied.noop || applied.updated === 0) {
      run.items[idx] = {
        ...run.items[idx]!,
        status: 'noop',
        path,
        failureReason: null,
        updatedAt: now,
      }
      run.itemCursor = bumpItemCursorAfterApply(run.itemCursor, next, 'noop')
      console.info('[fix-run] apply noop', {
        runId: run.id,
        findingId: next.findingId,
        path,
      })
      advanced = true
      detail = `item ${next.findingId} noop`
      await save()
      return finish({ advanced, detail })
    }

    // Pre-fix live evidence: the same postcondition the production verify will
    // assert, on the production URL, before anything is committed.
    {
      const beforeUrl =
        resolveVerifyUrl(finding, input.deps.siteOrigin) ||
        productionPageUrl(input.deps.siteOrigin, finding.pageUrl)
      try {
        const beforeFetch = await input.deps.fetchPage(beforeUrl)
        const beforeCheck = beforeFetch.ok
          ? await verifyBodyForFinding(
              finding,
              beforeFetch.body,
              beforeUrl,
              'production',
              fetch,
              null,
            )
          : { ok: false, detail: `pre-fix fetch failed (HTTP ${beforeFetch.status ?? 'n/a'})` }
        writeEvidence(
          run,
          OUTCOME_KEYS.before(next.id),
          buildLiveEvidence({
            url: beforeUrl,
            status: beforeFetch.status,
            body: beforeFetch.ok ? beforeFetch.body : null,
            postconditionMet: beforeCheck.ok,
            detail: beforeCheck.detail,
            fetchedAt: now,
          }),
        )
      } catch (err) {
        console.warn('[fix-run] pre-fix evidence fetch failed', {
          runId: run.id,
          flowId: next.id,
          url: beforeUrl,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    const commitBranch = run.branchName!
    let committed: Awaited<ReturnType<GithubOps['commitFile']>>
    try {
      committed = await withFixRunPrGate(() =>
        ops.commitFile({
          creds,
          path: applied.path,
          content: applied.newContent,
          branchName: commitBranch,
          message: `fix(seo): ${finding.topicId} ${finding.verdict} (${finding.id.slice(0, 8)})`,
        }),
      )
    } catch (err) {
      const failMsg = isCustomerWriteGateError(err)
        ? customerWriteGateUserMessage(err)
        : err instanceof Error
          ? err.message
          : 'commit failed'
      run.items[idx] = markItemFailed(run.items[idx]!, failMsg, now)
      run.itemCursor = bumpItemCursorAfterApply(run.itemCursor, next, 'failed')
      noteFail({
        stage: 'apply',
        reason: failMsg,
        findingId: next.findingId,
        filePath: path,
      })
      advanced = true
      detail = `item ${next.findingId} commit failed`
      await save()
      return finish({ advanced, detail })
    }

    if (!committed.ok) {
      // Transform failed at commit — nothing to revert on branch
      run.items[idx] = markItemFailed(run.items[idx]!, committed.error, now)
      run.itemCursor = bumpItemCursorAfterApply(run.itemCursor, next, 'failed')
      noteFail({
        stage: 'apply',
        reason: committed.error,
        findingId: next.findingId,
        filePath: path,
      })
      console.info('[fix-run] commit failed', {
        runId: run.id,
        findingId: next.findingId,
        error: committed.error,
      })
      advanced = true
      detail = `item ${next.findingId} commit failed`
      await save()
      return finish({ advanced, detail })
    }

    const afterCommit = await store.getRun(run.id, input.userId)
    if (afterCommit) {
      run.items = mergeItemsForward(run.items, afterCommit.items)
      run.itemCursor = Math.max(run.itemCursor, afterCommit.itemCursor)
    }
    const liveIdx = run.items.findIndex((i) => i.id === next.id)
    const liveItem = run.items[liveIdx]
    if (!liveItem || liveItem.status !== 'applying') {
      advanced = true
      detail = `item ${next.findingId} already ${liveItem?.status ?? 'gone'} after commit`
      await save()
      return finish({ advanced, detail })
    }

    run.items[liveIdx] = markItemCommitted(
      liveItem,
      committed.commitSha,
      applied.path,
      now,
    )
    run.itemCursor = bumpItemCursorAfterApply(
      run.itemCursor,
      next,
      'committed',
    )
    run.prevContents = {
      ...(run.prevContents || {}),
      [next.id]: previousContent,
    }

    console.info('[fix-run] committed', {
      runId: run.id,
      findingId: next.findingId,
      commitSha: committed.commitSha,
      path: applied.path,
    })
    advanced = true
    detail = `item ${next.findingId} committed`
    await save()
    return finish({ advanced, detail })
  }

  // ── ensure_pr ───────────────────────────────────────────────────
  if (run.phase === 'ensure_pr') {
    if (!run.branchName) {
      run.phase = 'done'
      run.status = 'failed'
      run.errorDetail = 'No branch for PR'
      await save()
      return finish({ advanced: true, detail: 'no branch' })
    }
    const anyCommit = run.items.some((i) => i.status === 'committed')
    if (!anyCommit) {
      run.phase = 'done'
      run.status = computeSummary(run.items).failed === run.items.length
        ? 'failed'
        : 'complete'
      detail = 'nothing to PR'
      await save()
      return finish({ advanced: true, detail })
    }
    const prBranch = run.branchName!
    const prRunId = run.id
    const prItems = run.items
    let pr: Awaited<ReturnType<GithubOps['ensurePullRequest']>>
    try {
      pr = await withFixRunPrGate(() =>
        ops.ensurePullRequest({
          creds,
          branchName: prBranch,
          title: `SEORANKO fix run: ${prItems.length} auto-fixable finding(s)`,
          body: [
            '## SEORANKO one-run Fix Agent',
            '',
            `Run \`${prRunId}\` — one branch, one PR, one commit per fix.`,
            '',
            'All edits are deterministic transforms. No model-generated code.',
            '',
            '### Items',
            ...prItems.map(
              (i) =>
                `- \`${i.findingId}\` — ${i.status}${i.commitSha ? ` (\`${i.commitSha.slice(0, 7)}\`)` : ''}${i.failureReason ? ` — ${i.failureReason}` : ''}`,
            ),
          ].join('\n'),
        }),
      )
    } catch (err) {
      const failMsg = isCustomerWriteGateError(err)
        ? customerWriteGateUserMessage(err)
        : err instanceof Error
          ? err.message
          : 'PR open failed'
      run.errorDetail = failMsg
      run.phase = 'done'
      run.status = 'failed'
      await save()
      return finish({ advanced: true, detail: failMsg })
    }
    if (!pr.ok) {
      run.errorDetail = pr.error
      run.phase = 'done'
      run.status = 'failed'
      await save()
      return finish({ advanced: true, detail: pr.error })
    }
    run.prNumber = pr.prNumber
    run.prUrl = pr.prUrl
    run.prOpenedAt = run.prOpenedAt ?? pr.openedAt ?? input.deps.now?.() ?? new Date().toISOString()
    run.phase = 'wait_preview'
    advanced = true
    detail = `PR #${pr.prNumber}`
    console.info('[fix-run] PR open', {
      runId: run.id,
      prNumber: pr.prNumber,
      prUrl: pr.prUrl,
    })
    await save()
    return finish({ advanced, detail })
  }

  // ── wait_preview ────────────────────────────────────────────────
  if (run.phase === 'wait_preview') {
    if (run.prNumber == null) {
      run.phase = 'done'
      run.status = 'failed'
      run.errorDetail = 'Missing PR number'
      await save()
      return finish({ advanced: true, detail: 'missing pr' })
    }

    // Customer may have merged/closed the PR manually — handle immediately.
    {
      const res = await maybeAdvanceOnPrState(run, input.deps, now)
      if (res.advanced) {
        advanced = true
        detail = res.detail || 'pr state change'
        await save()
        return finish({ advanced, detail })
      }
    }

    // Never keep a fixture/placeholder preview URL from a prior bad tick.
    if (isPlaceholderPreviewUrl(run.previewUrl)) {
      console.info('[fix-run] clearing placeholder preview_url', {
        runId: run.id,
        previewUrl: run.previewUrl,
      })
      run.previewUrl = null
    }

    // Reuse only when the cached preview was resolved for the next item's
    // commit SHA — never an earlier item's deployment on the same PR.
    const nextForPreview = itemsNeedingPreviewVerify(run.items)[0]
    const cachedSha = run.prevContents[PREVIEW_COMMIT_SHA_KEY] || ''
    if (
      run.previewUrl &&
      !isPlaceholderPreviewUrl(run.previewUrl) &&
      nextForPreview?.commitSha &&
      cachedSha &&
      cachedSha === nextForPreview.commitSha
    ) {
      run.phase = 'verify_preview_next'
      advanced = true
      detail = `preview already resolved for ${cachedSha.slice(0, 7)}`
      await save()
      return finish({ advanced, detail })
    }
    if (
      run.previewUrl &&
      nextForPreview?.commitSha &&
      cachedSha &&
      cachedSha !== nextForPreview.commitSha
    ) {
      console.info('[fix-run] clearing stale preview for new item commit', {
        runId: run.id,
        cachedSha: cachedSha.slice(0, 7),
        itemSha: nextForPreview.commitSha.slice(0, 7),
        previewUrl: run.previewUrl,
      })
      run.previewUrl = null
      const rest = { ...run.prevContents }
      delete rest[PREVIEW_COMMIT_SHA_KEY]
      run.prevContents = rest
    }

    if (!run.prevContents[PREVIEW_WAIT_STARTED_KEY]) {
      run.prevContents = {
        ...run.prevContents,
        [PREVIEW_WAIT_STARTED_KEY]: now,
      }
      // Persist timer only — avoid full item rewrite on every pending poll.
      await save()
    }

    if (!ops.waitForPreview) {
      run.phase = 'done'
      run.status = 'failed'
      run.errorDetail =
        'Preview resolution is not configured — cannot verify without a real deployment URL'
      await save()
      return {
        run: toPublic(run),
        advanced: true,
        detail: 'preview resolver missing',
      }
    }

    const shaForWait =
      itemsNeedingPreviewVerify(run.items)[0]?.commitSha || null
    const preview = await ops.waitForPreview({
      creds,
      prNumber: run.prNumber,
      branchName: run.branchName,
      commitSha: shaForWait,
    })
    if (!preview.ok) {
      const started = previewWaitStartedAt(run) ?? Date.parse(now)
      const elapsed = Date.now() - started
      console.info('[fix-run] preview wait pending', {
        runId: run.id,
        prNumber: run.prNumber,
        branchName: run.branchName,
        error: preview.error,
        elapsedMs: elapsed,
      })
      // Auth-wall / non-pending hard failures fail the run immediately.
      if (preview.pending === false) {
        run.phase = 'done'
        run.status = 'failed'
        run.errorDetail = preview.error
        await save()
        return {
          run: toPublic(run),
          advanced: true,
          detail: 'preview wait failed',
        }
      }
      if (elapsed >= PREVIEW_WAIT_TIMEOUT_MS) {
        run.phase = 'done'
        run.status = 'failed'
        run.errorDetail = `No preview URL within 15 minutes — missing signal: ${preview.error}`
        await save()
        return {
          run: toPublic(run),
          advanced: true,
          detail: 'preview wait timed out',
        }
      }
      // Stay on wait_preview for next tick (resumable). Do NOT save here —
      // a full saveRun rewrites every item from stale memory and can clobber
      // preview_verified written by a concurrent verify tick.
      detail = `preview wait: ${preview.error}`
      return finish({ advanced: false, detail })
    }
    if (isPlaceholderPreviewUrl(preview.previewUrl)) {
      run.phase = 'done'
      run.status = 'failed'
      run.errorDetail =
        'Preview resolver returned a placeholder host — refusing to verify'
      await save()
      return {
        run: toPublic(run),
        advanced: true,
        detail: 'placeholder preview refused',
      }
    }
    run.previewUrl = preview.previewUrl
    run.prevContents = {
      ...run.prevContents,
      [PREVIEW_COMMIT_SHA_KEY]: preview.sha || shaForWait || '',
    }
    run.phase = 'verify_preview_next'
    advanced = true
    detail = `preview ready for ${(preview.sha || shaForWait || '').slice(0, 7)}`
    await save()
    return finish({ advanced, detail })
  }

  // ── verify_preview_next ─────────────────────────────────────────
  if (run.phase === 'verify_preview_next') {
    // Re-check PR state in case the customer merged/closed while verifying.
    {
      const res = await maybeAdvanceOnPrState(run, input.deps, now)
      if (res.advanced) {
        advanced = true
        detail = res.detail || 'pr state change'
        await save()
        return finish({ advanced, detail })
      }
    }
    // Resume path: placeholder stored by older builds → re-enter wait_preview.
    if (isPlaceholderPreviewUrl(run.previewUrl)) {
      console.info('[fix-run] placeholder preview on verify — back to wait', {
        runId: run.id,
        previewUrl: run.previewUrl,
      })
      run.previewUrl = null
      run.prevContents = {
        ...run.prevContents,
        [PREVIEW_WAIT_STARTED_KEY]: now,
      }
      run.phase = 'wait_preview'
      advanced = true
      detail = 'cleared placeholder preview; waiting for real deploy'
      await save()
      return finish({ advanced, detail })
    }

    const next = itemsNeedingPreviewVerify(run.items)[0]
    if (!next) {
      run.phase = nextPhaseAfterPreviewVerify(run.items)
      advanced = true
      detail = 'preview verify queue empty'
      await save()
      return finish({ advanced, detail })
    }
    const finding = findings.get(next.findingId)
    if (!finding || !next.commitSha) {
      const idx = run.items.findIndex((i) => i.id === next.id)
      run.items[idx] = markItemFailed(
        next,
        'Missing finding or item commit SHA for preview verify',
        now,
      )
      await revertItemCommit(run, next.id, ops, creds)
      advanced = true
      detail = 'preview verify failed setup'
      await save()
      return finish({ advanced, detail })
    }

    // Always resolve a deployment for THIS item's commit — never reuse a
    // preview URL from an earlier item verified on the same PR.
    if (!ops.waitForPreview) {
      const idx = run.items.findIndex((i) => i.id === next.id)
      run.items[idx] = markItemFailed(
        next,
        'Preview resolution is not configured — cannot verify without a real deployment URL',
        now,
      )
      await revertItemCommit(run, next.id, ops, creds)
      advanced = true
      detail = 'preview resolver missing'
      await save()
      return finish({ advanced, detail })
    }
    const cachedSha = run.prevContents[PREVIEW_COMMIT_SHA_KEY] || ''
    let previewOrigin = run.previewUrl
    let previewSha = cachedSha
    if (
      !previewOrigin ||
      isPlaceholderPreviewUrl(previewOrigin) ||
      cachedSha !== next.commitSha
    ) {
      const preview = await ops.waitForPreview({
        creds,
        prNumber: run.prNumber!,
        branchName: run.branchName,
        commitSha: next.commitSha,
      })
      if (!preview.ok) {
        if (preview.pending !== false) {
          run.previewUrl = null
          const rest = { ...run.prevContents }
          delete rest[PREVIEW_COMMIT_SHA_KEY]
          run.prevContents = {
            ...rest,
            [PREVIEW_WAIT_STARTED_KEY]:
              run.prevContents[PREVIEW_WAIT_STARTED_KEY] || now,
          }
          run.phase = 'wait_preview'
          advanced = true
          detail = `waiting for preview deploy of ${next.commitSha.slice(0, 7)}: ${preview.error}`
          await save()
          return finish({ advanced, detail })
        }
        const idx = run.items.findIndex((i) => i.id === next.id)
        run.items[idx] = markItemFailed(next, preview.error, now)
        await revertItemCommit(run, next.id, ops, creds)
        advanced = true
        detail = `preview resolve failed ${next.findingId}`
        await save()
        return finish({ advanced, detail })
      }
      if (preview.sha && preview.sha !== next.commitSha) {
        const idx = run.items.findIndex((i) => i.id === next.id)
        const failReason = `Preview deployment SHA ${preview.sha.slice(0, 7)} does not match item commit ${next.commitSha.slice(0, 7)}`
        run.items[idx] = markItemFailed(next, failReason, now)
        await revertItemCommit(run, next.id, ops, creds)
        advanced = true
        detail = failReason
        await save()
        return finish({ advanced, detail })
      }
      previewOrigin = preview.previewUrl
      previewSha = preview.sha || next.commitSha
      run.previewUrl = previewOrigin
      run.prevContents = {
        ...run.prevContents,
        [PREVIEW_COMMIT_SHA_KEY]: previewSha,
      }
    }

    const url =
      resolveVerifyUrl(finding, previewOrigin) ||
      previewPageUrl(previewOrigin, finding.pageUrl)
    let body = ''
    let fetchOk = false
    let fetchStatus = 0
    let redirectFailure: FetchPageResult['redirectFailure']
    if (next.path && input.deps.fetchPage) {
      const fetched = await input.deps.fetchPage(url)
      fetchStatus = fetched.status
      fetchOk = fetched.ok && fetched.status >= 200 && fetched.status < 400
      body = fetched.body
      redirectFailure = fetched.redirectFailure
    }

    if (!fetchOk) {
      // Redirect loop / max-hops: fail this step cleanly with full chain evidence.
      // Do not throw; do not revert sibling commits (loop is often site config).
      if (
        redirectFailure &&
        (redirectFailure.kind === 'redirect-loop' ||
          redirectFailure.kind === 'max-hops' ||
          redirectFailure.kind === 'missing-location')
      ) {
        const idx = run.items.findIndex((i) => i.id === next.id)
        run.items[idx] = markItemFailed(next, redirectFailure.detail, now)
        noteFail({
          stage: 'preview_verify',
          reason: redirectFailure.detail,
          findingId: next.findingId,
          url,
          httpStatus: fetchStatus,
          filePath: next.path,
          htmlSnippet: JSON.stringify({
            kind: redirectFailure.kind,
            chain: redirectFailure.chain,
          }),
        })
        advanced = true
        detail = `preview ${redirectFailure.kind} ${next.findingId}`
        await save()
        return finish({ advanced, detail })
      }

      const protectedPreview =
        fetchStatus === 401 ||
        fetchStatus === 403 ||
        fetchStatus === 310 ||
        fetchStatus === 0
      const failReason = protectedPreview
        ? 'Your preview is protected by a login; turn off Vercel Authentication for previews'
        : `Preview re-fetch failed for ${url}`
      // SSO / protection: do NOT revert — leave PR for human review.
      if (protectedPreview) {
        run.autoMergeBlockedReason = failReason
        run.phase = 'await_approval'
        run.status = 'awaiting_approval'
        noteFail({
          stage: 'preview_verify',
          reason: failReason,
          findingId: next.findingId,
          url,
          httpStatus: fetchStatus,
          filePath: next.path,
          htmlSnippet: body.slice(0, 4000),
        })
        advanced = true
        detail = `preview protected — await approval ${next.findingId}`
        await save()
        return finish({ advanced, detail })
      }
      const idx = run.items.findIndex((i) => i.id === next.id)
      run.items[idx] = markItemFailed(next, failReason, now)
      noteFail({
        stage: 'preview_verify',
        reason: failReason,
        findingId: next.findingId,
        url,
        httpStatus: fetchStatus,
        filePath: next.path,
        htmlSnippet: body.slice(0, 4000),
      })
      await revertItemCommit(run, next.id, ops, creds)
      console.info('[fix-run] preview verify failed', {
        runId: run.id,
        findingId: next.findingId,
        url,
        deploymentSha: previewSha,
      })
      advanced = true
      detail = `preview fetch failed ${next.findingId}`
      await save()
      return finish({ advanced, detail })
    }

    // Verifier secondary fetches (e.g. topic-49 <img> bytes) must use binary-safe
    // fetch — never fetchPage, which decodes via res.text() and corrupts JPEGs.
    const verified = await verifyBodyForFinding(
      finding,
      body,
      url,
      'preview',
      fetch,
      previewSha,
    )
    const idx = run.items.findIndex((i) => i.id === next.id)
    if (!verified.ok) {
      run.items[idx] = markItemFailed(next, verified.detail, now)
      noteFail({
        stage: 'preview_verify',
        reason: verified.detail,
        findingId: next.findingId,
        url,
        filePath: next.path,
        htmlSnippet: body.slice(0, 4000),
      })
      await revertItemCommit(run, next.id, ops, creds)
      advanced = true
      detail = `preview verify failed ${next.findingId}`
      await save()
      return finish({ advanced, detail })
    }

    run.items[idx] = {
      ...next,
      status: 'preview_verified',
      previewVerifiedAt: now,
      failureReason: null,
      updatedAt: now,
    }
    console.info('[fix-run] preview verified', {
      runId: run.id,
      findingId: next.findingId,
      url,
    })
    advanced = true
    detail = `preview verified ${next.findingId}`
    await save()
    return finish({ advanced, detail })
  }

  // ── await_approval ──────────────────────────────────────────────
  if (run.phase === 'await_approval') {
    // Owner may have merged/closed via GitHub UI.
    {
      const res = await maybeAdvanceOnPrState(run, input.deps, now)
      if (res.advanced) {
        advanced = true
        detail = res.detail || 'pr state change'
        await save()
        return finish({ advanced, detail })
      }
    }
    const auto = await resolveSiteAutoMergeEnabled({
      userId: input.userId,
      siteId: run.siteId,
      override: input.deps.autoMergeEnabledOverride,
    })

    let gatesPass = false
    let gateReason = ''
    if (auto.enabled) {
      // Existing gates: every remaining item auto-fixable + single-file blast
      // radius across the whole PR (multi-file fails → require human approve).
      const paths = [
        ...new Set(
          run.items
            .filter((i) => i.status === 'preview_verified' && i.path)
            .map((i) => i.path!),
        ),
      ]
      const blast = assessSingleFileBlastRadius(paths)
      const verdictOk = run.items
        .filter((i) => i.status === 'preview_verified')
        .every((i) => {
          const f = findings.get(i.findingId)
          if (!f) return false
          return evaluateAutoMergeVerdictGate(f).allowed
        })
      gatesPass = blast.ok && verdictOk
      gateReason = !blast.ok
        ? blast.reason
        : !verdictOk
          ? 'One or more items failed verdict auto-merge gate'
          : ''
      run.autoMergeAttempted = true
      run.autoMergeBlockedReason = gatesPass ? null : gateReason
    }

    const decision = canMergeRun({
      approvedAt: run.approvedAt,
      autoMergeEnabled: auto.enabled,
      autoMergeGatesPass: gatesPass,
      allPreviewVerified: allRemainingPreviewVerified(run.items),
    })

    if (decision.allowed) {
      run.phase = 'merge'
      run.status = 'merging'
      advanced = true
      detail = decision.reason
      await save()
      return finish({ advanced, detail })
    }

    run.status = 'awaiting_approval'
    detail = decision.reason
    await save()
    return finish({ advanced: false, detail })
  }

  // ── merge ───────────────────────────────────────────────────────
  if (run.phase === 'merge') {
    // If already merged by customer, skip merge and proceed to production verify.
    {
      const res = await maybeAdvanceOnPrState(run, input.deps, now)
      if (res.advanced) {
        advanced = true
        detail = res.detail || 'pr state change'
        await save()
        return finish({ advanced, detail })
      }
    }
    if (run.prNumber == null) {
      run.phase = 'done'
      run.status = 'failed'
      run.errorDetail = 'Cannot merge without PR'
      await save()
      return finish({ advanced: true, detail: 'no pr' })
    }
    const allowed =
      !!run.approvedAt ||
      (run.autoMergeAttempted && !run.autoMergeBlockedReason)
    if (!allowed) {
      run.phase = 'await_approval'
      run.status = 'awaiting_approval'
      detail = 'merge blocked — approval required'
      await save()
      return finish({ advanced: true, detail })
    }

    const mergePrNumber = run.prNumber!
    let merged: Awaited<ReturnType<GithubOps['mergePullRequest']>>
    try {
      merged = await withFixRunMergeGate(() =>
        ops.mergePullRequest({
          creds,
          prNumber: mergePrNumber,
        }),
      )
    } catch (err) {
      const failMsg = isCustomerWriteGateError(err)
        ? customerWriteGateUserMessage(err)
        : err instanceof Error
          ? err.message
          : 'merge failed'
      run.errorDetail = failMsg
      run.phase = 'await_approval'
      run.status = 'awaiting_approval'
      detail = `merge failed: ${failMsg}`
      await save()
      return finish({ advanced: true, detail })
    }
    if (!merged.ok) {
      run.errorDetail = merged.error
      run.phase = 'await_approval'
      run.status = 'awaiting_approval'
      detail = `merge failed: ${merged.error}`
      await save()
      return finish({ advanced: true, detail })
    }
    run.mergeSha = merged.mergeSha
    run.mergedAt = input.deps.now?.() ?? new Date().toISOString()
    run.phase = 'verify_production_next'
    advanced = true
    detail = `merged ${merged.mergeSha}`
    await save()
    return finish({ advanced, detail })
  }

  // ── verify_production_next ──────────────────────────────────────
  if (run.phase === 'verify_production_next') {
    // Normal path: verify items that were preview-verified.
    const previewVerifiedQueue = itemsNeedingProductionVerify(run.items)
    // Recovery path: if the PR was merged by the customer before preview verify
    // (older builds), treat committed items as production-ready once the merge
    // deploy is READY — this lets us generate Fix Receipts for already-live fixes.
    const committedQueue =
      run.mergedByCustomer
        ? run.items
            .filter((i) => i.status === 'committed')
            .sort((a, b) => a.position - b.position)
        : []
    const next = (previewVerifiedQueue[0] ?? committedQueue[0]) as
      | typeof previewVerifiedQueue[number]
      | undefined
    if (!next) {
      run.phase = 'recrawl'
      advanced = true
      detail = 'production queue empty'
      await save()
      return finish({ advanced, detail })
    }

    // Gate: do not verify any item until production deploy for mergeSha is READY.
    if (run.prevContents[PROD_DEPLOY_READY_KEY] !== '1') {
      if (!run.mergeSha) {
        run.phase = 'done'
        run.status = 'failed'
        run.errorDetail = 'Missing merge SHA — cannot wait for production deploy'
        await save()
        return finish({ advanced: true, detail: 'missing merge sha' })
      }
      if (!run.prevContents[PROD_DEPLOY_WAIT_STARTED_KEY]) {
        run.prevContents = {
          ...run.prevContents,
          [PROD_DEPLOY_WAIT_STARTED_KEY]: now,
        }
      }
      const waitForProd = ops.waitForProductionDeploy
      const canPollDeploy = typeof waitForProd === 'function'
      // The deployment_status webhook for this exact merge SHA may already
      // have recorded the Production deployment (even while a tick held the
      // lease) — that is a READY signal with its id.
      const fromWebhook =
        run.productionDeployment && run.productionDeployment.sha === run.mergeSha
          ? run.productionDeployment
          : null
      const prod = fromWebhook
        ? ({
            ok: true,
            detail: `Production deployment ${fromWebhook.id} ready for ${run.mergeSha.slice(0, 7)} (deployment_status webhook)`,
            deploymentId: fromWebhook.id,
          } as const)
        : canPollDeploy
          ? await waitForProd({
              creds,
              mergeSha: run.mergeSha,
            })
          : ({ ok: false, pending: true, error: 'waitForProductionDeploy unavailable' } as const)
      const startedRaw = run.prevContents[PROD_DEPLOY_WAIT_STARTED_KEY]
      const startedMs = startedRaw ? Date.parse(startedRaw) : Date.parse(now)
      const elapsed = Date.now() - (Number.isFinite(startedMs) ? startedMs : Date.parse(now))
      if (!prod.ok) {
        console.info('[fix-run] production deploy wait pending', {
          runId: run.id,
          mergeSha: run.mergeSha,
          error: prod.error,
          elapsedMs: elapsed,
        })
        // If polling is available and we received a hard failure, fail early.
        if (canPollDeploy && prod.pending === false) {
          run.phase = 'done'
          run.status = 'failed'
          run.errorDetail = prod.error
          await save()
          return {
            run: toPublic(run),
            advanced: true,
            detail: 'production deploy wait failed',
          }
        }
        // Fallback: for customer-merged runs where we cannot confirm readiness
        // (missing/forbidden GitHub access) assume READY after the same timeout
        // bound, or earlier if mergedAt is older than the bound.
        const mergedAtMs = run.mergedAt ? Date.parse(run.mergedAt) : NaN
        const sinceMerge = Number.isFinite(mergedAtMs) ? Date.now() - mergedAtMs : NaN
        const assumeReady =
          (!canPollDeploy || prod.pending !== false) &&
          (elapsed >= PROD_DEPLOY_WAIT_TIMEOUT_MS ||
            (Number.isFinite(sinceMerge) && sinceMerge >= PROD_DEPLOY_WAIT_TIMEOUT_MS))
        if (assumeReady && run.mergedByCustomer) {
          run.prevContents = {
            ...run.prevContents,
            [PROD_DEPLOY_READY_KEY]: '1',
          }
          console.info('[fix-run] production deploy assumed ready by timeout', {
            runId: run.id,
            mergeSha: run.mergeSha,
            elapsedMs: elapsed,
            sinceMergeMs: Number.isFinite(sinceMerge) ? sinceMerge : undefined,
            error: prod.error,
          })
          await save()
          // Fall through and verify the first item in this same tick.
        } else {
          if (elapsed >= PROD_DEPLOY_WAIT_TIMEOUT_MS && canPollDeploy) {
            run.phase = 'done'
            run.status = 'failed'
            run.errorDetail = `No production deployment READY for merge ${run.mergeSha.slice(0, 7)} within 15 minutes — missing signal: ${prod.error}`
            await save()
            return {
              run: toPublic(run),
              advanced: true,
              detail: 'production deploy wait timed out',
            }
          }
          await save()
          return {
            run: toPublic(run),
            advanced: false,
            detail: `production deploy wait: ${prod.error}`,
          }
        }
      }
      run.prevContents = {
        ...run.prevContents,
        [PROD_DEPLOY_READY_KEY]: '1',
        [PROD_DEPLOY_READY_AT_KEY]: now,
        ...(prod.ok && prod.deploymentId
          ? { [OUTCOME_KEYS.productionDeploymentId]: prod.deploymentId }
          : {}),
      }
      const readyDetail =
        canPollDeploy && prod.ok ? prod.detail : 'assumed READY by timeout'
      console.info('[fix-run] production deploy ready', {
        runId: run.id,
        mergeSha: run.mergeSha,
        detail: readyDetail,
      })
      await save()
      // Fall through and verify the first item in this same tick.
    }

    const finding = findings.get(next.findingId)
    if (!finding) {
      const idx = run.items.findIndex((i) => i.id === next.id)
      run.items[idx] = markItemFailed(next, 'Finding missing at prod verify', now)
      advanced = true
      await save()
      return finish({ advanced, detail: 'finding missing' })
    }

    const url =
      resolveVerifyUrl(finding, input.deps.siteOrigin) ||
      productionPageUrl(input.deps.siteOrigin, finding.pageUrl)
    const fetched = await input.deps.fetchPage(url)
    if (!fetched.ok && withinLivePropagationGrace(run.prevContents, now)) {
      console.info('[fix-run] production re-fetch failed right after READY — retrying', {
        runId: run.id,
        findingId: next.findingId,
        url,
        status: fetched.status,
      })
      await save()
      return finish({ advanced: false, detail: `prod fetch retry ${next.findingId}` })
    }
    if (!fetched.ok) {
      const idx = run.items.findIndex((i) => i.id === next.id)
      const prodFail = fetched.redirectFailure
        ? fetched.redirectFailure.detail
        : `Production re-fetch failed for ${url}`
      const evidenceSnippet = fetched.redirectFailure
        ? JSON.stringify({
            kind: fetched.redirectFailure.kind,
            chain: fetched.redirectFailure.chain,
          })
        : fetched.body?.slice(0, 4000)
      run.items[idx] = markItemFailed(next, prodFail, now)
      noteFail({
        stage: 'production_verify',
        reason: prodFail,
        findingId: next.findingId,
        url,
        httpStatus: fetched.status,
        filePath: next.path,
        htmlSnippet: evidenceSnippet,
      })
      advanced = true
      detail = fetched.redirectFailure
        ? `prod ${fetched.redirectFailure.kind} ${next.findingId}`
        : `prod fetch failed ${next.findingId}`
      await save()
      return finish({ advanced, detail })
    }

    // Same as preview: image/header probes need raw bytes, not fetchPage text.
    const verified = await verifyBodyForFinding(
      finding,
      fetched.body,
      url,
      'production',
      fetch,
      run.mergeSha,
    )
    const idx = run.items.findIndex((i) => i.id === next.id)
    writeEvidence(
      run,
      OUTCOME_KEYS.after(next.id),
      buildLiveEvidence({
        url,
        status: fetched.status,
        body: fetched.body,
        postconditionMet: verified.ok,
        detail: verified.detail,
        fetchedAt: now,
      }),
    )
    if (!verified.ok && withinLivePropagationGrace(run.prevContents, now)) {
      // The alias may still serve the previous build right after READY.
      console.info('[fix-run] production verify not yet live — retrying after propagation', {
        runId: run.id,
        findingId: next.findingId,
        url,
        detail: verified.detail,
      })
      await save()
      return finish({ advanced: false, detail: `prod not yet live ${next.findingId}; retry` })
    }
    if (!verified.ok) {
      console.warn('[fix-run] production verify failed', {
        runId: run.id,
        flowId: next.id,
        findingId: next.findingId,
        url,
        detail: verified.detail,
      })
      run.items[idx] = markItemFailed(next, verified.detail, now)
      noteFail({
        stage: 'production_verify',
        reason: verified.detail,
        findingId: next.findingId,
        url,
        filePath: next.path,
        htmlSnippet: fetched.body?.slice(0, 4000),
      })
      advanced = true
      detail = `prod verify failed ${next.findingId}`
      await save()
      return finish({ advanced, detail })
    }

    run.items[idx] = {
      ...next,
      status: 'verified_live',
      productionVerifiedAt: now,
      failureReason: null,
      updatedAt: now,
    }

    await getFindingsStore().recordSeorankoFix({
      findingId: next.findingId,
      fixedAt: now,
      verificationAt: now,
      postFixStatus: 'verified',
    })

    console.info('[fix-run] production verified', {
      runId: run.id,
      findingId: next.findingId,
      url,
    })
    advanced = true
    detail = `prod verified ${next.findingId}`
    await save()
    return finish({ advanced, detail })
  }

  // ── recrawl ─────────────────────────────────────────────────────
  // Start one crawl run, then confirm on later ticks (heartbeat-driven) that
  // it completed and did not re-observe the fixed findings.
  if (run.phase === 'recrawl') {
    const recrawlOps = input.deps.recrawl ?? createDefaultRecrawlOps()
    const fixedIds = run.items
      .filter((i) => i.status === 'verified_live' || i.status === 'production_verified')
      .map((i) => i.findingId)
    const finishRecrawl = async (result: RecrawlResult) => {
      run!.prevContents = {
        ...run!.prevContents,
        [OUTCOME_KEYS.recrawlResult]: JSON.stringify(result),
      }
      console.info('[fix-run] recrawl result', {
        runId: run!.id,
        crawlRunId: result.crawlRunId,
        crawlStatus: result.crawlStatus,
        findingObserved: result.findingObserved,
      })
      run!.phase = 'done'
      run!.status = 'complete'
      run!.summary = computeSummary(run!.items)
      await save('tick:recrawl_done')
      return finish({ advanced: true, detail: `recrawl ${result.crawlStatus}; done` })
    }

    if (fixedIds.length === 0) {
      return finishRecrawl({
        crawlRunId: null,
        crawlStatus: 'skipped_nothing_verified',
        findingObserved: {},
        finishedAt: now,
        detail: 'No item reached production verification — recrawl not started',
      })
    }

    const crawlRunId = run.prevContents[OUTCOME_KEYS.recrawlRunId]
    if (!crawlRunId) {
      try {
        const started = await recrawlOps.start({
          siteId: run.siteId,
          userId: run.userId,
          origin: input.deps.siteOrigin,
        })
        run.prevContents = {
          ...run.prevContents,
          [OUTCOME_KEYS.recrawlRunId]: started,
          [OUTCOME_KEYS.recrawlStartedAt]: now,
        }
        console.info('[fix-run] recrawl started', { runId: run.id, crawlRunId: started })
        await save('tick:recrawl_started')
        return finish({ advanced: true, detail: `recrawl started ${started}` })
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        console.error('[fix-run] recrawl start failed', { runId: run.id, error: msg })
        return finishRecrawl({
          crawlRunId: null,
          crawlStatus: 'start_failed',
          findingObserved: {},
          finishedAt: now,
          detail: msg,
        })
      }
    }

    const st = await recrawlOps.status(crawlRunId)
    if (!st.terminal) {
      const startedMs = Date.parse(run.prevContents[OUTCOME_KEYS.recrawlStartedAt] || now)
      if (Date.now() - startedMs >= RECRAWL_TIMEOUT_MS) {
        return finishRecrawl({
          crawlRunId,
          crawlStatus: 'timeout',
          findingObserved: {},
          finishedAt: null,
          detail: `Recrawl still ${st.status} after ${RECRAWL_TIMEOUT_MS / 3_600_000} h`,
        })
      }
      return finish({ advanced: false, detail: `recrawl ${crawlRunId} ${st.status}` })
    }

    const findingObserved: Record<string, boolean> = {}
    const sourceCheck: NonNullable<RecrawlResult['sourceCheck']> = {}
    for (const fid of fixedIds) {
      findingObserved[fid] = await recrawlOps.observed(fid, crawlRunId)
      sourceCheck[fid] = await recrawlOps.sourceCheck(fid, crawlRunId, st.status)
    }
    // Per finding: absent from the recrawl AND its evidence source re-read.
    // A partial crawl (some other URL failed) still confirms those findings.
    const confirmable = st.status === 'complete' || st.status === 'partial'
    const confirmedN = fixedIds.filter(
      (fid) => findingObserved[fid] === false && sourceCheck[fid].refetched,
    ).length
    return finishRecrawl({
      crawlRunId,
      crawlStatus: st.status,
      findingObserved,
      sourceCheck,
      finishedAt: st.finishedAt,
      detail: confirmable
        ? `${confirmedN}/${fixedIds.length} fixed findings absent from the recrawl with their page/robots/sitemap re-read (crawl ${st.status})`
        : `Recrawl ended ${st.status} — fix not confirmed by crawl`,
    })
  }

  return finish({ advanced: false, detail: 'unknown phase' })
}

async function revertItemCommit(
  run: FixRun,
  itemId: string,
  ops: GithubOps,
  creds: GithubPrCreds,
): Promise<void> {
  const item = run.items.find((i) => i.id === itemId)
  if (!item?.path || !item.commitSha || !run.branchName) return
  const previousContent = run.prevContents?.[itemId]
  if (!previousContent) {
    console.info('[fix-run] revert skipped — no previous content', {
      runId: run.id,
      findingId: item.findingId,
    })
    recordFixFailureSafe({
      siteId: run.siteId,
      runId: run.id,
      findingId: item.findingId,
      topic: 'unknown',
      verdict: 'unknown',
      stage: 'revert',
      reason: 'revert skipped — no previous content',
      filePath: item.path,
    })
    return
  }
  const revertPath = item.path
  const revertBranch = run.branchName
  let reverted: Awaited<ReturnType<GithubOps['revertFileCommit']>>
  try {
    reverted = await withFixRunPrGate(() =>
      ops.revertFileCommit({
        creds,
        path: revertPath,
        branchName: revertBranch,
        previousContent,
        message: `revert: undo failed fix for ${item.findingId.slice(0, 8)}`,
      }),
    )
  } catch (err) {
    const errMsg = isCustomerWriteGateError(err)
      ? customerWriteGateUserMessage(err)
      : err instanceof Error
        ? err.message
        : 'revert failed'
    console.info('[fix-run] reverted commit', {
      runId: run.id,
      findingId: item.findingId,
      ok: false,
      error: errMsg,
    })
    recordFixFailureSafe({
      siteId: run.siteId,
      runId: run.id,
      findingId: item.findingId,
      topic: 'unknown',
      verdict: 'unknown',
      stage: 'revert',
      reason: errMsg,
      filePath: revertPath,
    })
    return
  }
  if (!reverted.ok) {
    recordFixFailureSafe({
      siteId: run.siteId,
      runId: run.id,
      findingId: item.findingId,
      topic: 'unknown',
      verdict: 'unknown',
      stage: 'revert',
      reason: reverted.error,
      filePath: revertPath,
    })
  }
  console.info('[fix-run] reverted commit', {
    runId: run.id,
    findingId: item.findingId,
    ok: reverted.ok,
    error: reverted.ok ? undefined : reverted.error,
  })
}

export async function approveFixRun(input: {
  runId: string
  userId: string
}): Promise<FixRunPublicState> {
  const store = getFixRunStore()
  const run = await store.getRun(input.runId, input.userId)
  if (!run) throw new Error('Run not found')
  if (!allRemainingPreviewVerified(run.items)) {
    throw new Error('Cannot approve — not all remaining items are preview-verified')
  }
  if (run.phase !== 'await_approval' && run.status !== 'awaiting_approval') {
    throw new Error(`Cannot approve in phase ${run.phase}`)
  }
  run.approvedAt = new Date().toISOString()
  run.phase = 'merge'
  run.status = 'merging'
  const saved = await store.saveRun(run)
  return toPublic(saved)
}

export function defaultTickDeps(partial: Partial<TickDeps> & {
  creds: GithubPrCreds
  siteOrigin: string
}): TickDeps {
  return {
    ops: partial.ops || createLiveGithubOps(),
    creds: partial.creds,
    siteOrigin: partial.siteOrigin,
    fetchPage:
      partial.fetchPage ||
      (async (url) => {
        // Never redirect:'follow' — loops throw TypeError (Sentry on fix-site
        // after autodun #60 /privacy ↔ /privacy/). Manual hops + loop detect.
        // Also covers Vercel SSO bypass via FIX_RUN_VERCEL_PROTECTION_BYPASS.
        const { fetchPreviewPage } = await import('./fetch-preview-page')
        const bypass =
          process.env.FIX_RUN_VERCEL_PROTECTION_BYPASS?.trim() ||
          process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim()
        return fetchPreviewPage(url, { bypass })
      }),
    autoMergeEnabledOverride: partial.autoMergeEnabledOverride ?? null,
    deadlineMs: partial.deadlineMs,
    recrawl: partial.recrawl,
    now: partial.now,
  }
}

/** True while a failed live check may still be the previous build being served. */
export function withinLivePropagationGrace(
  prevContents: Record<string, string>,
  nowIso: string,
): boolean {
  const readyAt = Date.parse(prevContents[PROD_DEPLOY_READY_AT_KEY] || '')
  const now = Date.parse(nowIso)
  if (!Number.isFinite(readyAt) || !Number.isFinite(now)) return false
  return now - readyAt < PROD_LIVE_PROPAGATION_GRACE_MS
}
