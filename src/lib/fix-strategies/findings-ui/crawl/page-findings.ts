/**
 * Per-page findings are published the moment the last page is checked —
 * before any site-wide (post-crawl) check runs — so a post-crawl check that
 * fails or stalls can never hide them (run 0f13283c, 24 Dec: 167/167 pages
 * checked, then topic_21 stalled and the run showed "Failed" with 0 findings).
 */
import { mergeToolLimitationNotes } from './not-measured'
import { POST_CRAWL_PHASE_IDS, type CrawlRunRecord, type PostCrawlError } from './constants'
import { COMPLETE_WITH_ERRORS, allPagesReached, postCrawlCheckLabel, skippedCheckLine } from './crawl-progress-ui'
import { rollupAndClassify } from './run-detectors'
import { finishRunStorage } from './run-storage'
import type { FindingsStore } from './store'

export async function publishPageFindings(
  store: FindingsStore,
  run: Pick<CrawlRunRecord, 'id' | 'siteId' | 'detectOrigin' | 'userId'>,
): Promise<{ findings: number }> {
  const allEmits = await store.listRunEmits(run.id)
  const { findings, internalEvidence, coverageNotes: notMeasured } = rollupAndClassify(allEmits, { runId: run.id })
  await store.clearRunEvidence(run.id)
  await store.upsertFindings({
    siteId: run.siteId,
    detectOrigin: run.detectOrigin,
    userId: run.userId,
    runId: run.id,
    findings,
    internalEvidence,
  })
  const current = await store.getRun(run.id)
  await store.updateRun(run.id, {
    pageFindingsPublishedAt: new Date().toISOString(),
    coverageNotes: mergeToolLimitationNotes(current?.coverageNotes ?? [], notMeasured),
  })
  console.info('[crawl-publish] page findings published', { runId: run.id, findings: findings.length })
  return { findings: findings.length }
}

/** "Complete with errors: <check> didn't finish: …; <check> didn't run: …". */
export function completeWithErrorsReason(errors: PostCrawlError[], extra?: string | null): string {
  const seen = new Set<string>()
  const lines: string[] = []
  for (const e of errors) {
    if (seen.has(e.phase)) continue
    seen.add(e.phase)
    lines.push(
      /^not run/.test(e.reason)
        ? `${postCrawlCheckLabel(e.phase)} didn't run: results for it aren't included`
        : skippedCheckLine(e.phase),
    )
  }
  return `${COMPLETE_WITH_ERRORS}: ${lines.join('; ')}${extra ? `; ${extra}` : ''}`
}

/** The site-wide checks from `phase` onward that a stopped run never ran. */
export function checksNotRunFrom(
  phase: string | null,
  existing: PostCrawlError[],
  why: string,
): PostCrawlError[] {
  const ids = POST_CRAWL_PHASE_IDS as readonly string[]
  const start = phase == null ? 0 : ids.indexOf(phase)
  if (start < 0) return existing
  const at = new Date().toISOString()
  const out = [...existing]
  const have = new Set(existing.map((e) => e.phase))
  ids.slice(start).forEach((p, i) => {
    if (p === 'rollup' || p === 'resolve_sources' || have.has(p)) return
    out.push({ phase: p, reason: i === 0 ? why : `not run (the run stopped at ${postCrawlCheckLabel(phase!)})`, at })
  })
  return out
}

/**
 * Heartbeat sweep: a run marked failed although its pages were checked
 * (watchdog, killed ticks, operator stop) gets its page findings published
 * and becomes "Complete with errors", listing the checks that didn't run.
 * Only the latest run of its site/origin, within 7 days; one per call.
 */
export async function recoverFailedRunsWithCheckedPages(
  store: FindingsStore,
  opts: { limit?: number } = {},
): Promise<string[]> {
  const recovered: string[] = []
  const candidates = await store.listRecoverableFailedRuns(opts.limit ?? 1)
  for (const run of candidates) {
    const scope = run.siteId
      ? { siteId: run.siteId }
      : { userId: run.userId, detectOrigin: run.detectOrigin ?? run.origin }
    // Pages not all reached → it stays partial coverage / failed, not this.
    if (!allPagesReached(run)) continue
    const { latest } = await store.latestRunsForAudit(scope)
    if (latest?.id !== run.id) continue
    if (!run.pageFindingsPublishedAt) await publishPageFindings(store, run)
    const errors = checksNotRunFrom(
      run.postCrawlPhase,
      run.postCrawlErrors ?? [],
      `stopped: ${run.errorDetail ?? 'the run was stopped'}`.slice(0, 300),
    )
    await store.updateRun(run.id, {
      status: 'partial',
      progressPhase: 'partial',
      isPartial: true,
      postCrawlErrors: errors,
      partialReason: completeWithErrorsReason(errors),
      pageFindingsPublishedAt: run.pageFindingsPublishedAt ?? new Date().toISOString(),
    })
    await finishRunStorage(store, run.id)
    console.info('[crawl-recover] failed run with checked pages → Complete with errors', {
      runId: run.id,
      checksNotRun: errors.length,
    })
    recovered.push(run.id)
  }
  return recovered
}
