'use client'

import type { ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import { CrawlProgressPanel, FailedPages } from '@/components/CrawlProgressPanel'
import { RecoverFixCard } from '@/components/RecoverFixCard'
import { Button, ButtonLink, TextLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Disclosure } from '@/components/ui/Disclosure'
import { EmptyState } from '@/components/ui/EmptyState'
import { Field, Input } from '@/components/ui/Field'
import { IssueCard } from '@/components/ui/IssueCard'
import { Tag } from '@/components/ui/Tag'
import { AI_LABEL, jsOnlyEvidence } from '@/lib/fix-strategies/topic-75/copy'
import { Loading } from '@/components/ui/Loading'
import { Notice } from '@/components/ui/Notice'
import { PageBody, PageHeader, SectionTitle } from '@/components/ui/PageHeader'
import { withSite } from '@/components/ui/SitesContext'
import { jurisdictionSettingsHref } from '@/lib/compliance/jurisdiction'
import {
  CRAWL_STATUS_MESSAGES,
  crawlCoverageLine,
  postCrawlCheckLabel,
  skippedCheckLine,
} from '@/lib/fix-strategies/findings-ui/crawl/crawl-progress-ui'
import { summarizePartialCoverage } from '@/lib/fix-strategies/findings-ui/crawl/partial-coverage'
import {
  TONE_LABEL,
  cleanDetail,
  crawlLine,
  findingEvidence,
  gapLabel,
  groupProblems,
  leftAloneText,
  nextCrawlText,
  pageCounts,
  sinceLastCrawl,
  type Problem,
} from '@/lib/fix-strategies/findings-ui/site-view'
import type { FindingsListResponse, LeftAloneItem } from '@/lib/fix-strategies/findings-ui/types'
import { FixCard } from './fix-card'
import { useAudit } from './use-audit'

type Crawl = NonNullable<FindingsListResponse['crawl']>

export default function AuditPage() {
  const audit = useAudit()
  const { crawl, data, mode, site, statusState, startError } = audit
  const engineering = useSearchParams().get('view') === 'engineering'
  const detect = mode === 'detect'

  if (audit.sitesLoading) return <Loading label="Loading your site…" />
  if (engineering && !detect) {
    return <EngineeringView rows={data?.leftAlone ?? null} siteId={audit.siteId} owner={data?.canRunFixAgent === true} />
  }

  const problems = groupProblems(data?.findings ?? [])
  const blocks = problems.filter((p) => p.tone === 'blocks')
  const needs = problems.filter((p) => p.tone === 'needs')
  const accepted = problems.filter((p) => p.tone === 'info' && p.lead.acceptedAt)
  const info = problems.filter((p) => p.tone === 'info' && !p.lead.acceptedAt)
  const finished = Boolean(crawl?.status) && !audit.crawlActive
  const counts = crawl ? pageCounts(crawl) : null
  const clear = finished && blocks.length === 0 && needs.length === 0 && (counts?.checked ?? 0) > 0
  const changes = sinceLastCrawl(data?.whatChanged)?.filter((c) => c.count > 0) ?? []
  const when = crawl?.finishedAt ?? data?.crawledAt ?? null

  return (
    <PageBody>
      <PageHeader
        title="Audit"
        lead={
          detect
            ? 'Check any public URL. Nothing is connected or added to your account.'
            : 'What stops Google indexing your site, and what to do about each problem.'
        }
        actions={
          !detect && (
            <Button onClick={() => void audit.startCrawl()} disabled={!audit.canRun}>
              {audit.crawling ? 'Crawling…' : 'Run crawl'}
            </Button>
          )
        }
      />

      {detect && (
        <Card>
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              if (audit.canRun) void audit.startCrawl()
            }}
          >
            <div className="min-w-0 flex-1 basis-72">
              <Field label="Public URL">
                <Input
                  type="url"
                  inputMode="url"
                  placeholder="https://example.com"
                  value={audit.detectUrl}
                  onChange={(e) => audit.setDetectUrl(e.target.value)}
                  disabled={audit.crawling}
                />
              </Field>
            </div>
            <Button type="submit" className="min-h-[44px]" disabled={!audit.canRun}>
              {audit.crawling ? 'Crawling…' : 'Check this URL'}
            </Button>
          </form>
          {site ? (
            <Button variant="quiet" className="mt-2" disabled={audit.crawling} onClick={() => audit.setMode('connected')}>
              Back to {site.domain}
            </Button>
          ) : (
            <p className="mt-3 text-secondary text-subtle">
              To keep your results, <TextLink href="/dashboard/settings?add=1">add your first site</TextLink>.
            </p>
          )}
        </Card>
      )}

      {startError && !(startError.kind === 'expired' && statusState === 'expired') && (
        <Notice
          status="needs"
          role="alert"
          data-testid="crawl-start-error"
          action={startError.kind === 'expired' ? <ButtonLink href="/login">Sign in</ButtonLink> : undefined}
        >
          <p>{startError.message}</p>
        </Notice>
      )}
      {statusState === 'expired' && (
        <Notice
          status="needs"
          role="alert"
          title={`${CRAWL_STATUS_MESSAGES.expired}.`}
          action={<ButtonLink href="/login">Sign in</ButtonLink>}
        />
      )}
      {statusState === 'unavailable' && (
        <Notice
          status="needs"
          role="alert"
          title={`${CRAWL_STATUS_MESSAGES.unavailable}.`}
          action={<Button onClick={audit.reload}>Retry</Button>}
        />
      )}
      {audit.error && (
        <Notice status="needs" role="alert">
          <p>{audit.error}</p>
        </Notice>
      )}

      {statusState === 'ok' && audit.crawlActive && (
        <p className="text-reading text-subtle">A crawl is already running: cancel it to start again.</p>
      )}
      {crawl && (audit.crawlStillWorking || crawl.status === 'cancelled') && (
        <CrawlProgressPanel crawl={crawl} onCancel={() => void audit.cancelCrawl()} cancelling={audit.cancelling} />
      )}
      {audit.crawlStalled && crawl?.runId && (
        <Notice
          status="needs"
          title="The crawl stopped making progress."
          action={
            <Button onClick={() => void audit.retryStalledCrawl()} disabled={audit.crawling}>
              Retry
            </Button>
          }
        >
          <p>It was stopped after 15 minutes without a new page.</p>
        </Notice>
      )}

      {finished && crawl && (
        <p className="text-reading tabular-nums text-subtle" data-testid="crawl-line">
          {crawlLine(crawl)}
        </p>
      )}
      {finished && crawl && crawl.status !== 'cancelled' && <FailedPages crawl={crawl} />}

      {(audit.loading || audit.crawling) && (
        <Loading
          testId="findings-loading"
          label={
            audit.crawling
              ? data
                ? 'Crawling. Results update as pages are checked…'
                : 'Crawling your site…'
              : data
                ? 'Updating results…'
                : 'Loading results…'
          }
        />
      )}

      {audit.completeWithErrors && crawl && <MissingChecks crawl={crawl} />}
      {audit.showPartialBanner && crawl && <PartialCoverage crawl={crawl} />}

      {clear && counts && (
        <EmptyState
          testId="clean-state"
          status="live"
          statusLabel="Nothing blocking"
          title="Nothing is blocking Google on the pages we checked."
        >
          <p>
            SEORANKO checked {counts.checked.toLocaleString()} of {counts.found.toLocaleString()} pages it found.
            {!detect && ` ${nextCrawlText(data?.nextCrawlAt, data?.crawlSkipReason) ?? ''}`}
          </p>
        </EmptyState>
      )}

      {!audit.loading && !audit.crawling && !audit.error && statusState === 'ok' && !crawl?.status && !detect && (
        <EmptyState
          title="Run the first crawl"
          action={
            <Button onClick={() => void audit.startCrawl()} disabled={!audit.canRun}>
              Run crawl
            </Button>
          }
        >
          <p>SEORANKO reads your public pages the way a search engine does, then lists the problems it finds here.</p>
        </EmptyState>
      )}

      {blocks.length > 0 && <ProblemSection title="Blocks indexing" problems={blocks} when={when} siteId={data?.siteId} />}
      {needs.length > 0 && <ProblemSection title="Needs you" problems={needs} when={when} siteId={data?.siteId} />}

      {!detect && data && crawl?.status && <FixCard audit={audit} />}
      {!detect && !audit.fixRun && audit.recoverableRuns.length > 0 && (
        <RecoverFixCard
          run={audit.recoverableRuns[0]!}
          busy={Boolean(audit.recoveringRunId)}
          message={audit.recoverMessage}
          onCheck={() => void audit.recoverRun(audit.recoverableRuns[0]!.id)}
        />
      )}

      {finished && changes.length > 0 && (
        <p className="text-reading" data-testid="changes">
          <span className="font-semibold">Since last crawl: </span>
          {changes.map((c) => `${c.count} ${c.label.toLowerCase()}`).join(', ')}.
        </p>
      )}

      {accepted.length > 0 && (
        <Disclosure label={`Reviewed and accepted by you (${accepted.length})`}>
          <ProblemList problems={accepted} when={when} />
        </Disclosure>
      )}

      {data && finished && data.counts.informational > 0 && (
        <section className="border-t border-line pt-6">
          <Disclosure
            testId="informational"
            open={audit.includeInformational}
            onToggle={(open) => {
              if (open !== audit.includeInformational) audit.setIncludeInformational(open)
            }}
            label={`Informational (${data.counts.informational}): doesn't stop Google indexing your site`}
          >
            {info.length > 0 ? (
              <ProblemList problems={info} when={when} />
            ) : (
              <p className="text-reading text-subtle">{audit.loading ? 'Loading…' : 'Nothing to show.'}</p>
            )}
          </Disclosure>
        </section>
      )}

      {crawl && crawl.coverageNotes.some((n) => n.code === 'not_measured') && (
        <div data-testid="not-measured">
          <Disclosure label="Some things couldn't be measured. That isn't a problem with your site.">
            <ul className="list-disc space-y-1 pl-5 text-reading text-subtle">
              {Array.from(
                new Set(
                  crawl.coverageNotes
                    .filter((n) => n.code === 'not_measured')
                    .map((n) => cleanDetail(n.detail) ?? 'One check had no clear answer.'),
                ),
              ).map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          </Disclosure>
        </div>
      )}

      <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-line pt-6">
        {!detect && (
          <Button variant="quiet" disabled={audit.crawling} onClick={() => audit.setMode('detect')}>
            Check a public URL instead
          </Button>
        )}
        {!detect && finished && (
          <ButtonLink
            variant="quiet"
           
            href={withSite('/dashboard/findings?view=engineering', audit.siteId)}
          >
            What SEORANKO checked and left alone
          </ButtonLink>
        )}
      </div>
    </PageBody>
  )
}

