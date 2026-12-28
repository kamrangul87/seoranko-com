'use client'

import { useEffect, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Button, buttonClass } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Notice } from '@/components/ui/Notice'

type Installation = {
  installationId: number
  accountLogin: string
  accountType: string
  repositorySelection: string | null
  suspended: boolean
}

type Status =
  | { configured: false }
  | { configured: true; slug: string; installUrl: string; installations: Installation[] }

const RESULT_COPY: Record<string, { ok: boolean; message: string }> = {
  connected: {
    ok: true,
    message: 'GitHub is connected. SEORANKO can now open pull requests in the repositories you allowed.',
  },
  missing_code: { ok: false, message: 'GitHub did not finish the sign-in. Try installing again.' },
  missing_installation: { ok: false, message: 'We lost track of this installation. Try installing again.' },
  install_not_visible: {
    ok: false,
    message: 'Your GitHub account cannot see that installation. Install with an account that has access to it.',
  },
  oauth_failed: { ok: false, message: 'GitHub refused the sign-in. Try installing again.' },
  bad_setup: { ok: false, message: 'GitHub sent an incomplete reply. Try installing again.' },
  app_not_configured: { ok: false, message: 'The SEORANKO GitHub App is not set up yet. Contact support.' },
  auth_config: { ok: false, message: 'We could not confirm who you are. Refresh the page and try again.' },
}

export function GithubAppConnect() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const [status, setStatus] = useState<Status | null>(null)

  const resultCode = searchParams.get('github_app')

  useEffect(() => {
    let cancelled = false
    fetch('/api/github/app/status')
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled) setStatus(data)
      })
      .catch(() => {
        if (!cancelled) setStatus({ configured: false })
      })
    return () => {
      cancelled = true
    }
  }, [resultCode])

  function dismissResult() {
    const params = new URLSearchParams(searchParams.toString())
    params.delete('github_app')
    router.replace(params.toString() ? `${pathname}?${params.toString()}` : pathname)
  }

  const result = resultCode ? RESULT_COPY[resultCode] : null
  const installations = status?.configured ? status.installations : []

  return (
    <Card
      title="GitHub, for fixes"
      aside={
        status?.configured ? (
          <a href={status.installUrl} className={buttonClass(installations.length > 0 ? 'secondary' : 'primary')}>
            {installations.length > 0 ? 'Add another account' : 'Install GitHub App'}
          </a>
        ) : undefined
      }
    >
      <p className="max-w-[68ch] text-reading text-subtle">
        Only needed if your site is built from a GitHub repository. SEORANKO sends each fix as a pull request (a change
        you review first), and only to the repositories you allow.
      </p>
      {result && (
        <Notice
          className="mt-4"
          status={result.ok ? 'info' : 'needs'}
          action={
            <Button variant="quiet" onClick={dismissResult}>
              Dismiss
            </Button>
          }
        >
          <p>{result.message}</p>
        </Notice>
      )}
      {status?.configured === false && (
        <p className="mt-3 text-secondary text-subtle">The GitHub App isn&apos;t available right now.</p>
      )}
      {installations.length > 0 && (
        <ul className="mt-4 divide-y divide-line rounded-control border border-line text-reading">
          {installations.map((i) => (
            <li key={i.installationId} className="flex flex-wrap items-center gap-x-3 px-4 py-3">
              <span className="font-medium">{i.accountLogin}</span>
              <span className="text-secondary text-subtle">
                {i.repositorySelection === 'all' ? 'All repositories' : 'Selected repositories'}
                {i.suspended ? ', suspended on GitHub' : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {status?.configured && installations.length === 0 && (
        <p className="mt-3 text-secondary text-subtle">
          No GitHub account is linked yet. If the app is already installed on GitHub, install it again here to link it.
        </p>
      )}
    </Card>
  )
}
