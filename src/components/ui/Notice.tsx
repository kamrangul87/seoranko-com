import type { HTMLAttributes, ReactNode } from 'react'
import { Icon } from './Icon'
import { STATUS_META, type StatusTone } from './status'

/** A message about a status, inline on the page. Icon + words + colour, like StatusChip. */
export function Notice({
  status,
  title,
  children,
  action,
  className = '',
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  status: StatusTone
  title?: ReactNode
  action?: ReactNode
}) {
  const meta = STATUS_META[status]
  return (
    <div
      data-status={status}
      className={`flex flex-wrap items-start gap-x-4 gap-y-3 rounded-card p-4 ${meta.chip} ${className}`}
      {...rest}
    >
      <div className="flex min-w-0 flex-1 basis-64 gap-3">
        <Icon name={status} className="mt-0.5 h-5 w-5" />
        <div className="min-w-0 space-y-1 text-reading text-ink">
          {title && <p className={`font-semibold ${meta.text}`}>{title}</p>}
          {children}
        </div>
      </div>
      {action}
    </div>
  )
}
