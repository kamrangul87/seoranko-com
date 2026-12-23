import type { ShellEvidence } from './shell'

export type RenderMode = 'http' | 'rendered' | 'render_failed'

/** Which HTML a page's content verdicts were judged on. */
export type VerdictSource = 'raw' | 'rendered'

/** Which HTML representation a detector judges. */
export type DetectorRepresentation = 'raw' | 'rendered' | 'both'

export type PageRenderEvidence = {
  url: string
  renderMode: RenderMode
  rawHtmlHash: string
  renderedHtmlHash: string | null
  renderNeeded: boolean
  renderNeededReasons: string[]
  rawHtml: string
  /** Populated when renderMode === 'rendered'. */
  renderedHtml: string | null
  renderError: string | null
  /** Wall-clock ms spent in headless render (0 when skipped). */
  renderTookMs: number
  /** Raw shell signal + rendered comparison (text length, mount node, title, h1). */
  shell?: ShellEvidence
  /** rendered when content detectors judged the rendered DOM; raw otherwise. */
  verdictSource?: VerdictSource
}
