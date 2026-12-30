'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { EmailAlertsOff } from '@/components/EmailAlertsOff'
import { ReadableByCrawlers } from '@/components/ReadableByCrawlers'
import { MonitorAlerts, useMonitor } from '@/components/MonitorAlerts'
import { ButtonLink, Button, TextLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { IssueRow } from '@/components/ui/IssueCard'
import { MetricRow, MetricTile } from '@/components/ui/MetricTile'
import { Notice } from '@/components/ui/Notice'
import { PageBody, SectionTitle } from '@/components/ui/PageHeader'
import { useSites, withSite } from '@/components/ui/SitesContext'
import { Loading } from '@/components/ui/Loading'
import { useToast } from '@/components/ui/Toast'
import { VerdictBanner } from '@/components/ui/VerdictBanner'
import { DASHBOARD_OVERVIEW_COPY as COPY } from '@/lib/dashboard-overview-copy'
import {
  CRAWL_STATUS_MESSAGES,
  CRAWL_STATUS_POLL_MS,
  crawlStatusStateFor,
  type CrawlStatusState,
} from '@/lib/fix-strategies/findings-ui/crawl/crawl-progress-ui'
import {
  groupProblems,
  nextCrawlText,
  pageCounts,
  plainDuration,
  sinceLastCrawl,
  siteVerdict,
} from '@/lib/fix-strategies/findings-ui/site-view'
import type { FindingsListResponse } from '@/lib/fix-strategies/findings-ui/types'
import { getSupabaseClient } from '@/lib/supabase-client'

const MAX_PROBLEMS = 10

export default function SiteOverviewPage() {
  const { sites, site, loading } = useSites()
  const toast = useToast()

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('password_updated') === '1') {
      toast(COPY.passwordUpdated, { testId: 'password-updated' })
      // Drop the query so a refresh doesn't show it again.
      window.history.replaceState({}, '', '/dashboard')
    }
  }, [toast])

  if (loading) return <Loading label="Loading your site…" />
  if (sites.length === 0 || !site) return <FirstSite />
  return <Overview key={site.id} siteId={site.id} domain={site.domain} />
}

function FirstSite() {
  return (
    <EmptyState
      testId="no-sites"
      title={COPY.empty.title}
      action={
        <>
          <ButtonLink href="/dashboard/settings?add=1">{COPY.empty.action}</ButtonLink>
          <ButtonLink href="/dashboard/findings" variant="quiet">
            {COPY.empty.secondary}
          </ButtonLink>
        </>
      }
    >
      <p>{COPY.empty.lead}</p>
      <p>{COPY.empty.how}</p>
    </EmptyState>
  )
}

