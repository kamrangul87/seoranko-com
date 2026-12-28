'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import type { ManualFixPayload, ManualFixSnippet } from '@/lib/index-diagnosis/types'
import { developerSnippetsFromFix } from '@/lib/index-diagnosis/manual-fixes'
import { applyPasteAndFix } from '@/lib/manual-paste-fix'
import {
  PLATFORM_LABELS,
  platformRedirectSteps,
  removeDeadLinkGuidance,
  type ManualFixPlatform,
} from '@/lib/manual-fix-platform-steps'
import { copyToClipboard, downloadTextFile, manualFixToText } from '@/lib/copy-export'
import { FIX_AGENT_DEVELOPER_FALLBACK } from '@/lib/developer-snippet-placements'

function CopyButton({
  label,
  getText,
  className = 'text-secondary px-2 py-0.5 rounded bg-ink text-surface hover:opacity-90',
}: {
  label: string
  getText: () => string
  className?: string
}) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    const ok = await copyToClipboard(getText())
    if (ok) {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }

  return (
    <button type="button" onClick={() => void copy()} className={className}>
      {copied ? 'Copied' : label}
    </button>
  )
}

function SnippetBlock({ snippet, showCopy = true }: { snippet: ManualFixSnippet; showCopy?: boolean }) {
  const fullText = [snippet.placementBefore, snippet.content, snippet.placementAfter].filter(Boolean).join('\n\n')

  return (
    <div className="border border-line rounded-control overflow-hidden bg-canvas">
      <div className="flex items-center justify-between gap-2 px-2 py-1.5 bg-surface border-b border-line">
        <span className="text-secondary font-medium text-ink">{snippet.label}</span>
        {showCopy && <CopyButton label="Copy" getText={() => fullText} />}
      </div>
      {snippet.placementBefore && (
        <div className="text-secondary text-ink px-2 py-2 bg-needs-bg border-b border-line whitespace-pre-wrap">
          {snippet.placementBefore}
        </div>
      )}
      <pre className="text-secondary font-evidence p-2 overflow-x-auto whitespace-pre-wrap break-all text-subtle max-h-64 overflow-y-auto bg-surface">
        {snippet.content}
      </pre>
      {snippet.placementAfter && (
        <div className="text-secondary text-subtle px-2 py-2 border-t border-line whitespace-pre-wrap">
          {snippet.placementAfter}
        </div>
      )}
    </div>
  )
}

function PasteAndFixSection({
  fix,
  variant = 'default',
}: {
  fix: ManualFixPayload
  variant?: 'default' | 'canonical'
}) {
  const [html, setHtml] = useState('')
  const [output, setOutput] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [summary, setSummary] = useState<string | null>(null)
  const [suggestedLine, setSuggestedLine] = useState<string | null>(null)

  if (!fix.contentFixKind) return null

  const placeholder =
    fix.contentFixKind === 'sitemap_entries'
      ? 'Paste your existing sitemap.xml here…'
      : variant === 'canonical'
        ? 'Paste your page HTML or just the <head> section here…'
        : 'Paste your page HTML (or just the <head> section) here…'

  const introText =
    variant === 'canonical'
      ? 'Paste your page\'s HTML (or just the <head> section) below. We return the same content with only the canonical tag corrected — nothing else invented.'
      : 'Paste your actual page content below. We return the same content with only the detected issue corrected — nothing invented.'

  function runFix() {
    setError(null)
    setSummary(null)
    setSuggestedLine(null)
    const result = applyPasteAndFix({
      html,
      fixKind: fix.contentFixKind!,
      canonicalUrl: fix.canonicalSelfUrl,
      sitemapEntries: fix.sitemapEntriesRaw,
    })
    if (!result.ok) {
      setOutput(null)
      setError(result.error || 'Could not apply fix.')
      setSuggestedLine(result.suggestedManualLine || null)
      return
    }
    setOutput(result.html)
    setSummary(result.summary)
  }

  const downloadName =
    variant === 'canonical' ? 'canonical-fixed.html' : `paste-fix-${fix.contentFixKind}.html`

  return (
    <div className="border border-line rounded-control p-3 bg-canvas space-y-2">
      <div className="text-secondary font-medium text-ink">Paste and fix (no coding required)</div>
      <p className="text-secondary text-subtle">{introText}</p>
      {variant === 'canonical' && fix.canonicalSelfUrl && (
        <p className="text-secondary text-ink">
          Correct canonical URL (from this crawl):{' '}
          <code className="font-evidence bg-surface px-1 rounded">{fix.canonicalSelfUrl}</code>
        </p>
      )}
      <textarea
        value={html}
        onChange={(e) => setHtml(e.target.value)}
        placeholder={placeholder}
        rows={6}
        className="w-full text-secondary font-evidence border border-line rounded-control p-2 bg-surface"
      />
      <button
        type="button"
        onClick={runFix}
        disabled={!html.trim()}
        className="min-h-[40px] text-secondary px-3 py-1.5 rounded-control bg-ink text-surface disabled:opacity-50"
      >
        Apply fix to my content
      </button>
      {error && (
        <div className="space-y-2">
          <p className="text-secondary text-needs">{error}</p>
          {suggestedLine && (
            <div className="border border-line rounded-control p-2 bg-needs-bg space-y-1">
              <code className="text-secondary font-evidence break-all block">{suggestedLine}</code>
              <CopyButton label="Copy line" getText={() => suggestedLine} />
            </div>
          )}
        </div>
      )}
      {summary && <p className="text-secondary text-ink">{summary}</p>}
      {output && (
        <div className="space-y-1">
          <div className="flex flex-wrap gap-2">
            <CopyButton label="Copy fixed content" getText={() => output} />
            <button
              type="button"
              onClick={() => downloadTextFile(downloadName, output)}
              className="text-secondary px-2 py-0.5 rounded border border-line bg-surface hover:bg-canvas"
            >
              Download
            </button>
          </div>
          <pre className="text-secondary font-evidence p-2 bg-surface border rounded-control max-h-64 overflow-auto whitespace-pre-wrap break-all">
            {output}
          </pre>
        </div>
      )}
    </div>
  )
}

