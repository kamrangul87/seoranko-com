/**
 * Per-detector instrumentation for the per-page detector pass: wall time and
 * outbound requests (by host) for each detector, attributed with
 * AsyncLocalStorage so concurrent awaits are counted against the detector
 * that issued them. Logged once per batch as `[detector-stats]`.
 */

import { AsyncLocalStorage } from 'node:async_hooks'

export type DetectorStat = {
  ms: number
  requests: number
  byHost: Record<string, number>
  /** Requests answered from the crawl's probe cache (no network). */
  cacheHits: number
}

export type DetectorStats = Map<string, DetectorStat>

type Ctx = { stats: DetectorStats; label: string }

const als = new AsyncLocalStorage<Ctx>()

function statFor(stats: DetectorStats, label: string): DetectorStat {
  let s = stats.get(label)
  if (!s) {
    s = { ms: 0, requests: 0, byHost: {}, cacheHits: 0 }
    stats.set(label, s)
  }
  return s
}

/** Run one detector under `label`, adding its wall time to `stats`. */
export async function timedDetector<T>(
  stats: DetectorStats | undefined,
  label: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  if (!stats) return await fn()
  const started = Date.now()
  try {
    return await als.run({ stats, label }, async () => await fn())
  } finally {
    statFor(stats, label).ms += Date.now() - started
  }
}

/** Count one outbound request (or cache hit) against the current detector. */
export function noteDetectorRequest(url: string, opts?: { cacheHit?: boolean }): void {
  const ctx = als.getStore()
  if (!ctx) return
  const s = statFor(ctx.stats, ctx.label)
  if (opts?.cacheHit) {
    s.cacheHits++
    return
  }
  s.requests++
  let host = 'invalid'
  try {
    host = new URL(url).hostname
  } catch {
    /* keep invalid */
  }
  s.byHost[host] = (s.byHost[host] ?? 0) + 1
}

/** Rows sorted by time, for logs and the PR table. */
export function detectorStatsTable(stats: DetectorStats): Array<{ detector: string } & DetectorStat> {
  return [...stats.entries()]
    .map(([detector, s]) => ({ detector, ...s }))
    .sort((a, b) => b.ms - a.ms)
}
