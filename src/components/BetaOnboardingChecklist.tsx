'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'

export type OnboardingStepId =
  | 'site'
  | 'github'
  | 'gsc'
  | 'crawl'
  | 'finding'
  | 'verified'

type Step = {
  id: OnboardingStepId
  label: string
  href: string
  done: boolean
  detail?: string
  actionLabel?: string
}

type ApiPayload = {
  ok: boolean
  steps: Step[]
  complete: boolean
}

/**
 * Beta onboarding checklist — Sites / GitHub / GSC / crawl / finding / verified fix.
 * Honest: unchecked until stored evidence exists.
 */
export function BetaOnboardingChecklist({ compact }: { compact?: boolean }) {
  const [payload, setPayload] = useState<ApiPayload | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/beta/onboarding-status')
      .then(async (res) => {
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Could not load checklist')
        if (!cancelled) setPayload(data as ApiPayload)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Checklist unavailable')
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (error) {
    return (
      <div className="rounded-card border border-line bg-surface px-4 py-3 text-secondary text-subtle">
        Onboarding checklist unavailable: {error}
      </div>
    )
  }

  if (!payload) {
    return (
      <div className="rounded-card border border-line bg-surface px-4 py-3">
        <div className="h-3 w-40 bg-canvas rounded animate-pulse mb-2" />
        <div className="h-2 w-full bg-canvas rounded animate-pulse" />
      </div>
    )
  }

  if (payload.complete && compact) return null

  return (
    <div
      className={`rounded-card border border-line bg-surface ${compact ? 'px-4 py-3' : 'px-5 py-4'}`}
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <div>
          <p className="text-secondary font-semibold  text-subtle">
            Beta setup
          </p>
          <p className="text-reading font-semibold text-ink mt-0.5">
            Connect → crawl → approve fix → verify live
          </p>
        </div>
        <p className="text-secondary text-subtle tabular-nums">
          {payload.steps.filter((s) => s.done).length}/{payload.steps.length}
        </p>
      </div>
      <ul className="space-y-2">
        {payload.steps.map((step) => (
          <li key={step.id} className="flex items-start gap-2.5 text-reading">
            <span
              className={`mt-0.5 inline-flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full text-secondary font-bold ${
                step.done
                  ? 'bg-ink text-surface'
                  : step.actionLabel
                    ? 'border border-line text-needs'
                    : 'border border-line-strong text-transparent'
              }`}
              aria-hidden
            >
              {step.done ? '✓' : step.actionLabel ? '!' : '·'}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href={step.href}
                  className={`font-medium ${
                    step.done
                      ? 'text-subtle'
                      : step.actionLabel
                        ? 'text-needs hover:text-ink'
                        : 'text-ink hover:text-ink'
                  }`}
                >
                  {step.label}
                </Link>
                {step.actionLabel && (
                  <Link
                    href={step.href}
                    className="inline-flex items-center px-2 py-0.5 rounded-control bg-ink text-surface text-secondary font-medium hover:opacity-90"
                  >
                    {step.actionLabel}
                  </Link>
                )}
              </div>
              {step.detail && (
                <p className="text-secondary text-subtle mt-0.5 leading-snug">{step.detail}</p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
