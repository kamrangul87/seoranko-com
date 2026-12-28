import Link from 'next/link'
import type { ReactNode } from 'react'
import { Icon } from './Icon'

export function PageHeader({
  title,
  lead,
  actions,
  back,
  titleTestId,
}: {
  title: ReactNode
  lead?: ReactNode
  actions?: ReactNode
  back?: { href: string; label: string }
  titleTestId?: string
}) {
  return (
    <header>
      {back && (
        <Link
          href={back.href}
          data-print="hide"
          className="-ml-1 mb-3 inline-flex min-h-[40px] items-center gap-2 rounded-control px-1 text-secondary font-medium text-subtle hover:text-ink"
        >
          <Icon name="back" className="h-4 w-4" />
          {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0 max-w-[68ch]">
          <h1 className="break-words text-title-page font-semibold" data-testid={titleTestId}>
            {title}
          </h1>
          {lead && <p className="mt-2 text-reading text-subtle">{lead}</p>}
        </div>
        {actions && (
          <div data-print="hide" className="flex flex-wrap items-center gap-3">
            {actions}
          </div>
        )}
      </div>
    </header>
  )
}

/** Page body: 1120px column with the shell's gutters already applied. */
export function PageBody({ children, narrow }: { children: ReactNode; narrow?: boolean }) {
  return <div className={`space-y-8 ${narrow ? 'max-w-[760px]' : ''}`}>{children}</div>
}

export function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-title-section font-semibold">{children}</h2>
      {aside}
    </div>
  )
}
