import type { ReactNode } from 'react'
import { StatusChip } from './StatusChip'
import type { StatusTone } from './status'

export type Coverage = {
  checked: number
  /** Of the checked pages, how many a blocking problem affects. */
  blocked: number
  found: number
}

/**
 * The first thing on a site's page: one sentence that answers "is anything
 * stopping Google?", with the pages it is based on drawn to scale underneath.
 */
export function VerdictBanner({
  status,
  statusLabel,
  site,
  verdict,
  detail,
  coverage,
  action,
}: {
  status: StatusTone
  statusLabel?: string
  site: string
  verdict: string
  detail?: ReactNode
  coverage?: Coverage | null
  action?: ReactNode
}) {
  return (
    <section data-testid="verdict" className="rounded-card bg-ink p-6 text-surface sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 break-all font-evidence text-secondary text-on-ink">{site}</p>
        <StatusChip status={status} label={statusLabel} />
      </div>
      <h1 className="mt-6 max-w-[24ch] text-title-page font-semibold sm:max-w-[30ch] lg:text-headline">
        {verdict}
      </h1>
      {(detail || action) && (
        <div className="mt-4 flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
          {detail && <div className="max-w-[62ch] text-reading text-on-ink">{detail}</div>}
          {action}
        </div>
      )}
      {coverage && coverage.found > 0 && <CoverageStrip {...coverage} />}
    </section>
  )
}

function CoverageStrip({ checked, blocked, found }: Coverage) {
  const pct = (n: number) => `${(Math.max(0, n) / Math.max(found, checked, 1)) * 100}%`
  const clear = Math.max(0, checked - blocked)
  const unchecked = Math.max(0, found - checked)
  const parts = [
    blocked > 0 ? `${blocked.toLocaleString()} affected by a blocking problem` : null,
    `${clear.toLocaleString()} checked with nothing blocking Google`,
    unchecked > 0 ? `${unchecked.toLocaleString()} not checked` : null,
  ].filter((x): x is string => Boolean(x))
  return (
    <div className="mt-8">
      <div
        role="img"
        aria-label={`Of ${found.toLocaleString()} pages found: ${parts.join(', ')}.`}
        className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-line-on-ink"
      >
        {blocked > 0 && <span className="min-w-[6px] bg-blocks" style={{ width: pct(blocked) }} />}
        <span className="bg-surface" style={{ width: pct(clear) }} />
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-secondary text-on-ink">
        {parts.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </div>
  )
}
