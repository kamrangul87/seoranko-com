'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Loading } from '@/components/ui/Loading'
import { Notice } from '@/components/ui/Notice'
import { PageBody, PageHeader } from '@/components/ui/PageHeader'
import { StatusChip } from '@/components/ui/StatusChip'
import { Tag } from '@/components/ui/Tag'
import {
  DEFAULT_SEORANKO_PLAN_ID,
  currentPlanLabel,
  getSeorankoPlan,
  hasManageableSubscription,
  type SeorankoPlanId,
} from '@/lib/stripe/plans'

interface SubscriptionRow {
  id: string
  plan_id: string
  status: string
  stripe_customer_id: string
  stripe_subscription_id: string
  current_period_end: string | null
  created_at: string
  updated_at: string
}

function statusLabel(status: string): string {
  switch (status) {
    case 'active':
      return 'Active'
    case 'trialing':
      return 'Trial'
    case 'past_due':
      return 'Past due'
    case 'canceled':
      return 'Canceled'
    case 'unpaid':
      return 'Unpaid'
    case 'incomplete':
      return 'Incomplete'
    default:
      return status
  }
}

function BillingContent() {
  const searchParams = useSearchParams()
  const checkoutState = searchParams.get('checkout')

  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [subscription, setSubscription] = useState<SubscriptionRow | null>(null)
  const [complimentary, setComplimentary] = useState<{ label: string } | null>(null)
  const [planMeta, setPlanMeta] = useState(() => getSeorankoPlan(DEFAULT_SEORANKO_PLAN_ID))

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/billing/subscription')
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Failed to load billing')
      setSubscription(json.subscription || null)
      setComplimentary(json.complimentary || null)
      if (json.plan?.planId) {
        setPlanMeta(getSeorankoPlan(json.plan.planId as SeorankoPlanId))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load billing')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function startCheckout() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planId: planMeta.id }),
      })
      const json = await res.json()
      if (!res.ok || !json.url) throw new Error(json.error || 'Could not start checkout')
      window.location.href = json.url
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout failed')
      setBusy(false)
    }
  }

  async function openPortal() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/billing/portal', { method: 'POST' })
      const json = await res.json()
      if (!res.ok || !json.url) throw new Error(json.error || 'Could not open billing portal')
      window.location.href = json.url
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Portal failed')
      setBusy(false)
    }
  }

  const manageable = hasManageableSubscription(subscription?.status)
  const periodEnd = subscription?.current_period_end
    ? new Date(subscription.current_period_end).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    : null

  return (
    <PageBody narrow>
      <PageHeader
        title="Billing"
        lead="Audits are free. A plan lets SEORANKO apply fixes to your connected site, and raises your daily crawl limit."
      />

      {checkoutState === 'success' && (
        <Notice
          status="info"
          title="Payment received"
          action={
            <Button variant="secondary" onClick={() => void load()}>
              Refresh now
            </Button>
          }
        >
          <p>If your plan below hasn&apos;t changed yet, wait a few seconds and refresh.</p>
        </Notice>
      )}
      {checkoutState === 'cancel' && (
        <Notice status="info">
          <p>Checkout was canceled. You were not charged.</p>
        </Notice>
      )}
      {error && (
        <Notice status="needs" role="alert">
          <p>{error}</p>
        </Notice>
      )}

      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-secondary font-medium text-subtle">Current plan</p>
            <h2 className="mt-1 text-title-section font-semibold">
              {loading ? 'Loading…' : currentPlanLabel({ subscription, plan: planMeta, complimentary })}
            </h2>
          </div>
          {subscription &&
            (subscription.status === 'past_due' || subscription.status === 'unpaid' ? (
              <StatusChip status="needs" label={statusLabel(subscription.status)} />
            ) : (
              <Tag>{statusLabel(subscription.status)}</Tag>
            ))}
        </div>

        {!loading && (
          <>
            <p className="mt-2 text-reading text-subtle">
              {manageable
                ? planMeta.description
                : complimentary
                  ? 'Provided by SEORANKO at no charge. There is no subscription and nothing to pay.'
                  : 'Audits with a daily crawl limit. Subscribe to let SEORANKO apply fixes.'}
            </p>
            {manageable && (
              <p className="mt-4 text-reading">
                <span className="font-medium">Current period ends: </span>
                {periodEnd || 'see Manage billing'}
              </p>
            )}
          </>
        )}

        <div className="mt-6 flex flex-wrap gap-3">
          {manageable ? (
            <Button onClick={() => void openPortal()} disabled={busy || loading}>
              {busy ? 'Opening…' : 'Manage billing'}
            </Button>
          ) : complimentary ? null : (
            <Button onClick={() => void startCheckout()} disabled={busy || loading}>
              {busy ? 'Opening checkout…' : `Subscribe to ${planMeta.label}`}
            </Button>
          )}
          <Button variant="secondary" onClick={() => void load()} disabled={loading || busy}>
            Refresh status
          </Button>
        </div>
      </Card>
    </PageBody>
  )
}

export default function BillingPage() {
  return (
    <Suspense fallback={<Loading label="Loading billing…" />}>
      <BillingContent />
    </Suspense>
  )
}
