'use client'

import { useState } from 'react'
import { applyPasteAndFix, pasteFixKindFromAuditIssue } from '@/lib/manual-paste-fix'
import { copyToClipboard } from '@/lib/copy-export'

export function AuditPasteFix({
  issueTitle,
  issueDescription,
}: {
  issueTitle: string
  issueDescription: string
}) {
  const fixKind = pasteFixKindFromAuditIssue(issueTitle, issueDescription)
  const [open, setOpen] = useState(false)
  const [html, setHtml] = useState('')
  const [output, setOutput] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [summary, setSummary] = useState<string | null>(null)

  if (!fixKind) return null

  function runFix() {
    setError(null)
    const result = applyPasteAndFix({ html, fixKind: fixKind! })
    if (!result.ok) {
      setOutput(null)
      setError(result.error || 'Could not apply fix.')
      return
    }
    setOutput(result.html)
    setSummary(result.summary)
  }

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="min-h-[40px] text-secondary text-ink underline"
      >
        {open ? 'Hide paste-and-fix' : 'Paste and fix (no coding)'}
      </button>
      {open && (
        <div className="mt-2 border border-line rounded-control p-3 bg-canvas space-y-2">
          <p className="text-secondary text-subtle">
            Paste your page HTML below. We return the same content with only this issue corrected — using your
            existing text, trimmed or restructured mechanically.
          </p>
          <textarea
            value={html}
            onChange={(e) => setHtml(e.target.value)}
            placeholder="Paste your page HTML here…"
            rows={5}
            className="w-full text-secondary font-evidence border border-line rounded-control p-2 bg-surface"
          />
          <button
            type="button"
            onClick={runFix}
            disabled={!html.trim()}
            className="min-h-[40px] text-secondary px-3 py-1.5 rounded-control bg-ink text-surface disabled:opacity-50"
          >
            Apply fix
          </button>
          {error && <p className="text-secondary text-needs">{error}</p>}
          {summary && <p className="text-secondary text-ink">{summary}</p>}
          {output && (
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => void copyToClipboard(output)}
                className="text-secondary px-2 py-0.5 rounded bg-ink text-surface"
              >
                Copy fixed content
              </button>
              <pre className="text-secondary font-evidence p-2 bg-surface border rounded-control max-h-48 overflow-auto whitespace-pre-wrap break-all">
                {output}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
