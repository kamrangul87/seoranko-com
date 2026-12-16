'use client'
import { useCallback, useEffect, useState } from 'react'

type Platform = 'wordpress' | 'shopify' | 'webflow' | 'nextjs' | 'unknown'

type Detection =
  | {
      ok: true
      platform: Platform
      name: string
      hosting: 'vercel' | null
      httpStatus: number
      signals: string[]
    }
  | {
      ok: false
      reason: string
      httpStatus: number | null
      message: string
    }

type GithubAppStatus =
  | { configured: false }
  | {
      configured: true
      installUrl: string
      installations: Array<{ installationId: number; accountLogin: string; suspended: boolean }>
    }

/** Platforms whose automatic fixes are not available yet (no write path). */
const NO_AUTOFIX_LABEL: Record<Exclude<Platform, 'nextjs'>, string> = {
  wordpress: 'WordPress',
  shopify: 'Shopify',
  webflow: 'Webflow',
  unknown: 'this platform',
}

/**
 * Sites → Connect. Detects the site's platform with the single server-side
 * detector (/api/detect-platform → detectCMS) and says honestly what works:
 * - Next.js (GitHub-built) sites: automatic fixes through the GitHub App.
 * - WordPress / Shopify / Webflow / other: audit and Index Diagnosis only.
 * - Detection failure: the reason code and HTTP status, never a guess.
 * No credential fields and no write path here.
 */
export function ConnectSiteModal({
  domain,
  currentCmsType,
  onClose,
}: {
  domain: string
  /** Existing connection, shown for context. */
  currentCmsType?: string | null
  onClose: () => void
}) {
  const [detection, setDetection] = useState<Detection | null>(null)
  const [requestError, setRequestError] = useState<string | null>(null)
  const [github, setGithub] = useState<GithubAppStatus | null>(null)

  const detect = useCallback(async () => {
    setDetection(null)
    setRequestError(null)
    try {
      const res = await fetch(`/api/detect-platform?domain=${encodeURIComponent(domain)}`)
      const data = await res.json().catch(() => null)
      if (!res.ok || !data) {
        setRequestError(`Detection request failed (HTTP ${res.status}).`)
        return
      }
      setDetection(data as Detection)
    } catch {
      setRequestError('Could not reach SEORANKO — try again.')
    }
  }, [domain])

  useEffect(() => {
    void detect()
  }, [detect])

  useEffect(() => {
    let cancelled = false
    fetch('/api/github/app/status')
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled) setGithub(data as GithubAppStatus)
      })
      .catch(() => {
        if (!cancelled) setGithub({ configured: false })
      })
    return () => {
      cancelled = true
    }
  }, [])

  const githubPath = (
    <div className="rounded-lg border border-gray-200 p-3 space-y-2">
      <p className="text-xs text-gray-700">
        Automatic fixes ship as pull requests to the repository that builds this site, through the
        SEORANKO GitHub App. Install it on the GitHub account or organisation that owns the repo.
      </p>
      {github?.configured ? (
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={github.installUrl}
            className="text-xs font-medium text-white bg-gray-900 hover:bg-gray-800 px-3 py-1.5 rounded-lg"
          >
            Install GitHub App
          </a>
          {github.installations.length > 0 && (
            <span className="text-xs text-gray-500">
              Installed on {github.installations.map((i) => i.accountLogin).join(', ')}
            </span>
          )}
        </div>
      ) : github ? (
        <p className="text-xs text-gray-400">The GitHub App is not configured for this deployment.</p>
      ) : null}
    </div>
  )

  let body: React.ReactNode
  if (requestError) {
    body = (
      <p className="text-xs text-red-700" data-testid="detect-result">
        {requestError}
      </p>
    )
  } else if (!detection) {
    body = <p className="py-4 text-center text-sm text-gray-500">Detecting {domain}&rsquo;s platform…</p>
  } else if (!detection.ok) {
    body = (
      <div className="space-y-2" data-testid="detect-result">
        <p className="text-xs text-red-700">
          Could not detect the platform: <code>{detection.reason}</code>
          {' · '}HTTP {detection.httpStatus ?? '—'}. {detection.message}
        </p>
        <p className="text-xs text-gray-500">Audit and Index Diagnosis still work for this site.</p>
        <button
          type="button"
          onClick={() => void detect()}
          className="text-xs text-blue-600 hover:text-blue-700"
        >
          Try again
        </button>
      </div>
    )
  } else if (detection.platform === 'nextjs') {
    body = (
      <div className="space-y-3" data-testid="detect-result">
        <p className="text-xs text-gray-700">
          Detected: <strong>{detection.name}</strong>
          {detection.hosting === 'vercel' ? ' on Vercel' : ''}.
        </p>
        {githubPath}
      </div>
    )
  } else {
    const label = NO_AUTOFIX_LABEL[detection.platform]
    body = (
      <div className="space-y-3" data-testid="detect-result">
        <p className="text-xs text-gray-700">
          Detected: <strong>{detection.name}</strong>. Audit and Index Diagnosis work now. Automatic
          fixes for {label} are not available yet.
        </p>
        {detection.platform === 'unknown' && (
          <>
            <p className="text-xs text-gray-500">
              If this site is built from a GitHub repository, you can still use the GitHub App:
            </p>
            {githubPath}
          </>
        )}
      </div>
    )
  }

  return (
    <div className="fixed inset-0 bg-black bg-opacity-30 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl p-5 w-full max-w-md max-h-[90vh] overflow-y-auto space-y-3">
        <h3 className="text-sm font-semibold">Connect {domain}</h3>
        {currentCmsType && (
          <p className="text-xs text-gray-500">
            Currently connected via <strong>{currentCmsType}</strong>.
          </p>
        )}
        {body}
        <div className="flex justify-end">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-500 hover:text-gray-700">
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
