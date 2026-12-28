'use client'

/**
 * Audit page behaviour: load, crawl, cancel, retry, fix, recover. Moved out
 * of page.tsx unchanged when the screen was redesigned; the page only draws
 * what this returns.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { FindingsListResponse } from '@/lib/fix-strategies/findings-ui/client'
import {
  CRAWL_STATUS_POLL_MS,
  allPagesReached,
  canStartCrawl,
  crawlProgressKind,
  crawlStartErrorFor,
  crawlStatusStateFor,
  isCompleteWithErrors,
  type CrawlStartError,
  type CrawlStatusState,
} from '@/lib/fix-strategies/findings-ui/crawl/crawl-progress-ui'
import { fixMySiteCard } from '@/lib/site-fix-status'
import { partitionPresentFindings } from '@/lib/fix-strategies/findings-ui/list-groups'
import { useSites } from '@/components/ui/SitesContext'

export type CrawlMode = 'connected' | 'detect'

type FixRunItemView = {
  id: string
  findingId: string
  status: string
  failureReason: string | null
  commitSha: string | null
  path: string | null
}

export type FixRunView = {
  id: string
  status: string
  phase: string
  branchName: string | null
  prNumber: number | null
  prUrl: string | null
  errorDetail?: string | null
  progressLabel?: string
  canApproveMerge?: boolean
  summary?: {
    total: number
    verifiedLive: number
    failed: number
    previewVerified: number
  } | null
  items: FixRunItemView[]
}

export function useAudit() {
  const { sites, site, loading: sitesLoading } = useSites()
  const siteId = site?.id ?? ''
  const [mode, setMode] = useState<CrawlMode>('connected')
  const [detectUrl, setDetectUrl] = useState('')
  /** Normalized origin returned by the API after a detect crawl/list. */
  const [detectOrigin, setDetectOrigin] = useState<string | null>(null)
  const [includeInformational, setIncludeInformational] = useState(false)
  const [data, setData] = useState<FindingsListResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [crawling, setCrawling] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  // Unknown until a status read succeeds — never shown as idle.
  const [statusState, setStatusState] = useState<CrawlStatusState>('loading')
  // Kept until the next start attempt — status reloads must not wipe it.
  const [startError, setStartError] = useState<CrawlStartError | null>(null)
  const tickAbort = useRef(false)
  /** Prevents double auto-resume for the same runId. */
  const resumedRunId = useRef<string | null>(null)
  const [fixRun, setFixRun] = useState<FixRunView | null>(null)
  const [fixRunning, setFixRunning] = useState(false)
  const [fixError, setFixError] = useState<string | null>(null)
  const [recoverableRuns, setRecoverableRuns] = useState<
    Array<{
      id: string
      prNumber: number | null
      prUrl: string | null
      createdAt: string
      status?: string
      phase?: string
      errorDetail?: string | null
    }>
  >([])
  const [recoveringRunId, setRecoveringRunId] = useState<string | null>(null)
  const [recoverMessage, setRecoverMessage] = useState<string | null>(null)
  const [githubConnected, setGithubConnected] = useState<boolean | null>(null)
  const [connectionCmsType, setConnectionCmsType] = useState<string | null>(null)
  const fixTickAbort = useRef(false)

  // No site yet: the public-URL check is the only thing that can run.
  useEffect(() => {
    if (!sitesLoading && sites.length === 0) setMode('detect')
  }, [sitesLoading, sites.length])

  const loadConnected = useCallback(async (
    id: string,
    informational: boolean,
    quiet = false,
  ) => {
    if (!id) return
    if (!quiet) {
      setLoading(true)
      // A different site/origin: unknown until its status read succeeds.
      setData(null)
      setStatusState('loading')
    }
    setError(null)
    try {
      const q = new URLSearchParams({ siteId: id })
      if (informational) q.set('informational', '1')
      let res: Response
      try {
        res = await fetch(`/api/fix-strategies/findings?${q}`)
      } catch {
        setStatusState('unavailable')
        return
      }
      const state = crawlStatusStateFor(res.status)
      setStatusState(state)
      // 401 / 5xx: keep what we last knew; the status line says it is unknown.
      if (state !== 'ok') return
      setData((await res.json()) as FindingsListResponse)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load findings')
      setStatusState('unavailable')
    } finally {
      setLoading(false)
    }
  }, [])

  const loadDetect = useCallback(
    async (origin: string, informational: boolean, quiet = false) => {
      if (!origin) return
      if (!quiet) {
        setLoading(true)
        setData(null)
        setStatusState('loading')
      }
      setError(null)
      try {
        const q = new URLSearchParams({ detectOrigin: origin })
        if (informational) q.set('informational', '1')
        let res: Response
        try {
          res = await fetch(`/api/fix-strategies/findings?${q}`)
        } catch {
          setStatusState('unavailable')
          return
        }
        const state = crawlStatusStateFor(res.status)
        setStatusState(state)
        if (state !== 'ok') return
        const body = (await res.json()) as FindingsListResponse
        setData(body)
        if (body.origin) setDetectOrigin(body.origin)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Failed to load findings')
        setStatusState('unavailable')
      } finally {
        setLoading(false)
      }
    },
    [],
  )

  useEffect(() => {
    if (mode === 'connected' && siteId) {
      void loadConnected(siteId, includeInformational)
    } else if (mode === 'detect' && detectOrigin) {
      void loadDetect(detectOrigin, includeInformational)
    } else if (mode === 'detect' && !detectOrigin) {
      // Nothing to read yet: no crawl for this URL is known, so this counts
      // as a successful read (the server still refuses a duplicate with 409).
      setData(null)
      setStatusState('ok')
    }
  }, [mode, siteId, detectOrigin, includeInformational, loadConnected, loadDetect])

  // Resume ticking on load when the selected site has a run still in flight.
  // Watchdog-failed runs stay failed until the user starts a new crawl.
  useEffect(() => {
    const crawl = data?.crawl
    if (!crawl?.runId || crawling) return
    if (crawl.status !== 'running' && crawl.status !== 'queued') return
    if (resumedRunId.current === crawl.runId) return
    if (crawlProgressKind(crawl) === 'stalled') {
      console.info('[crawl] stalled (watchdog)', { runId: crawl.runId })
      return
    }
    void drainCrawlTicks(crawl.runId, { detectOnly: mode === 'detect' })
    // Intentionally omit drainCrawlTicks from deps — stable enough for resume-once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.crawl?.runId, data?.crawl?.status, data?.crawl?.updatedAt, mode, crawling])

  // While a crawl is in flight, poll status every 5s so counters stay fresh
  // even when a tick holds the lease (render / post-crawl).
  useEffect(() => {
    if (!crawling) return
    const runId = data?.crawl?.runId ?? resumedRunId.current
    if (!runId) return
    const tick = () => {
      if (mode === 'detect') {
        const origin = detectOrigin
        if (origin) void loadDetect(origin, includeInformational, true)
      } else if (siteId) {
        void loadConnected(siteId, includeInformational, true)
      }
    }
    const id = setInterval(tick, CRAWL_STATUS_POLL_MS)
    return () => clearInterval(id)
  }, [
    crawling,
    data?.crawl?.runId,
    mode,
    detectOrigin,
    siteId,
    includeInformational,
    loadConnected,
    loadDetect,
  ])

  useEffect(() => {
    if (mode !== 'connected' || !siteId) {
      setGithubConnected(null)
      return
    }
    const site = sites.find((s) => s.id === siteId)
    if (!site) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(
          `/api/copilot/site-connection?url=${encodeURIComponent(`https://${site.domain}`)}`,
        )
        if (!res.ok) {
          if (!cancelled) setGithubConnected(false)
          return
        }
        const json = (await res.json()) as {
          connected?: boolean
          cmsType?: string
        }
        if (!cancelled) {
          setGithubConnected(
            !!json.connected && json.cmsType === 'github',
          )
          setConnectionCmsType(json.connected ? json.cmsType ?? null : null)
        }
      } catch {
        if (!cancelled) setGithubConnected(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [mode, siteId, sites])

  useEffect(() => {
    if (mode !== 'connected' || !siteId) {
      setFixRun(null)
      setRecoverableRuns([])
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(
          `/api/fix-strategies/runs?siteId=${encodeURIComponent(siteId)}&includeLastFailed=1`,
        )
        if (!res.ok) return
        const json = (await res.json()) as {
          run?: FixRunView | null
          recoverable?: Array<{
            id: string
            prNumber: number | null
            prUrl: string | null
            createdAt: string
            status?: string
            phase?: string
            errorDetail?: string | null
          }>
        }
        if (!cancelled) {
          if (json.run) setFixRun(json.run)
          setRecoverableRuns(json.recoverable || [])
        }
      } catch {
        /* ignore */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [mode, siteId])

  async function pollFixRun(runId: string) {
    fixTickAbort.current = false
    setFixRunning(true)
    setFixError(null)
    try {
      for (let i = 0; i < 80; i++) {
        if (fixTickAbort.current) break
        const res = await fetch(`/api/fix-strategies/runs/${runId}/tick`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'tick' }),
        })
        const json = (await res.json()) as {
          error?: string
          run?: FixRunView
        }
        if (!res.ok || !json.run) {
          throw new Error(json.error || 'Fix run tick failed')
        }
        setFixRun(json.run)
        if (json.run.status === 'failed') {
          setFixError(
            json.run.errorDetail || 'Fix run failed. Please try again.',
          )
          break
        }
        if (
          json.run.phase === 'await_approval' ||
          json.run.phase === 'done' ||
          json.run.status === 'awaiting_approval' ||
          json.run.status === 'complete'
        ) {
          break
        }
        await new Promise((r) => setTimeout(r, 400))
      }
    } catch (e) {
      setFixError(e instanceof Error ? e.message : 'Fix run failed')
    } finally {
      setFixRunning(false)
    }
  }

  async function startFixMySite() {
    if (!siteId || fixRunning) return
    setFixError(null)
    setFixRunning(true)
    try {
      const res = await fetch('/api/fix-strategies/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId }),
      })
      const json = (await res.json()) as {
        error?: string
        code?: string
        run?: FixRunView
      }
      if (res.status === 409 && json.code === 'already_in_progress' && json.run) {
        setFixRun(json.run)
        setFixError('A fix run is already in progress')
        setFixRunning(false)
        await pollFixRun(json.run.id)
        return
      }
      if (!res.ok || !json.run) {
        throw new Error(json.error || 'Could not start fix run')
      }
      setFixRun(json.run)
      setFixRunning(false)
      await pollFixRun(json.run.id)
    } catch (e) {
      setFixError(e instanceof Error ? e.message : 'Could not start fix run')
      setFixRunning(false)
    }
  }

  async function approveAndMerge() {
    if (!fixRun?.id) return
    setFixError(null)
    try {
      const res = await fetch(`/api/fix-strategies/runs/${fixRun.id}/tick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approve' }),
      })
      const json = (await res.json()) as { error?: string; run?: FixRunView }
      if (!res.ok || !json.run) {
        throw new Error(json.error || 'Approve failed')
      }
      setFixRun(json.run)
      await pollFixRun(json.run.id)
    } catch (e) {
      setFixError(e instanceof Error ? e.message : 'Approve failed')
    }
  }

  async function recoverRun(runId: string) {
    if (!runId || recoveringRunId) return
    setRecoverMessage(null)
    setFixError(null)
    setRecoveringRunId(runId)
    try {
      const res = await fetch(`/api/fix-strategies/runs/${runId}/tick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'recover' }),
      })
      const json = (await res.json()) as {
        error?: string
        run?: FixRunView
      }
      if (!res.ok || !json.run) {
        throw new Error(json.error || 'Recover failed')
      }
      setRecoverMessage('Checked again — any live fixes will appear under Fixes.')
      // Refresh audit data and consider updating run state
      if (siteId) await loadConnected(siteId, includeInformational)
      if (json.run) setFixRun(json.run)
    } catch (e) {
      setFixError(e instanceof Error ? e.message : 'Recover failed')
    } finally {
      setRecoveringRunId(null)
    }
  }

  const { ready: readyFindings } = partitionPresentFindings(data?.findings ?? [])

  async function drainCrawlTicks(runId: string, opts?: { detectOnly?: boolean }) {
    setCrawling(true)
    setError(null)
    tickAbort.current = false
    resumedRunId.current = runId
    try {
      let guard = 0
      while (guard++ < 500 && !tickAbort.current) {
        const tickRes = await fetch('/api/fix-strategies/findings/crawl', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            opts?.detectOnly
              ? { mode: 'detect', action: 'tick', runId }
              : { siteId, action: 'tick', runId },
          ),
        })
        // Read-only status poll — the server never ticks for the page.
        const pollState = crawlStatusStateFor(tickRes.status)
        if (pollState !== 'ok') {
          setStatusState(pollState)
          if (pollState === 'expired') break
          guard--
          await new Promise((r) => setTimeout(r, 10_000))
          continue
        }
        const tickBody = (await tickRes.json()) as {
          error?: string
          done?: boolean
          origin?: string
          skipped?: boolean
          reason?: string
        }
        // A server-chained tick holds the lease — the crawl is advancing
        // without this tab. Wait and refresh; this does not use up the guard.
        if (tickBody.skipped && tickBody.reason === 'lease_held') {
          guard--
          if (opts?.detectOnly) {
            const origin = tickBody.origin ?? detectOrigin
            if (origin) await loadDetect(origin, includeInformational, true)
          } else if (siteId) {
            await loadConnected(siteId, includeInformational, true)
          }
          await new Promise((r) => setTimeout(r, 5_000))
          continue
        }
        if (opts?.detectOnly) {
          if (tickBody.origin) setDetectOrigin(tickBody.origin)
          const origin = tickBody.origin ?? detectOrigin
          if (origin) await loadDetect(origin, includeInformational, true)
        } else if (siteId) {
          await loadConnected(siteId, includeInformational, true)
        }
        if (tickBody.done) break
        guard--
        await new Promise((r) => setTimeout(r, 5_000))
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Crawl failed')
    } finally {
      setCrawling(false)
      if (opts?.detectOnly) {
        const origin = detectOrigin
        if (origin) await loadDetect(origin, includeInformational)
      } else if (siteId) {
        await loadConnected(siteId, includeInformational)
      }
    }
  }

  /** POST start; on any failure shows why on the page and logs a line. */
  async function requestCrawlStart(
    payload: Record<string, string>,
  ): Promise<{ runId: string; origin?: string } | null> {
    let res: Response
    try {
      res = await fetch('/api/fix-strategies/findings/crawl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    } catch (e) {
      const err = crawlStartErrorFor(null, null)
      console.warn('[crawl] start failed: network', { error: String(e) })
      setStartError(err)
      return null
    }
    const body = (await res.json().catch(() => ({}))) as {
      error?: string
      code?: string
      runId?: string
      origin?: string
    }
    if (res.ok && body.runId) return { runId: body.runId, origin: body.origin }
    const err = crawlStartErrorFor(res.status, body)
    console.warn('[crawl] start refused', { status: res.status, code: body.code ?? null, error: body.error ?? null })
    if (err.kind === 'expired') setStatusState('expired')
    setStartError(err)
    return null
  }

  async function runConnectedCrawl() {
    if (!siteId || crawling) return
    setCrawling(true)
    setError(null)
    setStartError(null)
    tickAbort.current = false
    const started = await requestCrawlStart({ siteId, action: 'start' })
    if (!started) {
      setCrawling(false)
      await loadConnected(siteId, includeInformational, true)
      return
    }
    try {
      await drainCrawlTicks(started.runId)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Crawl failed')
      setCrawling(false)
      await loadConnected(siteId, includeInformational)
    }
  }

  async function runDetectCrawl() {
    const url = detectUrl.trim()
    if (!url || crawling) return
    setCrawling(true)
    setError(null)
    setStartError(null)
    tickAbort.current = false
    const started = await requestCrawlStart({ mode: 'detect', url, action: 'start' })
    if (!started) {
      setCrawling(false)
      if (detectOrigin) await loadDetect(detectOrigin, includeInformational, true)
      return
    }
    try {
      if (started.origin) setDetectOrigin(started.origin)
      await drainCrawlTicks(started.runId, { detectOnly: true })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Detect crawl failed')
      setCrawling(false)
      if (detectOrigin) await loadDetect(detectOrigin, includeInformational)
    }
  }

  async function retryStalledCrawl() {
    const runId = data?.crawl?.runId
    if (!runId || crawling) return
    console.info('[crawl] retry stalled run', { runId })
    await drainCrawlTicks(runId, { detectOnly: mode === 'detect' })
  }

  const crawl = data?.crawl ?? null
  // "Complete with errors": every page checked, some site-wide checks didn't
  // finish. "Partial coverage" is only for pages not reached.
  const completeWithErrors =
    Boolean(crawl) && isCompleteWithErrors(crawl!) && allPagesReached(crawl!)
  const showPartialBanner =
    Boolean(crawl) &&
    !completeWithErrors &&
    (crawl!.isPartial || crawl!.status === 'partial')
  const uncrawledFound =
    crawl && crawl.urlsFound > crawl.urlsCrawled
      ? crawl.urlsFound - crawl.urlsCrawled
      : 0
  const progressKind = crawl ? crawlProgressKind(crawl) : 'normal'
  const crawlStalled = progressKind === 'stalled'
  const crawlStillWorking = progressKind === 'still_working'

  // A new crawl never overlaps an active one (the server enforces it too).
  const crawlActive = crawl?.status === 'queued' || crawl?.status === 'running'
  const canRun = canStartCrawl({
    statusState,
    crawlStatus: crawl?.status,
    crawling,
    hasTarget: mode === 'connected' ? Boolean(siteId) : Boolean(detectUrl.trim()),
  })

  async function cancelCrawl() {
    const runId = crawl?.runId
    if (!runId || cancelling) return
    setCancelling(true)
    try {
      const res = await fetch('/api/fix-strategies/findings/crawl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          mode === 'detect'
            ? { mode: 'detect', action: 'cancel', runId }
            : { siteId, action: 'cancel', runId },
        ),
      })
      const body = (await res.json()) as { error?: string }
      if (!res.ok) throw new Error(body.error || 'Could not cancel the crawl')
      tickAbort.current = true
      if (mode === 'detect') {
        if (detectOrigin) await loadDetect(detectOrigin, includeInformational)
      } else if (siteId) {
        await loadConnected(siteId, includeInformational)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not cancel the crawl')
    } finally {
      setCancelling(false)
    }
  }

  // The card follows the site: hosted CMS sites are never told to connect
  // GitHub, and there is no disabled "0 fixes" button.
  const fixCard = fixMySiteCard({
    connectionCmsType,
    detectedPlatform: data?.crawl?.detectedPlatform ?? null,
    readyCount: readyFindings.length,
  })

  return {
    sites,
    site,
    siteId,
    sitesLoading,
    mode,
    setMode,
    detectUrl,
    setDetectUrl,
    detectOrigin,
    includeInformational,
    setIncludeInformational,
    data,
    error,
    loading,
    crawl,
    crawling,
    crawlActive,
    crawlStalled,
    crawlStillWorking,
    completeWithErrors,
    showPartialBanner,
    uncrawledFound,
    canRun,
    cancelling,
    cancelCrawl,
    retryStalledCrawl,
    startCrawl: () => (mode === 'detect' ? runDetectCrawl() : runConnectedCrawl()),
    reload: () => {
      if (mode === 'detect') {
        if (detectOrigin) void loadDetect(detectOrigin, includeInformational)
      } else if (siteId) {
        void loadConnected(siteId, includeInformational)
      }
    },
    statusState,
    startError,
    fixCard,
    readyFindings,
    fixRun,
    fixRunning,
    fixError,
    startFixMySite,
    approveAndMerge,
    githubConnected,
    recoverableRuns,
    recoveringRunId,
    recoverMessage,
    recoverRun,
  }
}
