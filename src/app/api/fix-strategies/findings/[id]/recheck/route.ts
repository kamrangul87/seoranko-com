/**
 * POST: live re-check of one finding's URL ("May already be fixed: recrawl
 * to confirm"). One request to the site with the crawler identity, at most
 * once per LIVE_RECHECK_TTL_MS per finding. Display only: the finding is
 * resolved by the next crawl, never here.
 */
import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { createSupabaseSsrClient } from '@/lib/supabase/ssr-client'
import { getFindingsStore } from '@/lib/fix-strategies/findings-ui/crawl'
import { isFindingId } from '@/lib/fix-strategies/findings-ui/is-finding-id'
import { safeCrawlFetch } from '@/lib/fix-strategies/findings-ui/crawl/safe-crawl-fetch'
import {
  isFreshRecheck,
  recheckFindingLive,
  supportsLiveRecheck,
  type LiveRecheck,
} from '@/lib/fix-strategies/findings-ui/live-recheck'
import { isCurrentlyPresentFindingStatus } from '@/lib/fix-strategies/findings-ui/finding-status'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

function authClient() {
  const cookieStore = cookies()
  return createSupabaseSsrClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { cookies: { get: (name: string) => cookieStore.get(name)?.value } },
  )
}

export async function POST(_request: Request, { params }: { params: { id: string } }) {
  const supabase = authClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!isFindingId(params.id)) {
    return NextResponse.json({ error: 'Finding id must be a UUID' }, { status: 400 })
  }
  const store = getFindingsStore()
  const row = await store.getFinding(params.id)
  if (!row || row.userId !== user.id || row.bucket === 'internal') {
    return NextResponse.json({ error: 'Finding not found' }, { status: 404 })
  }
  if (!isCurrentlyPresentFindingStatus(row.status) || !supportsLiveRecheck(row.kind)) {
    return NextResponse.json({ liveRecheck: null, supported: false })
  }
  const stored = (row.evidenceValues?.liveRecheck ?? null) as LiveRecheck | null
  if (isFreshRecheck(stored)) return NextResponse.json({ liveRecheck: stored, supported: true, cached: true })

  const result = await recheckFindingLive(row, async (url) => {
    const r = await safeCrawlFetch(url, { timeoutMs: 10_000 })
    return r.ok ? { ok: true, status: r.status, text: r.text, headers: r.headers } : { ok: false, error: r.error }
  })
  if (result) await store.setFindingLiveRecheck(row.id, result as unknown as Record<string, unknown>)
  console.info('[finding-recheck]', { findingId: row.id, kind: row.kind, conditionGone: result?.conditionGone ?? null })
  return NextResponse.json({ liveRecheck: result, supported: true, cached: false })
}
