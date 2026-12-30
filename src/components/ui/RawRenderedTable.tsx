import type { PageFacts } from '@/lib/crawl-render/page-facts'
import { comparisonRows } from '@/lib/fix-strategies/topic-75/copy'

/** One page without and with JavaScript, side by side, set in mono. */
export function RawRenderedTable({ raw, rendered }: { raw: PageFacts; rendered: PageFacts | null }) {
  return (
    <div className="overflow-x-auto rounded-control border border-line bg-canvas" tabIndex={0} data-testid="raw-rendered">
      <table className="w-full min-w-[520px] table-fixed text-left font-evidence text-secondary">
        <thead>
          <tr className="border-b border-line align-bottom">
            <td className="w-[150px] px-4 py-2.5" />
            <th scope="col" className="px-4 py-2.5 font-medium">
              HTML your server sends
            </th>
            <th scope="col" className="px-4 py-2.5 font-medium">
              After JavaScript
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {comparisonRows(raw, rendered).map((r) => (
            <tr key={r.label} className="align-top">
              <th scope="row" className="px-4 py-2.5 font-normal text-subtle">
                {r.label}
                {!r.same && <span className="block font-medium text-ink">Differs</span>}
              </th>
              <td className="px-4 py-2.5 [overflow-wrap:anywhere]">{r.raw}</td>
              <td className="px-4 py-2.5 [overflow-wrap:anywhere]">{r.rendered}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