function resolveDefaultPlatform(connectedPlatform?: string | null): ManualFixPlatform {
  const raw = (connectedPlatform || '').trim().toLowerCase()
  if (raw === 'github') return 'developer'
  if (raw === 'wordpress' || raw === 'shopify' || raw === 'wix' || raw === 'squarespace') {
    return raw
  }
  return 'wordpress'
}

function visiblePlatforms(connectedPlatform?: string | null): ManualFixPlatform[] {
  const raw = (connectedPlatform || '').trim().toLowerCase()
  if (raw === 'github') return ['developer']
  return Object.keys(PLATFORM_LABELS) as ManualFixPlatform[]
}

function PlatformStepsSection({
  fix,
  connectedPlatform,
}: {
  fix: ManualFixPayload
  connectedPlatform?: string | null
}) {
  const [platform, setPlatform] = useState<ManualFixPlatform>(() =>
    resolveDefaultPlatform(connectedPlatform),
  )

  useEffect(() => {
    setPlatform(resolveDefaultPlatform(connectedPlatform))
  }, [connectedPlatform])

  const tabs = visiblePlatforms(connectedPlatform)

  const platformSteps = useMemo(() => {
    if (!fix.redirectTargets?.length) return []
    const steps: string[] = []
    for (const t of fix.redirectTargets) {
      if (platform === 'developer') continue
      if (fix.fixType === 'non_200') {
        steps.push(
          removeDeadLinkGuidance(platform, t.fromUrl, t.inboundFrom || []),
          '',
          platformRedirectSteps(platform, t),
        )
      } else {
        steps.push(platformRedirectSteps(platform, t))
      }
    }
    return steps.filter(Boolean)
  }, [fix, platform])

  if (!fix.redirectTargets?.length) return null
  if (fix.fixMode === 'content' && !fix.redirectTargets.length) return null

  return (
    <div className="space-y-2">
      <div className="text-secondary font-medium text-ink">How to fix on your platform</div>
      <div className="flex flex-wrap gap-1">
        {tabs.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setPlatform(p)}
            className={`text-secondary px-2 py-1 rounded-control border ${
              platform === p
                ? 'bg-ink text-surface border-ink'
                : 'bg-surface text-subtle border-line'
            }`}
          >
            {PLATFORM_LABELS[p]}
          </button>
        ))}
      </div>

      {platform !== 'developer' && platformSteps.length > 0 && (
        <div className="space-y-2">
          {platformSteps.map((step, i) => (
            <SnippetBlock
              key={`step-${i}`}
              snippet={{ id: `platform-${i}`, label: PLATFORM_LABELS[platform], kind: 'guidance', content: step }}
            />
          ))}
        </div>
      )}

      {platform === 'developer' && (
        <div className="space-y-2">
          <div className="text-secondary text-ink bg-canvas border border-line rounded-control px-3 py-2">
            {FIX_AGENT_DEVELOPER_FALLBACK}
          </div>
          <p className="text-secondary text-subtle">
            Technical snippets below include which file to edit, where to put the code, and what to do after saving.
            Hand this to your developer if you are not comfortable editing config files yourself.
          </p>
          {developerSnippetsFromFix(fix).map((s) => (
            <SnippetBlock key={s.id} snippet={s} />
          ))}
        </div>
      )}
    </div>
  )
}

