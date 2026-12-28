import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'

export type RecoverableRun = {
  id: string
  prNumber: number | null
  prUrl: string | null
  createdAt: string
  status?: string
  phase?: string
  errorDetail?: string | null
}

/** A pull request the customer may have merged themselves: check it and record the proof. */
export function RecoverFixCard({
  run,
  busy,
  message,
  onCheck,
}: {
  run: RecoverableRun
  busy: boolean
  message: string | null
  onCheck: () => void
}) {
  return (
    <Card title="Did you merge this pull request?">
      <p className="max-w-[72ch] text-reading text-subtle">
        SEORANKO opened a pull request for this site and hasn&apos;t confirmed it live. If you merged it, check again to
        record the proof.
      </p>
      {run.errorDetail && run.status === 'failed' && (
        <p className="mt-2 text-secondary text-subtle">Last time it stopped with: {run.errorDetail}</p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button onClick={onCheck} disabled={busy}>
          {busy ? 'Checking…' : 'Check again'}
        </Button>
        {run.prNumber != null && run.prUrl && (
          <ButtonLink href={run.prUrl} external variant="secondary">
            Open pull request #{run.prNumber}
          </ButtonLink>
        )}
        {message && (
          <p role="status" className="text-secondary text-subtle">
            {message}
          </p>
        )}
      </div>
    </Card>
  )
}
