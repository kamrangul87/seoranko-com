import { Icon } from './Icon'
import { STATUS_META, type StatusTone } from './status'

/** Colour + icon + words, always all three. `label` narrows the words, never the meaning. */
export function StatusChip({ status, label }: { status: StatusTone; label?: string }) {
  const meta = STATUS_META[status]
  return (
    <span
      data-status={status}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-secondary font-medium ${meta.chip}`}
    >
      <Icon name={status} className="h-4 w-4" />
      {label || meta.label}
    </span>
  )
}