export function ManualFixPanel({
  fix,
  connectedPlatform,
}: {
  fix: ManualFixPayload
  siteId?: string
  connectedPlatform?: string | null
}) {

  const exportText = useMemo(
    () =>
      manualFixToText(fix, {
        platform: 'full export',
        platformSteps: fix.redirectTargets?.map((t) => t.evidence) || [],
      }),
    [fix],
  )

  if (fix.fixType === 'sitemap_gap') {
    const href = `/dashboard/sitemap?domain=${encodeURIComponent(fix.sitemapDomain || '')}`
    return (
      <div className="mt-3 pt-3 border-t border-line space-y-2">
        <p className="text-secondary text-subtle">{fix.evidenceCitation}</p>
        {fix.linkedOnlyHighlight && fix.linkedOnlyHighlight.length > 0 && (
          <ul className="text-secondary font-evidence text-subtle space-y-0.5 max-h-32 overflow-y-auto">
            {fix.linkedOnlyHighlight.map((u) => (
              <li key={u} className="break-all">
                {u}
              </li>
            ))}
          </ul>
        )}
        <p className="text-secondary text-ink">
          Sitemaps list URLs for crawlers — they do not contain page content. Use the Sitemap Generator to build a
          complete, valid sitemap.xml from your crawl data.
        </p>
        <Link
          href={href}
          className="min-h-[40px] inline-flex items-center text-secondary px-3 py-1.5 rounded-control bg-ink text-surface"
        >
          Open Sitemap Generator
        </Link>
      </div>
    )
  }

  if (fix.fixType === 'duplicate_cohort') {
    return (
      <div className="mt-3 pt-3 border-t border-line space-y-2">
        <p className="text-secondary text-subtle">{fix.evidenceCitation}</p>
        {fix.briefContext && (
          <p className="text-secondary text-ink">
            Shared topic: <span className="font-medium">{fix.briefContext.sharedTopic}</span>
            {fix.briefContext.pageSummaries.length > 0 && (
              <>
                {' '}
                — overlapping pages:{' '}
                {fix.briefContext.pageSummaries
                  .slice(0, 3)
                  .map((p) => p.title || p.slugLabel)
                  .join(', ')}
              </>
            )}
          </p>
        )}
        <p className="text-secondary text-ink">
          Near-duplicate content needs strategist guidance — not auto-generated copy.
        </p>
      </div>
    )
  }

  return (
    <div className="mt-3 pt-3 border-t border-line space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <CopyButton label="Copy all" getText={() => exportText} />
        <button
          type="button"
          onClick={() => downloadTextFile(`manual-fix-${fix.fixType}.txt`, exportText)}
          className="text-secondary px-2 py-0.5 rounded border border-line bg-surface hover:bg-canvas"
        >
          Download .txt
        </button>
      </div>

      <p className="text-secondary text-subtle">{fix.evidenceCitation}</p>

      {fix.fixType === 'canonical' ? (
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="text-reading font-medium text-ink">
              Option A: Fix the canonical tag directly (paste and fix)
            </div>
            {(fix.fixMode === 'content' || fix.fixMode === 'hybrid') && fix.contentFixKind && (
              <PasteAndFixSection fix={fix} variant="canonical" />
            )}
          </div>

          {(fix.fixMode === 'infrastructure' || fix.fixMode === 'hybrid') && fix.redirectTargets && (
            <div className="space-y-2 border-t border-line pt-3">
              <div className="text-reading font-medium text-ink">
                Option B: Set up a redirect instead (technical)
              </div>
              <p className="text-secondary text-subtle">
                Prefer sending {fix.redirectTargets[0]?.fromUrl} to {fix.redirectTargets[0]?.toUrl} with a 301
                redirect? Use your platform below, or hand the developer snippets to someone with file access.
              </p>
              <PlatformStepsSection fix={fix} connectedPlatform={connectedPlatform} />
            </div>
          )}
        </div>
      ) : (
        <>
          {(fix.fixMode === 'content' || fix.fixMode === 'hybrid') && fix.contentFixKind && (
            <PasteAndFixSection fix={fix} />
          )}

          {(fix.fixMode === 'infrastructure' || fix.fixMode === 'hybrid') && fix.redirectTargets && (
            <PlatformStepsSection fix={fix} connectedPlatform={connectedPlatform} />
          )}
        </>
      )}

      {fix.fixType === 'non_200' &&
        fix.snippets.filter((s) => s.kind === 'guidance').map((s) => (
          <SnippetBlock key={s.id} snippet={s} />
        ))}

      {fix.fixMode === 'content' && fix.snippets.length > 0 && !fix.contentFixKind && (
        <div className="space-y-2">
          {fix.snippets.map((s) => (
            <SnippetBlock key={s.id} snippet={s} />
          ))}
        </div>
      )}
    </div>
  )
}
