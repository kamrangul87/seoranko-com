'use client'

import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { ConnectSiteModal } from '@/components/ConnectSiteModal'
import { MonitorSettings } from '@/components/MonitorSettings'
import { Button, TextLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { Field, Input, Select } from '@/components/ui/Field'
import { Loading } from '@/components/ui/Loading'
import { Notice } from '@/components/ui/Notice'
import { SectionTitle } from '@/components/ui/PageHeader'
import { useSites, withSite } from '@/components/ui/SitesContext'
import { Tag } from '@/components/ui/Tag'
import { useToast } from '@/components/ui/Toast'
import {
  addConnectedSite,
  normaliseDomain,
  removeConnectedSite,
  setPrimarySite,
  type ConnectedSite,
} from '@/lib/connected-sites'
import { LEGACY_JURISDICTION_LABELS, SITE_JURISDICTION_OPTIONS } from '@/lib/compliance/jurisdiction'
import { AUDIT_LABEL, NOT_CONNECTED_LABEL, type FixesState } from '@/lib/site-fix-status'
import { supabase } from '@/lib/supabase-client'

// Only the non-secret columns — wp_app_password is REVOKEd from the browser
// role at the database level, so selecting it here would error.
interface SiteConnection {
  site_id: string
  cms_type: string
}

export function SitesManager() {
  const { sites, loading, reload } = useSites()
  const openForm = useSearchParams().get('add') === '1'
  const toast = useToast()
  const [connections, setConnections] = useState<Record<string, SiteConnection>>({})
  const [fixStatus, setFixStatus] = useState<Record<string, { audit: string; fixes: FixesState }> | null>(null)
  const [showForm, setShowForm] = useState(openForm)
  const [connectTarget, setConnectTarget] = useState<ConnectedSite | null>(null)

  const loadConnections = useCallback(async () => {
    const {
      data: { session },
    } = await supabase.auth.getSession()
    if (!session) return
    const { data: conns } = await supabase
      .from('site_connections')
      .select('site_id, cms_type')
      .eq('user_id', session.user.id)
      .eq('is_active', true)
    setConnections(Object.fromEntries((conns || []).map((c: SiteConnection) => [c.site_id, c])))
    try {
      const res = await fetch('/api/sites/fix-status', { cache: 'no-store' })
      const body = res.ok
        ? ((await res.json()) as { sites?: Record<string, { audit: string; fixes: FixesState }> })
        : null
      setFixStatus(body?.sites ?? {})
    } catch {
      // Rows fall back to the connection alone.
      setFixStatus({})
    }
  }, [])

  useEffect(() => {
    void loadConnections()
  }, [loadConnections])

  const refresh = useCallback(async () => {
    await Promise.all([reload(), loadConnections()])
  }, [reload, loadConnections])

  useEffect(() => {
    if (loading) return
    const hash = window.location.hash.replace(/^#/, '')
    if (hash) document.getElementById(hash)?.scrollIntoView({ block: 'center' })
  }, [loading])

  if (loading) return <Loading label="Loading your sites…" />

  const form = (
    <AddSiteForm
      onAdded={async (domain) => {
        setShowForm(false)
        await refresh()
        toast(`${domain} added.`)
      }}
      onCancel={sites.length > 0 ? () => setShowForm(false) : undefined}
    />
  )

  if (sites.length === 0) {
    return showForm ? (
      form
    ) : (
      <EmptyState
        testId="no-sites"
        title="Add your first site"
        action={<Button onClick={() => setShowForm(true)}>Add your first site</Button>}
      >
        <p>Enter a domain to see which pages Google can reach, and what stops the rest.</p>
      </EmptyState>
    )
  }

  return (
    <section>
      <SectionTitle aside={!showForm && <Button onClick={() => setShowForm(true)}>Add site</Button>}>
        Your sites
      </SectionTitle>
      <div className="space-y-4">
        {showForm && form}
        {sites.map((site, i) => (
          <SiteRow
            key={site.id}
            site={site}
            first={i === 0}
            fixesLabel={
              fixStatus?.[site.id]?.fixes.label ??
              (connections[site.id]?.cms_type === 'github'
                ? 'Connected via GitHub'
                : fixStatus
                  ? NOT_CONNECTED_LABEL
                  : 'Checking…')
            }
            onConnect={() => setConnectTarget(site)}
            onChanged={refresh}
          />
        ))}
      </div>
      {connectTarget && (
        <ConnectSiteModal
          domain={connectTarget.domain}
          currentCmsType={connections[connectTarget.id]?.cms_type || null}
          onClose={() => setConnectTarget(null)}
        />
      )}
    </section>
  )
}

function AddSiteForm({
  onAdded,
  onCancel,
}: {
  onAdded: (domain: string) => Promise<void>
  onCancel?: () => void
}) {
  const [domain, setDomain] = useState('')
  const [brand, setBrand] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleAdd() {
    setSaving(true)
    setError(null)
    const {
      data: { session },
    } = await supabase.auth.getSession()
    if (!session) {
      setError('Your session expired. Refresh the page and sign in again.')
      setSaving(false)
      return
    }
    // No preset brand list: the owner's own label, or the domain itself.
    const label = brand.trim() || normaliseDomain(domain)
    const result = await addConnectedSite(supabase, session.user.id, domain, label)
    setSaving(false)
    if (!result.success) {
      setError(result.error || 'The site could not be added')
      return
    }
    await onAdded(normaliseDomain(domain))
  }

  return (
    <Card title="Add a site">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (domain.trim() && !saving) void handleAdd()
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Domain" help="Each host is its own site, so app.example.com is separate from example.com.">
            <Input autoFocus placeholder="example.com" value={domain} onChange={(e) => setDomain(e.target.value)} />
          </Field>
          <Field label="Name (optional)">
            <Input value={brand} onChange={(e) => setBrand(e.target.value)} />
          </Field>
        </div>
        {error && (
          <Notice status="needs" role="alert">
            <p>{error}</p>
          </Notice>
        )}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={saving || !domain.trim()}>
            {saving ? 'Adding…' : 'Add site'}
          </Button>
          {onCancel && (
            <Button variant="quiet" onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
      </form>
    </Card>
  )
}

function SiteRow({
  site,
  first,
  fixesLabel,
  onConnect,
  onChanged,
}: {
  site: ConnectedSite
  first: boolean
  fixesLabel: string
  onConnect: () => void
  onChanged: () => Promise<void>
}) {
  const toast = useToast()
  const [shareBusy, setShareBusy] = useState(false)
  const name = site.brand?.trim()

  async function share(method: 'POST' | 'DELETE') {
    setShareBusy(true)
    try {
      const res = await fetch('/api/fix-strategies/reports/token', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId: site.id }),
      })
      if (res.ok) await onChanged()
    } finally {
      setShareBusy(false)
    }
  }

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-3 text-title-card font-semibold">
            <span className="break-all">{site.domain}</span>
            {site.isPrimary && <Tag>Default site</Tag>}
          </h3>
          {name && name.toLowerCase() !== site.domain.toLowerCase() && (
            <p className="text-secondary text-subtle">{name}</p>
          )}
          <div className="mt-3 space-y-1 text-reading" data-testid="site-audit-fixes">
            <p>{AUDIT_LABEL}</p>
            <p>Fixes: {fixesLabel}</p>
          </div>
        </div>
        <TextLink href={withSite('/dashboard', site.id)} className="inline-flex min-h-[40px] items-center text-secondary">
          Open overview
        </TextLink>
      </div>

      <JurisdictionField site={site} first={first} onSaved={onChanged} />

      <MonitorSettings siteId={site.id} domain={site.domain} />

      <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-4">
        <Button variant="secondary" onClick={onConnect}>
          {fixesLabel === NOT_CONNECTED_LABEL ? 'Connect for fixes' : 'Platform and fixes'}
        </Button>
        {site.reportShareToken ? (
          <>
            <Button
              variant="quiet"
              onClick={() => {
                void navigator.clipboard.writeText(`${window.location.origin}/report/${site.reportShareToken}`)
                toast('Report link copied.')
              }}
            >
              Copy report link
            </Button>
            <Button variant="quiet" disabled={shareBusy} onClick={() => void share('DELETE')}>
              {shareBusy ? 'Revoking…' : 'Revoke report link'}
            </Button>
          </>
        ) : (
          <Button variant="quiet" disabled={shareBusy} onClick={() => void share('POST')}>
            {shareBusy ? 'Creating…' : 'Create a report link to share'}
          </Button>
        )}
        {!site.isPrimary && (
          <Button
            variant="quiet"
            onClick={async () => {
              const {
                data: { session },
              } = await supabase.auth.getSession()
              if (session) {
                await setPrimarySite(supabase, session.user.id, site.id)
                await onChanged()
              }
            }}
          >
            Make default
          </Button>
        )}
        <Button
          variant="quiet"
          className="sm:ml-auto"
          aria-label={`Remove ${site.domain}`}
          onClick={async () => {
            if (!window.confirm(`Remove ${site.domain} from SEORANKO?`)) return
            await removeConnectedSite(supabase, site.id)
            await onChanged()
          }}
        >
          Remove
        </Button>
      </div>
    </Card>
  )
}