function ProblemSection({
  title,
  problems,
  when,
  siteId,
}: {
  title: string
  problems: Problem[]
  when: string | null
  siteId?: string | null
}) {
  return (
    <section>
      <SectionTitle>
        {title} <span className="font-normal tabular-nums text-subtle">{problems.length}</span>
      </SectionTitle>
      <ProblemList problems={problems} when={when} siteId={siteId} />
    </section>
  )
}

function ProblemList({ problems, when, siteId }: { problems: Problem[]; when: string | null; siteId?: string | null }) {
  return (
    <div className="space-y-4">
      {problems.map((p) => {
        const f = p.lead
        return (
          <IssueCard
            key={p.key}
            href={`/dashboard/findings/${f.id}`}
            status={p.tone}
            statusLabel={f.acceptedAt ? 'Accepted' : TONE_LABEL[p.tone]}
            title={p.title}
            why={f.whyItMatters}
            affected={p.affected}
            whatToDo={f.whatToDo}
            evidence={findingEvidence(f, when)}
            pages={p.pages}
          >
            {jsOnlyEvidence(f.kind, f.evidenceValues) && (
              <div className="mt-3">
                <Tag>{AI_LABEL}</Tag>
              </div>
            )}
            <JurisdictionLink verdict={f.verdict} siteId={siteId ?? f.siteId} />
            {p.findings.length > 1 && (
              <Disclosure className="mt-2" label={`${p.findings.length} separate places`}>
                <ul className="space-y-1">
                  {p.findings.slice(0, 50).map((x) => {
                    const e = findingEvidence(x, when)
                    return (
                      <li key={x.id}>
                        <TextLink href={`/dashboard/findings/${x.id}`} className="break-all font-evidence text-secondary">
                          {e.url ?? x.title ?? 'Whole site'}
                        </TextLink>
                      </li>
                    )
                  })}
                </ul>
              </Disclosure>
            )}
          </IssueCard>
        )
      })}
    </div>
  )
}

