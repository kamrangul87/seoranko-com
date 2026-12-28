'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { getSupabaseClient } from '@/lib/supabase-client'
import { DashboardNav } from '@/components/DashboardNav'
import type {
  FindingsListResponse,
  UiFinding,
} from '@/lib/fix-strategies/findings-ui/client'
import { formatCrawlDuration } from '@/lib/fix-strategies/findings-ui/crawl/format-crawl-duration'
import { summarizePartialCoverage } from '@/lib/fix-strategies/findings-ui/crawl/partial-coverage'
import {
  CRAWL_STATUS_POLL_MS,
  crawlProgressKind,
  crawlProgressLabel,
  shouldShowEngineeringCrawlChips,
} from '@/lib/fix-strategies/findings-ui/crawl/crawl-progress-ui'
import { CrawlProgressPanel } from '@/components/CrawlProgressPanel'
import {
  CRAWL_STATUS_MESSAGES,
  canStartCrawl,
  crawlCounters,
  crawlCountsLine,
  allPagesReached,
  crawlCoverageLine,
  crawlStartErrorFor,
  crawlStatusStateFor,
  isCompleteWithErrors,
  postCrawlCheckLabel,
  skippedCheckLine,
  type CrawlStartError,
  type CrawlStatusState,
} from '@/lib/fix-strategies/findings-ui/crawl/crawl-progress-ui'
import { itemUiStep } from '@/lib/fix-strategies/findings-ui/fix-run/phases'
import { shouldShowFixMySiteButton } from '@/lib/fix-strategies/findings-ui/fix-run/master-gate'
import { fixMySiteCard } from '@/lib/site-fix-status'
import {
  ownerFacingVerdictTitle,
  whyNotFixedOrFallback,
} from '@/lib/fix-strategies/findings-ui/owner-copy'
import { partitionPresentFindings } from '@/lib/fix-strategies/findings-ui/list-groups'
import { jurisdictionSettingsHref } from '@/lib/compliance/jurisdiction'
import { readParamFromUrl, writeParamToUrl } from '@/lib/site-selection-url'
import type { User } from '@supabase/supabase-js'

type Site = { id: string; domain: string; brand: string | null }
type CrawlMode = 'connected' | 'detect'

type FixRunItemView = {
  id: string
  findingId: string
  status: string
  failureReason: string | null
  commitSha: string | null
  path: string | null
}

