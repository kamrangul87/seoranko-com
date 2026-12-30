import type { ReactNode } from 'react'

/** One number. Tiles sit in a MetricRow, which draws a single card around them. */
export function MetricTile({
  label,
  value,
  detail,
}: {
  label: string
  /** null = not known yet; shown as words, never as 0. */
  value: ReactNode | null
  detail?: ReactNode
}) {
  return (
    <div className="flex flex-col bg-surface p-4 sm:p-5">
      <dt className="min-h-[40px] text-secondary font-medium text-subtle sm:min-h-0">{label}</dt>
      <dd className="mt-2">
        {value == null ? (
          <span className="block text-title-section font-semibold text-subtle">Not known</span>
        ) : (
          <span className="block text-headline font-semibold tabular-nums">{value}</span>
        )}
        {detail && <span className="mt-1 block text-secondary text-subtle">{detail}</span>}
      </dd>
    </div>
  )
}

export function MetricRow({ children, tiles = 4 }: { children: ReactNode; tiles?: 2 | 4 }) {
  return (
    <dl
      className={`grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line ${tiles === 4 ? 'xl:grid-cols-4' : ''}`}
    >
      {children}
    </dl>
  )
}
