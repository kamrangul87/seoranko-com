import { fullDateTime } from '@/lib/fix-strategies/findings-ui/site-view'
import { Disclosure } from './Disclosure'

export type EvidenceRow = {
  url: string | null
  /** HTTP status SEORANKO received; null = not recorded for this check. */
  httpStatus: number | null
  /** The crawl never asked for this URL, so there is no status to show. */
  notRequested?: boolean
  checked: string
  seen: string
  when: string | null
}

/** The proof behind one claim, set in mono: URL, HTTP status, check, result, time. */
export function EvidenceTable({ row }: { row: EvidenceRow }) {
  const cells: Array<[string, string]> = [
    ['URL', row.url ?? 'Whole site'],
    ['HTTP status', row.httpStatus != null ? String(row.httpStatus) : row.notRequested ? 'Not requested in this crawl' : 'Not recorded'],
    ['Checked', row.checked],
    ['Seen', row.seen],
    ['When', fullDateTime(row.when)],
  ]
  return (
    <dl
      data-testid="evidence"
      data-print="keep"
      className="divide-y divide-line rounded-control border border-line bg-canvas font-evidence text-secondary"
    >
      {cells.map(([k, v]) => (
        <div key={k} className="grid gap-x-4 px-4 py-2.5 sm:grid-cols-[120px_1fr]">
          <dt className="text-subtle">{k}</dt>
          <dd className="min-w-0 break-words [overflow-wrap:anywhere]">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

export function EvidenceDrawer({ row, pages }: { row: EvidenceRow; pages?: string[] }) {
  return (
    <Disclosure label="Evidence" testId="evidence-drawer">
      <EvidenceTable row={row} />
      {pages && showsPages(pages, row.url) && <PageList pages={pages} />}
    </Disclosure>
  )
}

const MAX_LISTED = 50

/** Worth listing: several pages, or one that isn't the URL already shown. */
export function showsPages(pages: string[], url: string | null): boolean {
  return pages.length > 1 || (pages.length === 1 && pages[0] !== url)
}

export function PageList({ pages, title }: { pages: string[]; title?: string }) {
  return (
    <div className="mt-4">
      <p className="text-secondary font-medium">
        {title ?? `${pages.length.toLocaleString()} affected page${pages.length === 1 ? '' : 's'}`}
      </p>
      <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto font-evidence text-secondary text-subtle" tabIndex={0}>
        {pages.slice(0, MAX_LISTED).map((u) => (
          <li key={u} className="break-all">
            {u}
          </li>
        ))}
        {pages.length > MAX_LISTED && <li>and {(pages.length - MAX_LISTED).toLocaleString()} more</li>}
      </ul>
    </div>
  )
}