function JurisdictionField({
  site,
  first,
  onSaved,
}: {
  site: ConnectedSite
  first: boolean
  onSaved: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const saved = site.privacyJurisdiction || ''
  const legacy = LEGACY_JURISDICTION_LABELS[saved]

  async function save(value: string) {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/api/connected-sites/jurisdiction', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId: site.id, jurisdiction: value || null }),
      })
      const body = (await res.json()) as { error?: string; resolvedFindingIds?: string[] }
      if (!res.ok) throw new Error(body.error || 'Not saved')
      await onSaved()
      setMessage(
        (body.resolvedFindingIds?.length || 0) > 0
          ? 'Saved. The "country not set" item in your audit is resolved.'
          : 'Saved.',
      )
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Not saved')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div id={`site-jurisdiction-${site.id}`} className="mt-5 max-w-md">
      {first && <span id="site-jurisdiction" />}
      <Field
        label="Country whose privacy law applies"
        help="Used when the audit checks your privacy page."
      >
        <Select value={saved} disabled={busy} onChange={(e) => void save(e.target.value)}>
          <option value="">Not set</option>
          {legacy && <option value={saved}>{legacy}</option>}
          {SITE_JURISDICTION_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
      {message && (
        <p role="status" className="mt-1 text-secondary font-medium">
          {message}
        </p>
      )}
    </div>
  )
}
