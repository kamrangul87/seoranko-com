import type { ReactNode } from 'react'
import { Icon } from './Icon'

/** Collapsed-by-default detail. `onOpen` runs the first time it opens (lazy loads). */
export function Disclosure({
  label,
  children,
  open,
  onToggle,
  className = '',
  testId,
}: {
  label: ReactNode
  children: ReactNode
  open?: boolean
  onToggle?: (open: boolean) => void
  className?: string
  testId?: string
}) {
  return (
    <details
      className={`group ${className}`}
      open={open}
      data-testid={testId}
      onToggle={(e) => onToggle?.((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="inline-flex min-h-[40px] cursor-pointer select-none items-center gap-2 rounded-control text-secondary font-medium text-ink">
        <Icon name="chevron" className="h-4 w-4 -rotate-90 transition-transform group-open:rotate-0" />
        {label}
      </summary>
      <div className="pt-2">{children}</div>
    </details>
  )
}