function JurisdictionLink({ verdict, siteId }: { verdict: string; siteId?: string | null }): ReactNode {
  if (verdict !== 'human-review-jurisdiction-not-set') return null
  return (
    <p className="mt-2 text-reading">
      <TextLink href={jurisdictionSettingsHref(siteId)}>Set the country on the Sites page</TextLink>
    </p>
  )
}

function MissingChecks({ crawl }: { crawl: Crawl }) {
  const errors = crawl.postCrawlErrors ?? []
  const phases = Array.from(new Set(errors.map((e) => e.phase)))
  return (
    <Notice status="info" title={crawlCoverageLine(crawl)} data-testid="complete-with-errors">
      <p>Every page was checked and its results are below. These site-wide checks are missing:</p>
      <ul className="list-disc space-y-1 pl-5">
        {phases.map((phase) => {
          const e = errors.find((x) => x.phase === phase)!
          return (
            <li key={phase}>
              {/^not run/.test(e.reason)
                ? `${postCrawlCheckLabel(phase)} didn't run: results for it aren't included`
                : skippedCheckLine(phase)}
            </li>
          )
        })}
      </ul>
    </Notice>
  )
}

function PartialCoverage({ crawl }: { crawl: Crawl }) {
  const { checked, found, missed } = pageCounts(crawl)
  const summary = summarizePartialCoverage(crawl.coverageNotes, {
    urlsFound: crawl.urlsFound,
    urlsCrawled: crawl.urlsCrawled,
    urlsFailed: crawl.urlsFailed,
    urlsClientOnly: crawl.urlsClientOnly,
  })
  if (summary.isPlanLimit) {
    return (
      <Notice
        status="info"
        title={`Your plan's page limit was reached: ${checked.toLocaleString()} of ${found.toLocaleString()} pages checked.`}
        action={
          <ButtonLink href="/dashboard/billing" variant="secondary">
            See plans
          </ButtonLink>
        }
      >
        <p>The results below cover only the pages this crawl checked.</p>
      </Notice>
    )
  }
  return (
    <Notice
      status="info"
      title={
        missed > 0
          ? `${missed.toLocaleString()} of ${found.toLocaleString()} pages ${missed === 1 ? "wasn't" : "weren't"} fully checked.`
          : 'Some of this crawl is incomplete.'
      }
    >
      <p>The results below cover only the pages this crawl checked. Open problems on the other pages stay open.</p>
      {summary.buckets.length > 0 && (
        <ul className="space-y-2">
          {summary.buckets
            .filter((b) => b.code !== 'not_measured')
            .map((b) => (
              <li key={b.code}>
                <span className="font-medium">{gapLabel(b.code)}</span>
                {b.urls.length > 0 && (
                  <ul className="font-evidence text-secondary">
                    {b.urls.slice(0, 10).map((u) => (
                      <li key={u} className="break-all">
                        {u}
                      </li>
                    ))}
                    {b.urls.length > 10 && <li>and {b.urls.length - 10} more</li>}
                  </ul>
                )}
              </li>
            ))}
        </ul>
      )}
    </Notice>
  )
}

