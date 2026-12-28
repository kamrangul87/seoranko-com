'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Button, buttonClass } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'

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

const CMS_NAMES: Record<string, string> = {
  github: 'GitHub',
  wordpress: 'WordPress',
  shopify: 'Shopify',
  webflow: 'Webflow',
}

/**
 * Sites → Connect. Detects the site's platform with the single server-side
 * detector (/api/detect-platform → detectCMS) and says honestly what works:
 * - Next.js (GitHub-built) sites: automatic fixes through the GitHub App.
 * - WordPress / Shopify / Webflow: audit only.
 * - Unknown: audit, and the GitHub App if the site is built from a repository.
 * - Detection failure: the message and HTTP status, never a guess.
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
        setRequestError(`The check failed (HTTP ${res.status}).`)
        return
      }
      setDetection(data as Detection)
    } catch {
      setRequestError('Could not reach SEORANKO. Try again.')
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
    <div className="space-y-3 rounded-control border border-line bg-canvas p-4">
      <p>
        SEORANKO sends each fix as a pull request (a change you review first) to the GitHub repository that builds this
        site. Install the SEORANKO GitHub App on the account that owns the repository.
      </p>
      {github?.configured ? (
        <div className="flex flex-wrap items-center gap-3">
          <a href={github.installUrl} className={buttonClass()}>
            Install GitHub App
          </a>
          {github.installations.length > 0 && (
            <span className="text-secondary text-subtle">
              Installed on {github.installations.map((i) => i.accountLogin).join(', ')}
            </span>
          )}
        </div>
      ) : github ? (
        <p className="text-secondary text-subtle">The GitHub App isn&apos;t available right now.</p>
      ) : null}
    </div>
  )

  let body: ReactNode
  if (requestError || (detection && !detection.ok)) {
    body = (
      <div className="space-y-3" data-testid="detect-result">
        <p>
          {requestError ??
            `We couldn't tell which platform this site runs on. ${detection && !detection.ok ? detection.message : ''}${
              detection && !detection.ok && detection.httpStatus ? ` (HTTP ${detection.httpStatus})` : ''
            }`}
        </p>
        <p className="text-subtle">The audit still works for this site.</p>
        <Button variant="secondary" onClick={() => void detect()}>
          Try again
        </Button>
      </div>
    )
  } else if (!detection || !detection.ok) {
    body = <p className="text-subtle">Checking which platform {domain} runs on…</p>
  } else if (detection.platform === 'nextjs') {
    body = (
      <div className="space-y-3" data-testid="detect-result">
        <p>
          This site runs on <strong>{detection.name}</strong>
          {detection.hosting === 'vercel' ? ', hosted on Vercel' : ''}.
        </p>
        {githubPath}
      </div>
    )
  } else if (detection.platform === 'unknown') {
    body = (
      <div className="space-y-3" data-testid="detect-result">
        <p>
          We couldn&apos;t tell which platform this site runs on. The audit works either way. If the site is built from
          a GitHub repository, connect it for fixes:
        </p>
        {githubPath}
      </div>
    )
  } else {
    body = (
      <div className="space-y-3" data-testid="detect-result">
        <p>
          Automatic fixes aren&apos;t available for {detection.name} sites yet. SEORANKO audits this site and shows you
          what to change.
        </p>
      </div>
    )
  }

  return (
    <Dialog title={`Fixes for ${domain}`} onClose={onClose}>
      {currentCmsType && (
        <p className="text-subtle">Connected via {CMS_NAMES[currentCmsType.toLowerCase()] ?? currentCmsType}.</p>
      )}
      {body}
    </Dialog>
  )
}
