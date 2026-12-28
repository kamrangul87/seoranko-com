'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { copyToClipboard, downloadTextFile } from '@/lib/copy-export'
import { FIX_AGENT_DEVELOPER_FALLBACK } from '@/lib/developer-snippet-placements'
import type { SitemapCheck, SitemapFile, SitemapGeneratorResult } from '@/lib/sitemap-generator/types'

function CopyButton({
  label,
  text,
  className = 'text-secondary px-2 py-0.5 rounded bg-ink text-surface hover:opacity-90',
}: {
  label: string
  text: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    const ok = await copyToClipboard(text)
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

function severityClass(severity: SitemapCheck['severity']): string {
  if (severity === 'error') return 'border-line bg-needs-bg text-needs'
  if (severity === 'warning') return 'border-line bg-needs-bg text-needs'
  return 'border-line bg-canvas text-ink'
}

function SitemapFileBlock({ file }: { file: SitemapFile }) {
  return (
    <div className="border border-line rounded-control overflow-hidden bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-line bg-canvas">
        <span className="text-reading font-medium">{file.filename}</span>
        <div className="flex gap-2">
          <CopyButton label="Copy" text={file.content} />
          <button
            type="button"
            onClick={() => downloadTextFile(file.filename, file.content)}
            className="text-secondary px-2 py-0.5 rounded border border-line bg-surface hover:bg-canvas"
          >
            Download
          </button>
        </div>
      </div>
      <p className="text-secondary text-subtle px-3 py-1">{file.urlCount} URL{file.urlCount !== 1 ? 's' : ''}</p>
      <pre className="text-secondary font-evidence p-3 overflow-x-auto whitespace-pre-wrap break-all text-subtle max-h-96 overflow-y-auto">
        {file.content}
      </pre>
    </div>
  )
}

function ChecksList({ checks }: { checks: SitemapCheck[] }) {
  if (checks.length === 0) return null
  return (
    <div className="space-y-2">
      <h3 className="text-reading font-medium">Sitemap checks</h3>
      {checks.map((c) => (
        <div key={c.id} className={`border rounded-control p-3 text-reading ${severityClass(c.severity)}`}>
          <div className="font-medium">{c.title}</div>
          <p className="text-secondary mt-1 whitespace-pre-wrap opacity-90">{c.detail}</p>
          {c.urls && c.urls.length > 0 && (
            <ul className="mt-2 text-secondary font-evidence space-y-0.5 max-h-32 overflow-y-auto opacity-80">
              {c.urls.map((u) => (
                <li key={u} className="break-all">
                  {u}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  )
}

export function SitemapGeneratorPanel({
  initialDomain,
  highlightUrls,
}: {
  initialDomain?: string
  highlightUrls?: string[]
}) {
  const searchParams = useSearchParams()
  const [domain, setDomain] = useState(initialDomain || searchParams.get('domain') || '')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<SitemapGeneratorResult | null>(null)

  const runGenerate = useCallback(async (forceFresh = false) => {
    const trimmed = domain.trim()
    if (!trimmed) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/copilot/sitemap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain: trimmed, forceFresh }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Generation failed')
      setResult(json.sitemap as SitemapGeneratorResult)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Generation failed')
      setResult(null)
    } finally {
      setLoading(false)
    }
  }, [domain])

  useEffect(() => {
    const fromQuery = searchParams.get('domain')
    if (fromQuery && !initialDomain) setDomain(fromQuery)
  }, [searchParams, initialDomain])

  useEffect(() => {
    if (initialDomain && !result && !loading) {
      void runGenerate(false)
    }
  }, [initialDomain, result, loading, runGenerate])

  const primaryFile = useMemo(
    () => result?.files.find((f) => f.filename === 'sitemap.xml') || result?.files[0],
    [result],
  )

  return (
    <div className="space-y-4">
      <div className="border border-line rounded-card p-4 bg-surface">
        <h2 className="font-medium mb-1">Generate sitemap</h2>
        <p className="text-reading text-subtle mb-3">
          Builds sitemap.xml from Index Diagnosis crawl data — INDEXABLE URLs only, no invented lastmod or priority.
          Reuses a recent crawl for this domain when available.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="example.com"
            className="min-h-[40px] flex-1 min-w-[200px] text-reading border border-line rounded-control px-3 py-2"
          />
          <button
            type="button"
            onClick={() => void runGenerate(false)}
            disabled={loading || !domain.trim()}
            className="min-h-[40px] text-reading px-4 py-2 rounded-control bg-ink text-surface disabled:opacity-50"
          >
            {loading ? 'Generating…' : 'Generate sitemap'}
          </button>
          <button
            type="button"
            onClick={() => void runGenerate(true)}
            disabled={loading || !domain.trim()}
            className="min-h-[40px] text-reading px-3 py-2 rounded-control border border-line bg-surface disabled:opacity-50"
          >
            Fresh crawl
          </button>
        </div>
        {error && <p className="text-reading text-needs mt-2">{error}</p>}
      </div>

      {highlightUrls && highlightUrls.length > 0 && !result && (
        <div className="border border-line rounded-card p-4 bg-canvas text-reading">
          <p className="font-medium">URLs missing from your current sitemap</p>
          <ul className="mt-2 text-secondary font-evidence space-y-0.5">
            {highlightUrls.map((u) => (
              <li key={u} className="break-all">
                {u}
              </li>
            ))}
          </ul>
          <p className="text-secondary text-subtle mt-2">Generate a full sitemap below to include these and all other indexable pages.</p>
        </div>
      )}

      {result && (
        <>
          <div className="border border-line rounded-card p-4 bg-surface text-reading space-y-1">
            <p>
              <span className="font-medium">{result.indexableCount}</span> indexable URL
              {result.indexableCount !== 1 ? 's' : ''} · crawl{' '}
              {result.crawlSource === 'reused' ? 'reused from recent Index Diagnosis' : 'ran fresh'}{' '}
              {result.crawlRanAt && (
                <span className="text-subtle">({new Date(result.crawlRanAt).toLocaleString()})</span>
              )}
            </p>
            <p className="text-secondary text-subtle">
              Also available from{' '}
              <Link href="/dashboard/audit" className="text-ink underline">
                Audit → Index Diagnosis
              </Link>
              .
            </p>
          </div>

          <ChecksList checks={result.checks} />

          {result.robotsTxtSitemapDirective && (
            <div className="border border-line rounded-card p-4 bg-needs-bg">
              <h3 className="text-reading font-medium mb-1">Add to robots.txt</h3>
              <p className="text-secondary text-subtle mb-2">Your robots.txt does not yet reference a sitemap. Add this line:</p>
              <div className="flex flex-wrap items-center gap-2">
                <CopyButton label="Copy line" text={result.robotsTxtSitemapDirective} />
                <code className="text-secondary font-evidence bg-surface px-2 py-1 rounded border">{result.robotsTxtSitemapDirective}</code>
              </div>
            </div>
          )}

          <div className="border border-line rounded-card p-4 bg-surface space-y-3">
            <h3 className="text-reading font-medium">Sitemap files</h3>
            {result.files.map((f) => (
              <SitemapFileBlock key={f.filename} file={f} />
            ))}
          </div>

          <div className="border border-line rounded-card p-4 bg-surface">
            <h3 className="text-reading font-medium mb-2">Where to put this</h3>
            <pre className="text-secondary whitespace-pre-wrap text-subtle">{result.placementGuidance}</pre>
            <p className="text-secondary text-ink bg-canvas border border-line rounded-control px-3 py-2 mt-3">
              {FIX_AGENT_DEVELOPER_FALLBACK}
            </p>
          </div>

          {primaryFile && (
            <div className="text-secondary text-subtle">
              Primary file: {primaryFile.filename} ({primaryFile.urlCount} URLs)
            </div>
          )}
        </>
      )}
    </div>
  )
}
