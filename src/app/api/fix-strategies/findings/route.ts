import { NextResponse } from 'next/server'
import { createSupabaseSsrClient } from '@/lib/supabase/ssr-client'
import { cookies } from 'next/headers'
import {
  CRAWL_URL_CHUNK_SIZE,
  failAbandonedCrawlRuns,
  getFindingsStore,
} from '@/lib/fix-strategies/findings-ui/crawl'
import { normalizePublicOrigin } from '@/lib/fix-strategies/findings-ui/crawl/normalize-public-origin'
import {
  buildWhatChangedDigest,
  pickPreviousTerminalRunId,
} from '@/lib/fix-strategies/findings-ui/crawl/what-changed'
import {
  aggregateLeftAlone,
  persistedToUiFinding,
} from '@/lib/fix-strategies/findings-ui/map-persisted'
import type { FindingsListResponse } from '@/lib/fix-strategies/findings-ui/types'
import type { CrawlRunRecord } from '@/lib/fix-strategies/findings-ui/crawl/constants'
import { canRunFixAgent } from '@/lib/fix-strategies/findings-ui/fix-run/master-gate'
import {
  fixTypeKey,
  loadPausedFixTypeSet,
} from '@/lib/fix-strategies/findings-ui/fix-run/failure-learning'
import { countsForViewer } from '@/lib/fix-strategies/findings-ui/customer-counts'
import { ownerFacingFindingCounts } from '@/lib/fix-strategies/findings-ui/list-groups'

export const dynamic = 'force-dynamic'

function authClient() {
  const cookieStore = cookies()
  return createSupabaseSsrClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return cookieStore.get(name)?.value
        },
      },
    },
  )
}

/**
 * GET /api/fix-strategies/findings?siteId=…
 * Detect-only: ?detectOrigin=https://example.com (no connected site)
 * Optional: informational=1
 * Internal-bucket rows are never returned.
 */
/** Crawl run → UI payload (both connected and detect-only scopes). */
function crawlPayload(latest: CrawlRunRecord): NonNullable<FindingsListResponse['crawl']> {
  return {
    runId: latest.id,
    status: latest.status,
    isPartial: latest.isPartial,
    coverageNotes: latest.coverageNotes,
    urlsFound: latest.urlsFound || latest.urlsDiscovered,
    urlsDiscovered: latest.urlsDiscovered,
    urlsCrawled: latest.urlsCrawled,
    urlsFailed: latest.urlsFailed ?? 0,
    urlsClientOnly: latest.urlsClientOnly ?? 0,
    urlCap: latest.urlCap ?? null,
    chunkSize: latest.chunkSize || CRAWL_URL_CHUNK_SIZE,
    pagesRendered: latest.pagesRendered ?? 0,
    pagesRenderFailed: latest.pagesRenderFailed ?? 0,
    totalRenderTimeMs: latest.totalRenderTimeMs ?? 0,
    updatedAt: latest.updatedAt ?? null,
    startedAt: latest.startedAt ?? null,
    finishedAt: latest.finishedAt ?? null,
    errorDetail: latest.errorDetail ?? null,
    progressPhase: latest.progressPhase ?? null,
    urlsQueued: latest.urlsQueued ?? 0,
    partialReason: latest.partialReason ?? null,
    lastProgressAt: latest.lastProgressAt ?? null,
    invariantViolation: latest.invariantViolation ?? null,
    pagesSanitised: latest.pagesSanitised ?? 0,
    urlsDetectorFailed: latest.urlsDetectorFailed ?? 0,
    cancelledAt: latest.cancelledAt ?? null,
    postCrawlPhase: latest.postCrawlPhase ?? null,
    postCrawlErrors: (latest.postCrawlErrors ?? []).map((e) => ({ phase: e.phase, reason: e.reason })),
  }
}

/** One line per Audit GET (acceptance: under 1 s; 24 Dec it timed out at 8 s). */
function logAuditGetTiming(t: { scope: 'site' | 'detect'; runsMs: number; totalMs: number; findings: number }) {
  const line = { ...t, slow: t.totalMs > 1000 }
  if (line.slow) console.warn('[findings-get] timing', line)
  else console.info('[findings-get] timing', line)
}