/** Behind one link: the checks that ended in "nothing to change", with the reason. */
function EngineeringView({ rows, siteId, owner }: { rows: LeftAloneItem[] | null; siteId: string; owner: boolean }) {
  return (
    <PageBody narrow>
      <PageHeader
        back={{ href: withSite('/dashboard/findings', siteId), label: 'Audit' }}
        title="Checked and left alone"
        lead="Things SEORANKO looked at in this crawl and decided not to change, with the reason. None of them needs anything from you."
      />
      {rows == null ? (
        <Loading label="Loading…" />
      ) : rows.length === 0 ? (
        <Card>
          <p className="text-reading text-subtle">Nothing was left alone in this crawl.</p>
        </Card>
      ) : (
        <Card padded={false}>
          <ul className="divide-y divide-line">
            {rows.map((r) => (
              <li key={r.verdict} className="flex items-baseline justify-between gap-6 px-5 py-4">
                <div className="min-w-0">
                  <p className="text-reading">{leftAloneText(r)}</p>
                  {owner && (
                    <p className="mt-1 break-all font-evidence text-secondary text-subtle">
                      {r.verdict}
                      {r.topicIds.length > 0 ? `, topic ${r.topicIds.join(', ')}` : ''}
                    </p>
                  )}
                </div>
                <span className="whitespace-nowrap text-secondary tabular-nums text-subtle">
                  {r.count >= 500 ? '500 or more' : r.count.toLocaleString()} time{r.count === 1 ? '' : 's'}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </PageBody>
  )
}
