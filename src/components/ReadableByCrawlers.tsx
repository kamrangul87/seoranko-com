import { Card } from '@/components/ui/Card'
import { SectionTitle } from '@/components/ui/PageHeader'
import { Disclosure } from '@/components/ui/Disclosure'
import { MetricRow, MetricTile } from '@/components/ui/MetricTile'
import { RawRenderedTable } from '@/components/ui/RawRenderedTable'
import { StatusChip } from '@/components/ui/StatusChip'
import type { ReadablePage } from '@/lib/crawl-render/readability'
import { comparisonRows } from '@/lib/fix-strategies/topic-75/copy'
import { AI_CRAWLERS } from '@/lib/monitor/constants'
import { pathOf } from '@/lib/monitor/copy'
import type { MonitorView } from '@/lib/monitor/view-types'

const STATE = {
  readable: { status: 'live', label: 'Readable' },
  not_readable: { status: 'needs', label: 'AI crawlers may not see this' },
  not_compared: { status: 'info', label: 'Not compared' },
} as const

/** The key pages as a crawler that runs no JavaScript gets them. */
export function ReadableByCrawlers({
  view,
}: {
  view: Pick<MonitorView, 'readable' | 'aiBlockedByChoice' | 'watchingSince'>
}) {
  const pages = view.readable?.pages ?? []
  const readable = pages.filter((p) => p.state === 'readable').length
  const unknown = pages.filter((p) => p.state === 'not_compared').length
  const blocked = view.aiBlockedByChoice
  return (
    <section data-testid="readable-by-crawlers">
      <SectionTitle>Readable by crawlers</SectionTitle>
      <div className="space-y-4">
        <MetricRow tiles={2}>
          <MetricTile
            label="AI crawlers can read"
            value={pages.length === unknown ? null : `${readable} of ${pages.length}`}
            detail={
              pages.length === unknown
                ? 'Known after the next crawl'
                : `key page${pages.length === 1 ? '' : 's'}${unknown ? `, ${unknown} not compared` : ''}`
            }
          />
          <MetricTile
            label="Allowed in robots.txt"
            value={view.watchingSince ? `${AI_CRAWLERS.length - blocked.length} of ${AI_CRAWLERS.length}` : null}
            detail={
              !view.watchingSince
                ? 'Known after the first monitoring check'
                : blocked.length
                  ? `AI crawlers. Blocked: ${blocked.join(', ')}`
                  : 'AI crawlers'
            }
          />
        </MetricRow>
        {pages.length > 0 && (
          <Card padded={false}>
            <ul className="divide-y divide-line">
              {pages.map((p) => (
                <KeyPage key={p.url} page={p} />
              ))}
            </ul>
          </Card>
        )}
        <p className="max-w-[72ch] text-secondary text-subtle">
          Not every crawler runs JavaScript. A key page counts as readable when its text and links are already in the HTML
          your server sends. Key pages are your homepage and the pages you monitor.
        </p>
      </div>
    </section>
  )
}

function KeyPage({ page }: { page: ReadablePage }) {
  const { raw, rendered, state } = page
  const same = raw && rendered ? new Map(comparisonRows(raw, rendered).map((r) => [r.label, r.same])) : null
  const match = (label: string) => (same?.get(label) ? 'same' : 'different')
  return (
    <li className="px-5 py-4 sm:px-6" data-testid="key-page">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <span className="min-w-0 break-all text-reading font-medium">{pathOf(page.url) === '/' ? 'Homepage' : pathOf(page.url)}</span>
        <StatusChip status={STATE[state].status} label={STATE[state].label} />
      </div>
      <p className="mt-1 text-secondary tabular-nums text-subtle">
        {raw && rendered
          ? `${raw.words.toLocaleString('en-US')} words in the HTML, ${rendered.words.toLocaleString('en-US')} after JavaScript. Title ${match('Title')}, main heading ${match('Main heading (H1)')}, links ${same?.get('Internal links') ? 'present' : 'missing'}.`
          : raw
            ? `${raw.words.toLocaleString('en-US')} words in the HTML. The last crawl didn’t compare it with the page after JavaScript.`
            : 'The last crawl has no comparison for this page.'}
      </p>
      {raw && (
        <Disclosure label="Evidence" className="mt-1" testId="readable-evidence">
          <RawRenderedTable raw={raw} rendered={rendered} />
        </Disclosure>
      )}
    </li>
  )
}