export async function GET(request: Request) {
  const requestStarted = Date.now()
  const supabase = authClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId')
  const detectOriginRaw = url.searchParams.get('detectOrigin')
  const includeInformational = url.searchParams.get('informational') === '1'
  const store = getFindingsStore()

  if (detectOriginRaw && !siteId) {
    const origin = normalizePublicOrigin(detectOriginRaw)
    if (!origin) {
      return NextResponse.json(
        { error: 'A valid public detectOrigin is required' },
        { status: 400 },
      )
    }
    const scope = { userId: user.id, detectOrigin: origin }
    const t0 = Date.now()
    await failAbandonedCrawlRuns(store, await store.listActiveRuns(scope))
    // Two bounded reads (LIMIT 1 each, light columns) — never the run history.
    const { latest, recentTerminals } = await store.latestRunsForAudit(scope)
    const runsMs = Date.now() - t0
    const rows = await store.listFindings({
      detectOrigin: origin,
      userId: user.id,
      includeInformational,
    })
    const counts = await store.counts({
      detectOrigin: origin,
      userId: user.id,
    })

    const paused = await loadPausedFixTypeSet()
    const evidenceRows = await store.listEvidenceForFindingIds(rows.map((r) => r.id))
    const evidenceByFinding = new Map<string, typeof evidenceRows>()
    for (const ev of evidenceRows) {
      if (!ev.findingId) continue
      const list = evidenceByFinding.get(ev.findingId) ?? []
      list.push(ev)
      evidenceByFinding.set(ev.findingId, list)
    }
    const findings = rows.map((row) =>
      persistedToUiFinding(row, evidenceByFinding.get(row.id) ?? [], {
        fixTypePaused: paused.has(fixTypeKey(row.topicId, row.verdict)),
      }),
    )

    const terminal =
      latest &&
      (latest.status === 'complete' || latest.status === 'partial')
    const whatChanged = terminal
      ? buildWhatChangedDigest({
          currentRunId: latest.id,
          previousRunId: pickPreviousTerminalRunId(recentTerminals, latest.id),
          findings: rows,
        })
      : null
    logAuditGetTiming({ scope: 'detect', runsMs, totalMs: Date.now() - requestStarted, findings: rows.length })

    const body: FindingsListResponse = {
      origin,
      crawledAt: latest?.finishedAt ?? latest?.startedAt ?? null,
      demo: false,
      siteId: null,
      canRunFixAgent: canRunFixAgent(user.email),
      crawl: latest ? crawlPayload(latest) : null,
      whatChanged,
      counts: countsForViewer(
        ownerFacingFindingCounts({ counts, findings: rows }),
        user.email,
      ),
      findings,
      leftAlone: aggregateLeftAlone(findings),
    }
    return NextResponse.json(body)
  }

  if (!siteId) {
    return NextResponse.json(
      { error: 'siteId or detectOrigin is required' },
      { status: 400 },
    )
  }

  const { data: site, error: siteErr } = await supabase
    .from('connected_sites')
    .select('id, domain, brand')
    .eq('id', siteId)
    .eq('user_id', user.id)
    .maybeSingle()

  if (siteErr || !site) {
    return NextResponse.json({ error: 'Site not found' }, { status: 404 })
  }

  const t0 = Date.now()
  await failAbandonedCrawlRuns(store, await store.listActiveRuns({ siteId }))
  // Two bounded reads (LIMIT 1 each, light columns) — never the run history
  // (24 Dec: select=* over every run timed out at 8 s under crawl load).
  const { latest, recentTerminals } = await store.latestRunsForAudit({ siteId })
  const runsMs = Date.now() - t0
  const rows = await store.listFindings({ siteId, includeInformational })
  const counts = await store.counts({ siteId })

  const paused = await loadPausedFixTypeSet()
  const evidenceRows = await store.listEvidenceForFindingIds(rows.map((r) => r.id))
  const evidenceByFinding = new Map<string, typeof evidenceRows>()
  for (const ev of evidenceRows) {
    if (!ev.findingId) continue
    const list = evidenceByFinding.get(ev.findingId) ?? []
    list.push(ev)
    evidenceByFinding.set(ev.findingId, list)
  }
  const findings = rows.map((row) =>
    persistedToUiFinding(row, evidenceByFinding.get(row.id) ?? [], {
      fixTypePaused: paused.has(fixTypeKey(row.topicId, row.verdict)),
    }),
  )

  const origin = `https://${String(site.domain).replace(/^www\./, '')}`

  const terminal =
    latest &&
    (latest.status === 'complete' || latest.status === 'partial')
  const whatChanged = terminal
    ? buildWhatChangedDigest({
        currentRunId: latest.id,
        previousRunId: pickPreviousTerminalRunId(recentTerminals, latest.id),
        findings: rows,
      })
    : null
  logAuditGetTiming({ scope: 'site', runsMs, totalMs: Date.now() - requestStarted, findings: rows.length })

  const body: FindingsListResponse = {
    origin,
    crawledAt: latest?.finishedAt ?? latest?.startedAt ?? null,
    demo: false,
    siteId,
    canRunFixAgent: canRunFixAgent(user.email),
    crawl: latest ? crawlPayload(latest) : null,
    whatChanged,
    counts: countsForViewer(
      ownerFacingFindingCounts({ counts, findings: rows }),
      user.email,
    ),
    findings,
    leftAlone: aggregateLeftAlone(findings),
  }

  return NextResponse.json(body)
}
