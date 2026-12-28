import Link from 'next/link'
import type { ReactNode } from 'react'
import { EvidenceDrawer, type EvidenceRow } from './EvidenceDrawer'
import { StatusChip } from './StatusChip'
import type { StatusTone } from './status'

export function affectedPagesText(n: number): string {
  return `Affects ${n.toLocaleString()} page${n === 1 ? '' : 's'}`
}

export function IssueCard({
  href,
  status,
  statusLabel,
  title,
  why,
  affected,
  whatToDo,
  evidence,
  pages,
  children,
}: {
  href: string
  status: StatusTone
  statusLabel?: string
  title: string
  why?: string | null
  affected: number
  whatToDo?: string | null
  evidence: EvidenceRow
  pages?: string[]
  children?: ReactNode
}) {
  return (
    <article data-testid="issue-card" className="rounded-card border border-line bg-surface p-5 sm:p-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <StatusChip status={status} label={statusLabel} />
        <span className="text-secondary tabular-nums text-subtle" data-testid="affected-pages">
          {affectedPagesText(affected)}
        </span>
      </div>
      <h3 className="mt-3 text-title-card font-semibold" data-testid="finding-title">
        <Link href={href} className="rounded-control underline-offset-4 hover:underline">
          {title}
        </Link>
      </h3>
      {why && (
        <p className="mt-1 max-w-[72ch] text-reading text-subtle" data-testid="finding-why">
          {why}
        </p>
      )}
      {whatToDo && (
        <p className="mt-4 max-w-[72ch] text-reading" data-testid="what-to-do">
          <span className="font-semibold">What to do: </span>
          {whatToDo}
        </p>
      )}
      {children}
      <div className="mt-3">
        <EvidenceDrawer row={evidence} pages={pages} />
      </div>
    </article>
  )
}

/** One line per problem: the overview's short list. */
export function IssueRow({
  href,
  status,
  title,
  affected,
}: {
  href: string
  status: StatusTone
  title: string
  affected: number
}) {
  return (
    <li>
      <Link
        href={href}
        className="flex min-h-[64px] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4 hover:bg-canvas sm:px-6"
      >
        <span className="min-w-0 flex-1 basis-64 text-reading font-medium">{title}</span>
        <span className="flex items-center gap-4">
          <span className="text-secondary tabular-nums text-subtle">{affectedPagesText(affected)}</span>
          <StatusChip status={status} />
        </span>
      </Link>
    </li>
  )
}
