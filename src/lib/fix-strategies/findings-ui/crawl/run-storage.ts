/**
 * End-of-run storage step (Supabase FREE plan: 500 MB). Page HTML is working
 * data for post-crawl checks only: once a run is finished it is cleared. The
 * platform fingerprint the Sites page needs is kept on the run row first.
 * Kept: raw_body_sha256, rendered hash, status, render mode, and the finding
 * evidence snippets (separate table).
 */
import { detectPlatformFromHtml } from '@/lib/site-fix-status'
import { aggregateInternalEmits } from './emit-compaction'
import type { FindingsStore } from './store'

export async function finishRunStorage(
  store: FindingsStore,
  runId: string,
): Promise<{
  platform: string | null
  bodiesCleared: number
  internalEmitsBefore: number
  internalEmitsAfter: number
  linkEdgesDeleted: number
}> {
  // Three independent jobs, run together (28 Dec: 2.4 s in a row).
  // Platform fingerprint must be read before page HTML is cleared.
  const platformThenClear = (async () => {
    let platform: string | null = null
    try {
      const run = await store.getRun(runId)
      const jobs = (await store.listJobSummariesForRun(runId)).filter((j) => j.status === 'crawled')
      if (run && jobs.length > 0) {
        const origin = run.origin.replace(/\/$/, '')
        // Homepage first (carries the theme / generator fingerprint), else any page.
        const ordered = [...jobs].sort((a, b) => {
          const ah = (a.finalUrl || a.url).replace(/\/$/, '') === origin ? 0 : 1
          const bh = (b.finalUrl || b.url).replace(/\/$/, '') === origin ? 0 : 1
          return ah - bh
        })
        const sample = ordered.slice(0, 3).map((j) => j.id)
        const digests = await store.listJobDigests(runId, sample)
        const without = sample.filter((id) => !digests.has(id))
        const bodies = without.length ? await store.listJobBodies(runId, without) : new Map<string, string | null>()
        for (const id of sample) {
          const p = digests.get(id)?.platform ?? detectPlatformFromHtml(bodies.get(id) ?? '')
          if (p) {
            platform = p
            break
          }
        }
        if (platform) await store.updateRun(runId, { detectedPlatform: platform })
      }
    } catch (err) {
      console.warn('[crawl-storage] platform fingerprint failed (HTML still cleared)', {
        runId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
    const bodiesCleared = await store.clearRunBodies(runId)
    return { platform, bodiesCleared }
  })()

  // Run detail kept small (target ≤ 5 MB per site): "left alone" emits
  // aggregated per (check, verdict); per-edge link rows dropped (the run's
  // link graph JSON keeps the graph).
  const compactEmits = (async () => {
    const emits = await store.listRunEmits(runId)
    const internal = emits.filter((e) => e.bucket === 'internal')
    const aggregated = aggregateInternalEmits(internal)
    if (internal.length > aggregated.length) await store.replaceInternalRunEmits(runId, aggregated)
    return { before: internal.length, after: Math.min(internal.length, aggregated.length) }
  })()

  const [{ platform, bodiesCleared }, compacted, linkEdgesDeleted] = await Promise.all([
    platformThenClear,
    compactEmits,
    store.deleteRunLinkEdges(runId),
  ])

  const out = {
    platform,
    bodiesCleared,
    internalEmitsBefore: compacted.before,
    internalEmitsAfter: compacted.after,
    linkEdgesDeleted,
  }
  console.info('[crawl-storage] finished run: page HTML cleared, detail compacted', { runId, ...out })
  return out
}
