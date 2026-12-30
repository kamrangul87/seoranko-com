import { NextResponse } from 'next/server'
import { createSupabaseSsrClient } from '@/lib/supabase/ssr-client'
import { cookies } from 'next/headers'
import { getFindingsStore } from '@/lib/fix-strategies/findings-ui/crawl'
import { persistedToUiFinding } from '@/lib/fix-strategies/findings-ui/map-persisted'
import { fillMissingPageStatus } from '@/lib/fix-strategies/findings-ui/page-status'
import { scoreStoredFindings } from '@/lib/fix-strategies/findings-ui/stored-finding-rules'
import { latestFixRunItemForFinding } from '@/lib/fix-strategies/findings-ui/fix-run/latest-item'
import { isFixTypePaused } from '@/lib/fix-strategies/findings-ui/fix-run/failure-learning'
import { isFindingId } from '@/lib/fix-strategies/findings-ui/is-finding-id'
import { findOwnedSiteConnection } from '@/lib/site-connection-lookup'
import type { FixContext } from '@/lib/fix-strategies/findings-ui/finding-guidance'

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
 * Why a finding wasn't fixed depends on the site: its active connection
 * (only a code-repository connection gets automatic fixes today) and the
 * platform detected from its HTML on the latest crawl. Null on any error —
 * the page then shows the generic reason.
 */
async function loadFixContext(
  supabase: ReturnType<typeof authClient>,
  store: ReturnType<typeof getFindingsStore>,
  userId: string,
  siteId: string | null,
): Promise<FixContext | null> {
  if (!siteId) return null
  try {
    const [{ data: site }, runs] = await Promise.all([
      supabase.from('connected_sites').select('domain').eq('id', siteId).eq('user_id', userId).maybeSingle(),
      store.latestRunsForAudit({ siteId }),
    ])
    const domain = (site as { domain?: string } | null)?.domain
    const owned = domain ? await findOwnedSiteConnection(supabase, userId, `https://${domain}`) : null
    return {
      connection: owned?.cmsType ?? null,
      platform: runs.latest?.detectedPlatform ?? null,
    }
  } catch {
    return null
  }
}

export async function GET(
  _request: Request,
  { params }: { params: { id: string } },
) {
  const supabase = authClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!isFindingId(params.id)) {
    return NextResponse.json(
      { error: 'Finding id must be a UUID' },
      { status: 400 },
    )
  }

  // Read-only: never call updateFindingSourceResolution (or other writes) here.
  const store = getFindingsStore()
  const row = await store.getFinding(params.id)
  if (!row || row.userId !== user.id) {
    return NextResponse.json({ error: 'Finding not found' }, { status: 404 })
  }
  const scored = row.bucket === 'internal' ? undefined : scoreStoredFindings([row]).shown[0]
  if (!scored) {
    return NextResponse.json({ error: 'Finding not found' }, { status: 404 })
  }
  const [shown] = await fillMissingPageStatus(store, [scored])

  const evidence = await store.listEvidenceForFinding(row.id)
  const fixRunItem = await latestFixRunItemForFinding({
    findingId: params.id,
    userId: user.id,
  })
  const fixTypePaused = await isFixTypePaused(row.topicId, row.verdict)
  const fixContext = await loadFixContext(supabase, store, user.id, row.siteId)
  const finding = persistedToUiFinding(shown ?? scored, evidence, {
    fixFlow: fixRunItem
      ? { prUrl: fixRunItem.prUrl, prNumber: fixRunItem.prNumber }
      : null,
    fixTypePaused,
    fixContext,
    scopeEvidenceToFinding: true,
  })
  return NextResponse.json({ finding, fixRunItem })
}

/**
 * Mark / un-mark a human-review finding as OK (Needs you ↔ Reviewed and accepted).
 * Body: `{ accepted: boolean }`
 */
export async function PATCH(
  request: Request,
  { params }: { params: { id: string } },
) {
  const supabase = authClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!isFindingId(params.id)) {
    return NextResponse.json(
      { error: 'Finding id must be a UUID' },
      { status: 400 },
    )
  }

  let body: { accepted?: unknown }
  try {
    body = (await request.json()) as { accepted?: unknown }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  if (typeof body.accepted !== 'boolean') {
    return NextResponse.json(
      { error: 'accepted must be a boolean' },
      { status: 400 },
    )
  }

  const store = getFindingsStore()
  const row = await store.getFinding(params.id)
  if (!row || row.userId !== user.id) {
    return NextResponse.json({ error: 'Finding not found' }, { status: 404 })
  }
  if (row.bucket === 'internal') {
    return NextResponse.json({ error: 'Finding not found' }, { status: 404 })
  }
  if (row.surfaceClass !== 'human-review') {
    return NextResponse.json(
      { error: 'Only human-review findings can be marked OK' },
      { status: 400 },
    )
  }

  const updated = await store.setFindingAccepted({
    findingId: row.id,
    accepted: body.accepted,
    userId: user.id,
  })
  if (!updated) {
    return NextResponse.json({ error: 'Finding not found' }, { status: 404 })
  }

  const evidence = await store.listEvidenceForFinding(updated.id)
  const finding = persistedToUiFinding(updated, evidence)
  return NextResponse.json({ finding })
}
