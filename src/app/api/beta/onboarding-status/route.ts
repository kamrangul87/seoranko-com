import { NextResponse } from 'next/server'
import { createSupabaseSsrClient } from '@/lib/supabase/ssr-client'
import { createSupabaseJsClient } from '@/lib/supabase/js-client'
import { cookies } from 'next/headers'
import { getFindingsStore } from '@/lib/fix-strategies/findings-ui/crawl'
import { loadShownFindings } from '@/lib/fix-strategies/findings-ui/shown-findings'
import { countsForViewer } from '@/lib/fix-strategies/findings-ui/customer-counts'
import {
  isFirstCrawlComplete,
  isTerminalFindingsRunStatus,
} from '@/lib/beta/first-crawl'

export const dynamic = 'force-dynamic'

type StepId = 'site' | 'github' | 'gsc' | 'crawl' | 'finding' | 'verified'

/**
 * GET — honest beta onboarding checklist from stored evidence (no fabricated progress).
 * Also returns crawlSummary (open findings buckets + last crawl date) when a
 * findings crawl exists for the user's first connected site — used by Overview.
 */
export async function GET() {
  try {
    const cookieStore = cookies()
    const authClient = createSupabaseSsrClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { cookies: { get: (name: string) => cookieStore.get(name)?.value } },
    )
    const {
      data: { user },
    } = await authClient.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const supabase = createSupabaseJsClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false } },
    )

    const [sites, github, gscActive, gscExpired, crawls, verified] = await Promise.all([
      supabase
        .from('connected_sites')
        .select('id')
        .eq('user_id', user.id)
        .order('created_at', { ascending: true })
        .limit(1),
      supabase
        .from('site_connections')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .eq('cms_type', 'github')
        .eq('is_active', true),
      supabase
        .from('gsc_connections')
        .select('id, site_id, property_url, last_sync_at, last_error', { count: 'exact' })
        .eq('user_id', user.id)
        .eq('status', 'active'),
      supabase
        .from('gsc_connections')
        .select('id, site_id, property_url, last_sync_at, last_error')
        .eq('user_id', user.id)
        .in('status', ['expired', 'revoked']),
      supabase
        .from('index_diagnosis_runs')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id),
      // Verified fix = a fix_outcomes row with a production verification.
      supabase
        .from('fix_outcomes')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .not('production_verified_at', 'is', null),
    ])

    // Finding reviewed ≈ any fix run or Link Graph audit for this user
    const [attempts, linkAudits] = await Promise.all([
      supabase
        .from('fix_strategies_runs')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id),
      supabase
        .from('link_graph_audits')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id),
    ])

    const firstSiteId = (sites.data?.[0]?.id as string | undefined) ?? null
    const siteDone = Boolean(firstSiteId)
    const githubDone = (github.count ?? 0) > 0
    const gscDone = (gscActive.count ?? 0) > 0
    const expiredRows = gscExpired.data || []

    let findingsTerminalRunCount = 0
    let crawlSummary: {
      lastCrawlAt: string | null
      openFindings: { actionable: number; informational: number; internal: number }
    } | null = null
    if (firstSiteId) {
      try {
        const store = getFindingsStore()
        const runs = await store.listRunsForSite(firstSiteId)
        findingsTerminalRunCount = runs.filter((r) =>
          isTerminalFindingsRunStatus(r.status),
        ).length
        const latest = runs[0] ?? null
        if (latest) {
          const openFindings = countsForViewer(
            { ...(await loadShownFindings(store, { siteId: firstSiteId })).counts, internal: 0 },
            user.email,
          )
          crawlSummary = {
            lastCrawlAt: latest.finishedAt ?? latest.startedAt ?? null,
            openFindings,
          }
        }
      } catch (summaryErr) {
        console.warn('[beta/onboarding-status] findings crawl lookup skipped', summaryErr)
      }
    }

    const crawlDone = isFirstCrawlComplete({
      indexDiagnosisRunCount: crawls.count ?? 0,
      findingsTerminalRunCount,
    })
    const findingDone = (attempts.count ?? 0) > 0 || (linkAudits.count ?? 0) > 0 || crawlDone
    const verifiedDone = (verified.count ?? 0) > 0

    let gscLabel = 'GSC connected'
    let gscDetail: string | undefined = gscDone
      ? undefined
      : 'Connect Search Console to see Google’s last recorded view.'
    let gscHref = '/dashboard/settings/search-console'
    let gscActionLabel: string | undefined

    if (!gscDone && expiredRows.length > 0) {
      const first = expiredRows[0] as {
        site_id: string
        property_url: string | null
        last_sync_at: string | null
        last_error: string | null
      }
      const { data: expiredSite } = await supabase
        .from('connected_sites')
        .select('domain')
        .eq('id', first.site_id)
        .maybeSingle()
      const siteName = expiredSite?.domain || first.property_url || 'your site'
      const lastSync = first.last_sync_at
        ? new Date(first.last_sync_at).toLocaleDateString()
        : 'never'
      gscLabel = 'GSC expired — reconnect'
      gscDetail = `${siteName}: last successful sync ${lastSync}. Re-authorize Google Search Console — Sync cannot renew a dead refresh token.${
        first.last_error ? ` Last error: ${first.last_error}` : ''
      }`
      gscHref = `/dashboard/settings/search-console?siteId=${encodeURIComponent(first.site_id)}&gsc=reconnect`
      gscActionLabel = 'Reconnect'
    }

    const steps: Array<{
      id: StepId
      label: string
      href: string
      done: boolean
      detail?: string
      actionLabel?: string
    }> = [
      {
        id: 'site',
        label: 'Site connected',
        href: '/dashboard/settings',
        done: siteDone,
        detail: siteDone ? undefined : 'Add the domain you manage.',
      },
      {
        id: 'github',
        label: 'GitHub connected',
        href: '/dashboard/settings',
        done: githubDone,
        detail: githubDone
          ? undefined
          : 'Connect GitHub write access for Fix Agent (beta primary path).',
      },
      {
        id: 'gsc',
        label: gscLabel,
        href: gscHref,
        done: gscDone,
        detail: gscDetail,
        actionLabel: gscActionLabel,
      },
      {
        id: 'crawl',
        label: 'First crawl complete',
        href: '/dashboard/findings',
        done: crawlDone,
        detail: crawlDone ? undefined : 'Run Audit on a live URL.',
      },
      {
        id: 'finding',
        label: 'First finding reviewed',
        href: '/dashboard/findings',
        done: findingDone,
        detail: findingDone ? undefined : 'Open findings from Audit.',
      },
      {
        id: 'verified',
        label: 'First fix verified',
        href: '/dashboard/findings',
        done: verifiedDone,
        detail: verifiedDone
          ? undefined
          : 'Approve a deterministic fix and wait for live re-crawl match.',
      },
    ]

    return NextResponse.json({
      ok: true,
      steps,
      complete: steps.every((s) => s.done),
      crawlSummary,
    })
  } catch (err) {
    console.error('[beta/onboarding-status]', err)
    return NextResponse.json({ error: 'Failed to load onboarding status' }, { status: 500 })
  }
}
