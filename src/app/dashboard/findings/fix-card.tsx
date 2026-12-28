'use client'

import { Button, ButtonLink, TextLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Notice } from '@/components/ui/Notice'
import { StatusChip } from '@/components/ui/StatusChip'
import { shouldShowFixMySiteButton } from '@/lib/fix-strategies/findings-ui/fix-run/master-gate'
import { itemUiStep } from '@/lib/fix-strategies/findings-ui/fix-run/phases'
import { fixItemTone } from '@/lib/fix-strategies/findings-ui/fix-view'
import type { useAudit } from './use-audit'

type Audit = ReturnType<typeof useAudit>

/** What can be fixed automatically on this site, and the fix in progress. */
export function FixCard({ audit }: { audit: Audit }) {
  const { fixCard, fixRun, fixError, fixRunning, readyFindings, data } = audit
  const canRun = shouldShowFixMySiteButton(data?.canRunFixAgent === true)
  if (audit.githubConnected === null) return null
  const message = fixCard.kind === 'platform_unsupported' || fixCard.kind === 'connect_github' ? fixCard.message : null
  const showRun = canRun && (fixCard.showButton || fixRun || fixError)
  if (!message && !showRun) return null

  return (
    <Card
      data-testid="fix-my-site"
      title={message ? 'Fixing this site' : 'Fix my site'}
      aside={
        canRun && fixCard.showButton ? (
          <Button onClick={() => void audit.startFixMySite()} disabled={fixRunning}>
            {fixRunning
              ? 'Fixing…'
              : `Fix my site (${readyFindings.length} fix${readyFindings.length === 1 ? '' : 'es'})`}
          </Button>
        ) : fixCard.kind === 'connect_github' ? (
          <ButtonLink href="/dashboard/settings" variant="secondary">
            Connect for fixes
          </ButtonLink>
        ) : undefined
      }
    >
      {message ? (
        <p className="max-w-[72ch] text-reading text-subtle" data-testid="fix-my-site-message">
          {message}
        </p>
      ) : (
        <p className="max-w-[72ch] text-reading text-subtle">
          SEORANKO opens one pull request with a separate change for each fix. You review it before anything goes live.
        </p>
      )}
      {fixError && (
        <Notice status="needs" role="alert" className="mt-4" data-testid="fix-run-error">
          <p>
            {fixError}
            {fixError === 'A fix run is already in progress' && fixRun?.id && (
              <>
                {'. '}
                <a
                  href={`#fix-run-${fixRun.id}`}
                  className="font-medium underline underline-offset-4"
                  data-testid="fix-run-already-link"
                >
                  View it
                </a>
              </>
            )}
          </p>
        </Notice>
      )}
      {fixRun && (
        <div id={`fix-run-${fixRun.id}`} className="mt-5 border-t border-line pt-5">
          <p className="text-reading font-semibold">{fixRun.progressLabel || 'Fix in progress'}</p>
          <ul className="mt-3 divide-y divide-line rounded-control border border-line">
            {fixRun.items.map((item, i) => {
              const f = data?.findings.find((x) => x.id === item.findingId)
              return (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1 basis-60">
                    <TextLink href={`/dashboard/findings/${item.findingId}`}>{f?.title ?? `Fix ${i + 1}`}</TextLink>
                    {item.failureReason && <p className="text-secondary text-subtle">{item.failureReason}</p>}
                  </div>
                  <StatusChip
                    status={fixItemTone(item.status)}
                    label={itemUiStep(item.status as Parameters<typeof itemUiStep>[0])}
                  />
                </li>
              )
            })}
          </ul>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {fixRun.canApproveMerge && (
              <Button onClick={() => void audit.approveAndMerge()}>Approve and merge</Button>
            )}
            {fixRun.prUrl && (
              <ButtonLink href={fixRun.prUrl} external variant="secondary">
                Open pull request #{fixRun.prNumber}
              </ButtonLink>
            )}
            {fixRun.phase === 'done' && fixRun.summary && (
              <p className="text-secondary text-subtle">
                Finished: {fixRun.summary.verifiedLive} verified live
                {fixRun.summary.failed ? `, ${fixRun.summary.failed} failed` : ''}
              </p>
            )}
          </div>
        </div>
      )}
    </Card>
  )
}
