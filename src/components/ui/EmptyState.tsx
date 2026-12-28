import type { ReactNode } from 'react'
import { StatusChip } from './StatusChip'
import type { StatusTone } from './status'

export function EmptyState({
  title,
  children,
  action,
  status,
  statusLabel,
  testId,
}: {
  title: string
  children?: ReactNode
  action?: ReactNode
  /** Only when the empty state is itself a result (nothing blocking = checked and clear). */
  status?: StatusTone
  statusLabel?: string
  testId?: string
}) {
  return (
    <section data-testid={testId} className="rounded-card border border-line bg-surface px-6 py-10 sm:px-10 sm:py-14">
      {status && (
        <div className="mb-4">
          <StatusChip status={status} label={statusLabel} />
        </div>
      )}
      <h2 className="max-w-[32ch] text-title-section font-semibold">{title}</h2>
      {children && <div className="mt-3 max-w-[62ch] space-y-3 text-reading text-subtle">{children}</div>}
      {action && <div className="mt-6 flex flex-wrap items-center gap-3">{action}</div>}
    </section>
  )
}
