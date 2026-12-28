import type { ReactNode } from 'react'

/** A neutral label that isn't a status: "Default site", "Active plan". */
export function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center whitespace-nowrap rounded-full border border-line-strong px-2.5 py-0.5 text-secondary font-medium text-ink">
      {children}
    </span>
  )
}