function Overview({ siteId, domain }: { siteId: string; domain: string }) {
  const [data, setData] = useState<FindingsListResponse | null>(null)
  const [state, setState] = useState<CrawlStatusState>('loading')
  const [verified, setVerified] = useState<number | null>(null)
  const monitor = useMonitor(siteId)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/fix-strategies/findings?siteId=${encodeURIComponent(siteId)}`)
      const next = crawlStatusStateFor(res.status)
      if (next === 'ok') setData((await res.json()) as FindingsListResponse)
      setState(next)
    } catch {
      setState('unavailable')
    }
  }, [siteId])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    let cancelled = false
    void getSupabaseClient()
      .from('fix_strategies_run_items')
      .select('id, fix_strategies_runs!inner(site_id)', { count: 'exact', head: true })
      .eq('status', 'verified_live')
      .eq('fix_strategies_runs.site_id', siteId)
      .then(({ count, error }: { count: number | null; error: unknown }) => {
        if (!cancelled) setVerified(error ? null : count)
      })
    return () => {
      cancelled = true
    }
  }, [siteId])

  const crawl = data?.crawl ?? null
  const running = crawl?.status === 'queued' || crawl?.status === 'running'
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => void load(), CRAWL_STATUS_POLL_MS)
    return () => clearInterval(id)
  }, [running, load])

  if (state === 'loading') return <Loading label={`Loading ${domain}…`} />
  if (state !== 'ok' && !data) {
    return (
      <Notice
        status="needs"
        role="alert"
        title={`${CRAWL_STATUS_MESSAGES[state === 'expired' ? 'expired' : 'unavailable']}.`}
        action={
          state === 'expired' ? (
            <ButtonLink href="/login">Sign in</ButtonLink>
          ) : (
            <Button onClick={() => void load()}>Try again</Button>
          )
        }
      />
    )
  }

  const problems = groupProblems(data?.findings ?? [])
  const open = problems.filter((p) => p.tone === 'blocks' || p.tone === 'needs')
  const blocking = problems.filter((p) => p.tone === 'blocks')
  const v = siteVerdict(crawl, problems)
  const counts = crawl ? pageCounts(crawl) : null
  const changes = sinceLastCrawl(data?.whatChanged)
  const nextCrawl = nextCrawlText(data?.nextCrawlAt, data?.crawlSkipReason)
  const audit = withSite('/dashboard/findings', siteId)
  const finished = crawl?.finishedAt ? new Date(crawl.finishedAt) : null
  const took = plainDuration(crawl?.startedAt, crawl?.finishedAt)

  return (
    <PageBody>
      {monitor.view && (
        <EmailAlertsOff
          view={monitor.view}
          busy={monitor.busy}
          onTurnOn={() => void monitor.act('PATCH', { emails: true }, 'Email alerts are on again.')}
        />
      )}
      <VerdictBanner
        status={v.status}
        statusLabel={v.statusLabel}
        site={domain}
        verdict={v.verdict}
        detail={v.detail}
        coverage={v.coverage}
        action={
          <ButtonLink href={audit} variant="secondary" className="border-surface">
            {open.length > 0
              ? 'See what to do'
              : running
                ? 'Watch progress'
                : crawl?.status
                  ? 'Open the audit'
                  : COPY.firstCrawl.action}
          </ButtonLink>
        }
      />

      {crawl?.status && counts && (
        <MetricRow>
          <MetricTile
            label={COPY.metrics.pages}
            value={counts.checked.toLocaleString()}
            detail={`of ${counts.found.toLocaleString()} found`}
          />
          <MetricTile
            label={COPY.metrics.blocking}
            value={running ? null : blocking.length.toLocaleString()}
            detail={running ? 'Known when the crawl finishes' : 'Open now, grouped by type'}
          />
          <MetricTile label={COPY.metrics.verified} value={verified?.toLocaleString() ?? null} detail="All time, this site" />
          <MetricTile
            label={COPY.metrics.last}
            value={
              finished
                ? finished.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
                : running
                  ? 'Now'
                  : null
            }
            detail={
              finished
                ? `${finished.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}${took ? `, took ${took}` : ''}`
                : undefined
            }
          />
        </MetricRow>
      )}

      {crawl?.status && nextCrawl && (
        <p data-testid="next-crawl" className="text-reading text-subtle">
          {nextCrawl}
          {data?.crawlSkipReason === 'not_in_plan' && (
            <>
              {' '}
              <TextLink href="/dashboard/billing">See plans with a weekly crawl</TextLink>
            </>
          )}
        </p>
      )}

      <MonitorAlerts siteId={siteId} monitor={monitor} />

      {crawl?.status && !running && (
        <div className="grid items-start gap-8 lg:grid-cols-[1fr_320px]">
          <section>
            <SectionTitle
              aside={
                open.length > MAX_PROBLEMS && (
                  <Link href={audit} className="text-secondary font-medium underline underline-offset-4">
                    See all {open.length}
                  </Link>
                )
              }
            >
              {COPY.problems.title}
            </SectionTitle>
            <Card padded={false}>
              {open.length > 0 ? (
                <ul className="divide-y divide-line">
                  {open.slice(0, MAX_PROBLEMS).map((p) => (
                    <IssueRow
                      key={p.key}
                      href={p.findings.length === 1 ? `/dashboard/findings/${p.lead.id}` : audit}
                      status={p.tone}
                      title={p.title}
                      affected={p.affected}
                    />
                  ))}
                </ul>
              ) : (
                <div className="space-y-1 p-5 text-reading sm:p-6">
                  <p>{COPY.problems.none}</p>
                  {data && data.counts.informational > 0 && (
                    <p className="text-subtle">
                      {`${data.counts.informational} smaller point${data.counts.informational === 1 ? '' : 's'} that ${data.counts.informational === 1 ? "doesn't" : "don't"} affect indexing ${data.counts.informational === 1 ? 'is' : 'are'} in the audit.`}
                    </p>
                  )}
                </div>
              )}
            </Card>
          </section>

          <section>
            <SectionTitle>{COPY.changes.title}</SectionTitle>
            <Card padded={false}>
              {changes ? (
                <dl className="divide-y divide-line">
                  {changes.map((c) => (
                    <div key={c.key} className="flex items-baseline justify-between gap-4 px-5 py-3">
                      <dt>
                        <span className="block text-reading font-medium">{c.label}</span>
                        <span className="block text-secondary text-subtle">{c.help}</span>
                      </dt>
                      <dd className="text-title-section font-semibold tabular-nums">{c.count.toLocaleString()}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="p-5 text-reading text-subtle">{COPY.changes.noEarlier}</p>
              )}
            </Card>
          </section>
        </div>
      )}

      {crawl?.status && monitor.view && <ReadableByCrawlers view={monitor.view} />}
    </PageBody>
  )
}