type FixRunView = {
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

const SITE_QUERY_PARAM = 'site'
const readSiteIdFromUrl = () => readParamFromUrl(SITE_QUERY_PARAM)
const writeSiteIdToUrl = (id: string) => writeParamToUrl(SITE_QUERY_PARAM, id || null)

function surfaceLabel(f: UiFinding): string {
  switch (f.surfaceClass) {
    case 'auto-fixable':
      return 'Auto-fixable'
    case 'human-review':
      return 'Needs you'
    case 'informational':
      return 'Informational'
    case 'report-only':
      return 'Report only'
    case 'finding':
      return 'Finding'
    default:
      return f.surfaceClass
  }
}

function affectedPagesLabel(f: { affectedUrlCount: number; evidenceValues?: unknown }): string {
  const members = (f.evidenceValues as { memberUrls?: unknown[] } | null)?.memberUrls
  const n = Math.max(f.affectedUrlCount || 0, Array.isArray(members) ? members.length : 0, 1)
  return `Affects ${n} page${n === 1 ? '' : 's'}`
}

export default function FindingsListPage() {
  const [sites, setSites] = useState<Site[]>([])
  const [siteId, setSiteId] = useState('')
  const [mode, setMode] = useState<CrawlMode>('connected')
  const [detectUrl, setDetectUrl] = useState('')
  /** Normalized origin returned by the API after a detect crawl/list. */
  const [detectOrigin, setDetectOrigin] = useState<string | null>(null)
  const [includeInformational, setIncludeInformational] = useState(false)
  const [showLeftAlone, setShowLeftAlone] = useState(false)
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

  useEffect(() => {
    const supabase = getSupabaseClient()
    void supabase.auth.getUser().then(
      async ({ data: { user } }: { data: { user: User | null } }) => {
        if (!user) return
        const { data: list } = await supabase
          .from('connected_sites')
          .select('id, domain, brand')
          .eq('user_id', user.id)
          .order('is_primary', { ascending: false })
        const rows = (list || []) as Site[]
        setSites(rows)
        if (rows[0]) {
          const fromUrl = readSiteIdFromUrl()
          const initial = (fromUrl && rows.find((r) => r.id === fromUrl)?.id) || rows[0].id
          setSiteId(initial)
          writeSiteIdToUrl(initial)
          setMode('connected')
        } else {
          setMode('detect')
        }
      },
    )
  }, [])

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
      setRecoverMessage('Checked again — any live fixes will appear in Receipts.')
      // Refresh audit data and consider updating run state
      if (siteId) await loadConnected(siteId, includeInformational)
      if (json.run) setFixRun(json.run)
    } catch (e) {
      setFixError(e instanceof Error ? e.message : 'Recover failed')
    } finally {
      setRecoveringRunId(null)
    }
  }

  const {
    ready: readyFindings,
    needsYou: needsYouFindings,
    accepted: acceptedFindings,
    info: infoFindings,
  } = partitionPresentFindings(data?.findings ?? [])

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

  return (
    <div
      className="flex h-screen bg-[#FAFAF8] text-[#0F0F0F] overflow-hidden"
      style={{ fontFamily: "'Outfit', sans-serif", fontSize: '15px' }}
    >
      <DashboardNav />
      <main className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-8 py-8">
          <div className="mb-6">
            <h1 className="text-2xl font-semibold tracking-tight">Audit</h1>
            <p className="text-[#6B6B6B] mt-1">
              Issues found on your site, and which ones SEORANKO can fix safely.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 mb-4">
            <div className="flex rounded-md border border-[#E8E8E4] bg-white overflow-hidden text-sm">
              <button
                type="button"
                disabled={crawling}
                onClick={() => setMode('connected')}
                className={`px-3 py-1.5 ${
                  mode === 'connected'
                    ? 'bg-[#0F0F0F] text-white'
                    : 'text-[#6B6B6B] hover:bg-[#F4F4F2]'
                } disabled:opacity-50`}
              >
                Connected site
              </button>
              <button
                type="button"
                disabled={crawling}
                onClick={() => setMode('detect')}
                className={`px-3 py-1.5 border-l border-[#E8E8E4] ${
                  mode === 'detect'
                    ? 'bg-[#0F0F0F] text-white'
                    : 'text-[#6B6B6B] hover:bg-[#F4F4F2]'
                } disabled:opacity-50`}
              >
                Public URL
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3 mb-6">
            {mode === 'connected' ? (
              <label className="text-sm text-[#6B6B6B]">
                Site{' '}
                <select
                  className="ml-1 rounded-md border border-[#E8E8E4] bg-white px-2 py-1.5 text-[#0F0F0F]"
                  value={siteId}
                  onChange={(e) => {
                    setSiteId(e.target.value)
                    writeSiteIdToUrl(e.target.value)
                  }}
                  disabled={crawling}
                >
                  {sites.length === 0 && (
                    <option value="">No connected sites</option>
                  )}
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.brand || s.domain}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="text-sm text-[#6B6B6B] flex-1 min-w-[16rem]">
                Public URL
                <input
                  type="url"
                  inputMode="url"
                  placeholder="https://example.com"
                  className="mt-1 block w-full rounded-md border border-[#E8E8E4] bg-white px-2 py-1.5 text-[#0F0F0F]"
                  value={detectUrl}
                  onChange={(e) => setDetectUrl(e.target.value)}
                  disabled={crawling}
                />
                <span className="block mt-1 text-xs text-[#9B9B9B]">
                  Detection only — no connection, repo, or credentials stored.
                </span>
              </label>
            )}
            <button
              type="button"
              onClick={() =>
                void (mode === 'detect' ? runDetectCrawl() : runConnectedCrawl())
              }
              disabled={!canRun}
              className="rounded-md bg-[#FF6B2C] text-white text-sm px-3 py-1.5 disabled:opacity-50"
            >
              {crawling
                ? 'Crawling…'
                : mode === 'detect'
                  ? 'Detect'
                  : 'Run crawl'}
            </button>
          </div>

          {startError && !(startError.kind === 'expired' && statusState === 'expired') && (
            <div className="mb-4 rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground" role="alert" data-testid="crawl-start-error">
              {startError.message}
              {startError.kind === 'expired' && (
                <>
                  .{' '}
                  <a href="/login" className="text-accent-text underline">
                    Sign in
                  </a>
                </>
              )}
            </div>
          )}
          {statusState === 'expired' && (
            <div className="mb-4 rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground" role="alert">
              {CRAWL_STATUS_MESSAGES.expired}.{' '}
              <a href="/login" className="text-accent-text underline">
                Sign in
              </a>
            </div>
          )}
          {statusState === 'unavailable' && (
            <div className="mb-4 flex items-center gap-3 rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground" role="alert">
              <span>{CRAWL_STATUS_MESSAGES.unavailable}.</span>
              <button
                type="button"
                onClick={() => {
                  if (mode === 'detect') {
                    if (detectOrigin) void loadDetect(detectOrigin, includeInformational)
                  } else if (siteId) {
                    void loadConnected(siteId, includeInformational)
                  }
                }}
                className="rounded-md border border-border px-2 py-0.5 text-xs hover:bg-muted"
              >
                Retry
              </button>
            </div>
          )}
          {statusState === 'ok' && crawlActive && (
            <p className="mb-2 text-sm text-foreground-secondary">
              A crawl is already running: cancel it to start again.
            </p>
          )}
          {crawl &&
            (crawlStillWorking ||
              crawl.status === 'cancelled' ||
              crawl.partialReason ||
              (crawl.urlsFailed ?? 0) > 0) && (
              <CrawlProgressPanel
                crawl={crawl}
                onCancel={() => void cancelCrawl()}
                cancelling={cancelling}
              />
            )}

          {crawlStalled && crawl?.runId && (
            <div className="mb-4 rounded-md border border-[#E8C4B8] bg-[#FFF6F2] px-3 py-2 text-sm text-[#0F0F0F] flex flex-wrap items-center gap-3">
              <span>Crawl stalled — no progress for 15 minutes (watchdog).</span>
              <button
                type="button"
                onClick={() => void retryStalledCrawl()}
                disabled={crawling}
                className="rounded-md bg-[#0F0F0F] text-white text-sm px-3 py-1 disabled:opacity-50"
              >
                Retry
              </button>
            </div>
          )}

          {crawl && (
            <div className="mb-4 text-sm text-[#6B6B6B] flex flex-wrap gap-2 items-center">
              <span className="px-2.5 py-1 rounded-md bg-white border border-[#E8E8E4]">
                Status: {crawlProgressLabel(crawl)}
              </span>
              {(() => {
                const duration = formatCrawlDuration({
                  startedAt: crawl.startedAt,
                  finishedAt: crawl.finishedAt,
                })
                if (!duration) return null
                const label =
                  crawl.finishedAt != null
                    ? `Duration ${duration}`
                    : `Elapsed ${duration}`
                return (
                  <span
                    className="px-2.5 py-1 rounded-md bg-white border border-[#E8E8E4]"
                    title={
                      crawl.startedAt
                        ? `Started ${crawl.startedAt}${
                            crawl.finishedAt
                              ? ` · Finished ${crawl.finishedAt}`
                              : ''
                          }`
                        : undefined
                    }
                  >
                    {label}
                  </span>
                )
              })()}
              <span className="px-2.5 py-1 rounded-md bg-white border border-[#E8E8E4]">
                {crawlCountsLine(crawlCounters(crawl))}
              </span>
              {shouldShowEngineeringCrawlChips(data?.canRunFixAgent) && (
                <>
                  <span
                    className="px-2.5 py-1 rounded-md bg-white border border-[#E8E8E4]"
                    title="Headless render runs only when raw HTML lacks crawlable links/content. Static HTML sites often show 0 rendered — that is expected, not a failure."
                  >
                    {crawl.pagesRendered ?? 0} rendered
                    {(crawl.pagesRenderFailed ?? 0) > 0
                      ? ` · ${crawl.pagesRenderFailed} render failed`
                      : ''}
                    {(crawl.totalRenderTimeMs ?? 0) > 0
                      ? ` · ${Math.round((crawl.totalRenderTimeMs ?? 0) / 100) / 10}s render`
                      : ''}
                  </span>
                  {crawl.urlCap != null && (
                    <span className="px-2.5 py-1 rounded-md bg-white border border-[#E8E8E4]">
                      Cap {crawl.urlCap}
                    </span>
                  )}
                  <span className="px-2.5 py-1 rounded-md bg-white border border-[#E8E8E4]">
                    Chunk {crawl.chunkSize}
                  </span>
                </>
              )}
              {mode === 'detect' && (
                <span className="px-2.5 py-1 rounded-md border border-dashed border-[#E8E8E4] text-[#9B9B9B]">
                  Detect-only
                </span>
              )}
            </div>
          )}

          {completeWithErrors && crawl && (
            <div className="mb-6 rounded-[10px] border border-amber-200 bg-amber-50 text-amber-950 px-4 py-3 text-sm" data-testid="complete-with-errors">
              <p className="font-medium">{crawlCoverageLine(crawl)}</p>
              <p className="mt-1 text-amber-900/80">
                Every page was checked and its findings are below. These site-wide checks are not included:
              </p>
              <ul className="mt-2 list-disc pl-5 space-y-1 text-amber-900/80">
                {Array.from(new Set((crawl.postCrawlErrors ?? []).map((e) => e.phase))).map((phase) => {
                  const e = crawl.postCrawlErrors!.find((x) => x.phase === phase)!
                  return (
                    <li key={phase}>
                      {/^not run/.test(e.reason)
                        ? `${postCrawlCheckLabel(phase)} didn't run: results for it aren't included`
                        : skippedCheckLine(phase)}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          {crawl && crawl.coverageNotes.some((n) => n.code === 'not_measured') && (
            <div
              className="mb-4 rounded-md border border-[#E8E8E4] bg-white px-3 py-2 text-xs text-[#6B6B6B]"
              data-testid="not-measured"
            >
              <p className="font-medium text-[#0F0F0F]">Couldn&apos;t be measured (not a problem with your site)</p>
              <ul className="mt-1 list-disc pl-4">
                {crawl.coverageNotes
                  .filter((n) => n.code === 'not_measured')
                  .map((n) => (
                    <li key={n.detail}>{n.detail}</li>
                  ))}
              </ul>
            </div>
          )}

          {showPartialBanner && crawl && (
            <div className="mb-6 rounded-[10px] border border-amber-200 bg-amber-50 text-amber-950 px-4 py-3 text-sm">
              {(() => {
                const summary = summarizePartialCoverage(crawl.coverageNotes, {
                  urlsFound: crawl.urlsFound,
                  urlsCrawled: crawl.urlsCrawled,
                  urlsFailed: crawl.urlsFailed,
                  urlsClientOnly: crawl.urlsClientOnly,
                })
                if (summary.isPlanLimit) {
                  return (
                    <>
                      <p className="font-medium">{summary.headline}</p>
                      <p className="mt-1 text-amber-900/80">
                        This run stopped as partial because of your plan&apos;s
                        per-crawl page limit — not a silent truncation. Findings
                        below reflect only URLs this run assessed.
                      </p>
                      <p className="mt-2">
                        <Link
                          href="/dashboard/billing"
                          className="font-medium text-[#FF6B2C] hover:underline"
                        >
                          Upgrade for a higher page limit →
                        </Link>
                      </p>
                    </>
                  )
                }
                return (
                  <>
                    <p className="font-medium">{summary.headline}</p>
                    <p className="mt-1 text-amber-900/80">
                      Findings below reflect only URLs this run assessed
                      (including fetch failures). Pages never reached cannot
                      resolve open findings.
                      {uncrawledFound > 0 && summary.buckets.length === 0 ? (
                        <>
                          {' '}
                          {uncrawledFound} of {crawl.urlsFound} discovered URL
                          {crawl.urlsFound === 1 ? '' : 's'} were not crawled
                          {crawl.urlCap != null ? ` (cap ${crawl.urlCap})` : ''}.
                        </>
                      ) : null}
                    </p>
                    {summary.buckets.length > 0 && (
                      <ul className="mt-2 list-disc pl-5 space-y-1 text-amber-900/80">
                        {summary.buckets.map((b) => (
                          <li key={b.code}>
                            <span className="font-medium">{b.label}</span>
                            {b.urls.length > 0 ? (
                              <ul className="mt-0.5 list-none pl-0 space-y-0.5 font-mono text-xs">
                                {b.urls.map((u) => (
                                  <li key={u} className="break-all">
                                    {u}
                                    {b.details.length === 1
                                      ? ` — ${b.details[0]}`
                                      : ''}
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <span className="text-amber-900/70">
                                {' '}
                                — {b.details[0] ?? b.code}
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )
              })()}
            </div>
          )}

          {data?.whatChanged && (
            <div className="mb-6 rounded-[10px] border border-[#E8E8E4] bg-white px-4 py-3 text-sm">
              <p className="text-xs uppercase tracking-wide text-[#9B9B9B] mb-1">
                What changed
              </p>
              <p className="font-medium text-[#0F0F0F]">
                {data.whatChanged.summaryLine}
              </p>
              {data.whatChanged.regressedFindings.length > 0 && (
                <ul className="mt-2 space-y-1 text-[#6B6B6B]">
                  {data.whatChanged.regressedFindings.map((f) => (
                    <li key={f.id}>
                      <Link
                        href={`/dashboard/findings/${f.id}`}
                        className="text-[#FF6B2C] hover:underline text-xs"
                      >
                        Regression · {ownerFacingVerdictTitle(f.verdict)}
                      </Link>
                      {f.pageUrl ? (
                        <span className="ml-2 font-mono text-xs break-all">
                          {f.pageUrl}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {(data.whatChanged.newFindingGroups ?? []).length > 0 && (
                <ul className="mt-2 space-y-1 text-[#6B6B6B]">
                  {(data.whatChanged.newFindingGroups ?? []).slice(0, 5).map((g) => (
                    <li key={g.key}>
                      <Link
                        href={`/dashboard/findings/${g.representativeId}`}
                        className="hover:underline text-xs"
                      >
                        New · {g.title}
                        {g.count > 1 ? ` (${g.count})` : ''}
                      </Link>
                      {g.pageUrls.length > 0 ? (
                        <span className="ml-2 font-mono text-xs break-all">
                          {g.pageUrls.slice(0, 3).join(', ')}
                          {g.pageUrls.length > 3
                            ? ` +${g.pageUrls.length - 3} more`
                            : ''}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {(data.whatChanged.newInformationalGroups ?? []).length > 0 && (
                <div className="mt-2">
                  <p className="text-[11px] uppercase tracking-wide text-[#9B9B9B]">
                    Informational (not in Needs you)
                  </p>
                  <ul className="mt-1 space-y-1 text-[#6B6B6B]">
                    {(data.whatChanged.newInformationalGroups ?? [])
                      .slice(0, 5)
                      .map((g) => (
                        <li key={g.key}>
                          <span className="text-xs">
                            {g.title}
                            {g.count > 1 ? ` · ${g.count} URLs` : ''}
                          </span>
                          {g.pageUrls.length > 0 ? (
                            <span className="ml-2 font-mono text-xs break-all">
                              {g.pageUrls.slice(0, 3).join(', ')}
                              {g.pageUrls.length > 3
                                ? ` +${g.pageUrls.length - 3} more`
                                : ''}
                            </span>
                          ) : null}
                        </li>
                      ))}
                  </ul>
                </div>
              )}
              {data.whatChanged.resolvedFindings.length > 0 && (
                <p className="mt-2 text-[#6B6B6B]">
                  {data.whatChanged.resolvedFindings.length} resolved since the
                  previous crawl.
                </p>
              )}
            </div>
          )}

          {data && (
            <div className="flex flex-wrap items-center gap-3 mb-6 text-sm text-[#6B6B6B]">
              <span className="px-2.5 py-1 rounded-md bg-white border border-[#E8E8E4]">
                {data.counts.actionable} actionable
              </span>
              <span className="px-2.5 py-1 rounded-md bg-white border border-[#E8E8E4]">
                {data.counts.informational} informational
              </span>
              {shouldShowEngineeringCrawlChips(data.canRunFixAgent) &&
              data.counts.internal > 0 ? (
                <span
                  className="px-2.5 py-1 rounded-md bg-[#F4F4F2] border border-[#E8E8E4] text-[#9B9B9B]"
                  title="Internal audit trail — master only"
                >
                  {data.counts.internal} internal
                </span>
              ) : null}
              {data.origin && (
                <span className="px-2.5 py-1 rounded-md border border-dashed border-[#E8E8E4] text-[#9B9B9B]">
                  {data.origin}
                </span>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-4 mb-6">
            <label className="flex items-center gap-2 text-sm text-[#6B6B6B] cursor-pointer select-none">
              <input
                type="checkbox"
                className="rounded border-[#E8E8E4] text-[#FF6B2C] focus:ring-[#FF6B2C]"
                checked={includeInformational}
                onChange={(e) => setIncludeInformational(e.target.checked)}
              />
              Show informational
            </label>
            <label className="flex items-center gap-2 text-sm text-[#6B6B6B] cursor-pointer select-none">
              <input
                type="checkbox"
                className="rounded border-[#E8E8E4] text-[#FF6B2C] focus:ring-[#FF6B2C]"
                checked={showLeftAlone}
                onChange={(e) => setShowLeftAlone(e.target.checked)}
              />
              What SEORANKO checked and left alone
            </label>
          </div>

          {showLeftAlone && data && (
            <section className="mb-8 rounded-[10px] border border-[#E8E8E4] bg-white px-4 py-4">
              <h2 className="text-sm font-medium text-[#0F0F0F] mb-1">
                Checked and left alone
              </h2>
              <p className="text-sm text-[#6B6B6B] mb-4">
                Suppress, route, skip, and ok reasons from this crawl. These
                never appear in the findings list.
              </p>
              {(data.leftAlone ?? []).length === 0 ? (
                <p className="text-sm text-[#9B9B9B]">
                  No left-alone reasons attached to the findings in this view.
                </p>
              ) : (
                <ul className="space-y-3">
                  {(data.leftAlone ?? []).map((row) => (
                    <li
                      key={row.verdict}
                      className="rounded-md border border-[#E8E8E4] bg-[#F4F4F2] px-3 py-2"
                    >
                      <p className="text-[#0F0F0F] leading-snug">
                        {row.whyNotFixed}
                      </p>
                      <p className="mt-1 font-mono text-xs text-[#6B6B6B]">
                        {row.verdict}
                        {' · '}
                        {row.count}×
                        {row.topicIds.length > 0
                          ? ` · topic ${row.topicIds.join(', ')}`
                          : ''}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {(loading || crawling) && !data && (
            <div
              className="rounded-[10px] border border-[#E8E8E4] bg-white px-4 py-8 text-center text-[#6B6B6B]"
              data-testid="findings-loading"
            >
              {crawling ? 'Crawling your site…' : 'Loading findings…'}
            </div>
          )}
          {(loading || crawling) && data && (
            <div
              className="mb-4 rounded-[10px] border border-[#E8E8E4] bg-white px-4 py-3 text-sm text-[#6B6B6B]"
              data-testid="findings-loading"
            >
              {crawling ? 'Crawling — findings update as pages are checked…' : 'Updating findings…'}
            </div>
          )}

          {error && (
            <div className="rounded-[10px] border border-red-100 bg-red-50 text-red-800 px-4 py-3 text-sm">
              {error}
            </div>
          )}

          {!loading &&
            !crawling &&
            !error &&
            data &&
            data.findings.length === 0 && (
            <div className="rounded-[10px] border border-[#E8E8E4] bg-white px-4 py-8 text-center text-[#6B6B6B]">
              {crawl
                ? 'No findings in this view.'
                : mode === 'detect'
                  ? 'No crawl yet. Enter a public URL and run Detect.'
                  : 'No crawl yet. Connect a site and run a crawl, or switch to Public URL.'}
            </div>
          )}

          {!loading &&
            !crawling &&
            !error &&
            !data &&
            mode === 'detect' &&
            !detectOrigin && (
            <div className="rounded-[10px] border border-[#E8E8E4] bg-white px-4 py-8 text-center text-[#6B6B6B]">
              Enter a public URL to run a detection-only crawl. No site
              connection is created.
            </div>
          )}

          {data && data.findings.length > 0 && (
            <div className="space-y-8">
              {mode === 'connected' &&
                shouldShowFixMySiteButton(data.canRunFixAgent === true) && (
                <div
                  data-testid="fix-my-site"
                  className="rounded-[10px] border border-[#E8E8E4] bg-white px-4 py-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium text-[#0F0F0F]">Fix my site</p>
                      <p className="text-xs text-[#6B6B6B] mt-0.5">
                        One pull request with a commit per auto-fixable finding.
                        Deterministic transforms only — no model-generated edits.
                      </p>
                    </div>
                    {fixCard.showButton && (
                      <button
                        type="button"
                        onClick={() => void startFixMySite()}
                        disabled={fixRunning}
                        className="px-4 py-2 rounded-lg bg-[#FF6B2C] text-white text-sm font-medium disabled:opacity-50"
                      >
                        {fixRunning
                          ? 'Fixing…'
                          : `Fix my site (${readyFindings.length} fix${readyFindings.length === 1 ? '' : 'es'})`}
                      </button>
                    )}
                  </div>
                  {fixCard.message && githubConnected !== null && (
                    <p
                      className={`text-sm mt-2 ${fixCard.kind === 'connect_github' ? 'text-amber-800' : 'text-[#6B6B6B]'}`}
                      data-testid="fix-my-site-message"
                    >
                      {fixCard.message}
                    </p>
                  )}
                  {fixError && (
                    <p className="text-xs text-red-700 mt-2" data-testid="fix-run-error">
                      {fixError}
                      {fixError === 'A fix run is already in progress' &&
                        fixRun?.id && (
                          <>
                            {' — '}
                            <a
                              href={`#fix-run-${fixRun.id}`}
                              className="underline text-red-800"
                              data-testid="fix-run-already-link"
                            >
                              View run
                            </a>
                          </>
                        )}
                    </p>
                  )}
                  {fixRun && (
                    <div
                      id={`fix-run-${fixRun.id}`}
                      className="mt-4 border-t border-[#F5F4F1] pt-3 space-y-2"
                    >
                      <p className="text-xs font-medium text-[#0F0F0F]">
                        {fixRun.progressLabel || fixRun.phase}
                      </p>
                      <ul className="space-y-1">
                        {fixRun.items.map((item) => (
                          <li
                            key={item.id}
                            className="text-xs text-[#6B6B6B] flex flex-wrap gap-2"
                          >
                            <span className="font-mono">{item.findingId.slice(0, 8)}</span>
                            <span>
                              {itemUiStep(
                                item.status as Parameters<typeof itemUiStep>[0],
                              )}
                            </span>
                            {item.failureReason && (
                              <span className="text-red-700">— {item.failureReason}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                      {fixRun.canApproveMerge && (
                        <button
                          type="button"
                          onClick={() => void approveAndMerge()}
                          className="mt-2 px-3 py-1.5 rounded-lg bg-[#0F0F0F] text-white text-xs"
                        >
                          Approve and merge
                        </button>
                      )}
                      {fixRun.phase === 'done' && fixRun.summary && (
                        <p className="text-xs text-[#6B6B6B] mt-2">
                          Done — {fixRun.summary.verifiedLive} verified live
                          {fixRun.summary.failed ? `, ${fixRun.summary.failed} failed` : ''}
                          {fixRun.prUrl ? (
                            <>
                              {' · '}
                              <a
                                href={fixRun.prUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[#FF6B2C] underline"
                              >
                                PR #{fixRun.prNumber}
                              </a>
                            </>
                          ) : null}
                        </p>
                      )}
                      {fixRun.prUrl && fixRun.phase !== 'done' && (
                        <a
                          href={fixRun.prUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-[#FF6B2C] underline"
                        >
                          Open PR #{fixRun.prNumber}
                        </a>
                      )}
                    </div>
                  )}
                </div>
              )}

          {/* Recovery UI shown when there is no active run but a failed run with a PR exists */}
          {mode === 'connected' && !fixRun && recoverableRuns.length > 0 && (
            <div className="rounded-[10px] border border-[#E8E8E4] bg-white px-4 py-4">
              <p className="text-sm font-medium text-[#0F0F0F]">Recover receipts</p>
              <p className="text-xs text-[#6B6B6B] mt-1">
                We found a previous Fix PR for this site. If you merged it already, check again to verify live and get a receipt.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void recoverRun(recoverableRuns[0]!.id)}
                  disabled={Boolean(recoveringRunId)}
                  className="px-3 py-1.5 rounded bg-[#0F0F0F] text-white text-xs disabled:opacity-50"
                >
                  {recoveringRunId ? 'Checking…' : 'PR merged? Check again & get receipt'}
                </button>
                {recoverMessage && (
                  <span className="text-xs text-[#6B6B6B]">{recoverMessage}</span>
                )}
                {recoverableRuns[0]!.prNumber != null && recoverableRuns[0]!.prUrl && (
                  <a
                    href={recoverableRuns[0]!.prUrl!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-[#FF6B2C] underline"
                  >
                    PR #{recoverableRuns[0]!.prNumber}
                  </a>
                )}
              </div>
              {recoverableRuns[0]!.errorDetail && recoverableRuns[0]!.status === 'failed' && (
                <p className="mt-2 text-[11px] text-[#9B9B9B]">
                  Last run finished with: {recoverableRuns[0]!.errorDetail}
                </p>
              )}
            </div>
          )}

              {(
                [
                  { key: 'ready', title: `Ready to fix (${readyFindings.length})`, rows: readyFindings },
                  { key: 'needs', title: `Needs you (${needsYouFindings.length})`, rows: needsYouFindings },
                  {
                    key: 'accepted',
                    title: `Reviewed and accepted (${acceptedFindings.length})`,
                    rows: acceptedFindings,
                  },
                  { key: 'info', title: `For information (${infoFindings.length})`, rows: infoFindings },
                ] as const
              ).map((group) =>
                group.rows.length === 0 ? null : (
                  <section key={group.key}>
                    <h2 className="text-sm font-medium text-[#0F0F0F] mb-3">{group.title}</h2>
                    <ul className="space-y-3">
                      {group.rows.map((f) => (
                        <li key={f.id}>
                          <Link
                            href={`/dashboard/findings/${f.id}`}
                            className="block rounded-[10px] border border-[#E8E8E4] bg-white px-4 py-4 hover:border-[#FF6B2C]/40 transition-colors"
                          >
                            <div className="flex flex-wrap items-center gap-2 mb-2">
                              <span className="text-xs px-2 py-0.5 rounded border border-[#E8E8E4] text-[#6B6B6B]">
                                {surfaceLabel(f)}
                              </span>
                              <span className="text-xs text-[#6B6B6B]" data-testid="affected-pages">
                                {affectedPagesLabel(f)}
                              </span>
                              {data?.canRunFixAgent && (
                                <span className="text-xs text-[#9B9B9B]">Topic {f.topicId}</span>
                              )}
                            </div>
                            <p className="font-medium text-[#0F0F0F] leading-snug" data-testid="finding-title">
                              {f.title ?? f.ownerPlainEnglish}
                            </p>
                            {f.whyItMatters && (
                              <p className="text-sm text-[#333] leading-snug mt-1" data-testid="finding-why">
                                {f.whyItMatters}
                              </p>
                            )}
                            {(f.whyNotAutoFixed ||
                              group.key === 'needs') && (
                              <p className="text-xs text-amber-900 mt-2 bg-amber-50 border border-amber-100 rounded-md px-2 py-1.5">
                                {f.whyNotAutoFixed ??
                                  whyNotFixedOrFallback(f.verdict)}
                                {f.verdict ===
                                  'human-review-jurisdiction-not-set' && (
                                  <>
                                    {' '}
                                    <span
                                      className="underline text-amber-950"
                                      onClick={(e) => {
                                        e.preventDefault()
                                        e.stopPropagation()
                                        window.location.href =
                                          jurisdictionSettingsHref(
                                            data?.siteId ?? f.siteId,
                                          )
                                      }}
                                    >
                                      Open Sites settings
                                    </span>
                                  </>
                                )}
                              </p>
                            )}
                            {f.pageUrl && (
                              <p className="text-sm text-[#6B6B6B] mt-1 truncate">{f.pageUrl}</p>
                            )}
                            {f.ownerPlainEnglish && f.title && f.ownerPlainEnglish !== f.title && (
                              <p className="text-sm text-[#6B6B6B] mt-2 line-clamp-2">{f.ownerPlainEnglish}</p>
                            )}
                            {data?.canRunFixAgent && (
                              <details
                                className="mt-2"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <summary className="text-xs text-[#9B9B9B] cursor-pointer select-none">
                                  Engineering detail
                                </summary>
                                <p className="text-xs text-[#6B6B6B] leading-snug mt-1">{f.detail}</p>
                                <p className="font-mono text-xs text-[#6B6B6B] leading-snug mt-1">
                                  {f.kind} · {f.verdict}
                                </p>
                              </details>
                            )}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </section>
                ),
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
