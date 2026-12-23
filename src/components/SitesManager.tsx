'use client'
import { Suspense, useState, useEffect } from 'react'
import { supabase } from '@/lib/supabase-client'
import { ConnectSiteModal } from '@/components/ConnectSiteModal'
import { GithubAppConnect } from '@/components/GithubAppConnect'
import { PrivacyNoticeAssembler } from '@/components/PrivacyNoticeAssembler'
import {
  getConnectedSites, addConnectedSite, setPrimarySite, removeConnectedSite,
  normaliseDomain, ConnectedSite
} from '@/lib/connected-sites'
import { SITE_JURISDICTION_OPTIONS } from '@/lib/compliance/jurisdiction'
import { AUDIT_LABEL, type FixesState } from '@/lib/site-fix-status'

// Only the non-secret columns — wp_app_password is REVOKEd from the browser
// role at the database level, so selecting it here would error.
interface SiteConnection {
  site_id: string
  cms_type: string
  detected_seo_plugin: string | null
  last_verified_at: string | null
}

// Inline SVG icons (lucide-react not installed)
function IconGlobe({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" /><line x1="2" y1="12" x2="22" y2="12" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  )
}
function IconPlus({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  )
}
function IconTrash({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-.867 12.142A2 2 0 0116.138 20H7.862a2 2 0 01-1.995-1.858L5 6m5 0V4a2 2 0 012-2h0a2 2 0 012 2v2" />
    </svg>
  )
}
function IconStar({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  )
}

export function SitesManager() {
  const [sites, setSites] = useState<ConnectedSite[]>([])
  const [connections, setConnections] = useState<Record<string, SiteConnection>>({})
  const [fixStatus, setFixStatus] = useState<Record<string, { audit: string; fixes: FixesState }>>({})
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [domain, setDomain] = useState('')
  const [brand, setBrand] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [connectTarget, setConnectTarget] = useState<{ id: string; domain: string } | null>(null)
  const [shareBusy, setShareBusy] = useState<string | null>(null)
  const [copiedShareFor, setCopiedShareFor] = useState<string | null>(null)
  const [jurisdictionBusy, setJurisdictionBusy] = useState<string | null>(null)
  const [jurisdictionMsg, setJurisdictionMsg] = useState<Record<string, string>>(
    {},
  )

  useEffect(() => { load() }, [])

  useEffect(() => {
    if (loading) return
    const hash = typeof window !== 'undefined' ? window.location.hash.replace(/^#/, '') : ''
    if (!hash) return
    const el = document.getElementById(hash)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [loading, sites])

  async function load() {
    setLoading(true)
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) { setLoading(false); return }
    const result = await getConnectedSites(supabase, session.user.id)
    setSites(result)

    const { data: conns } = await supabase
      .from('site_connections')
      .select('site_id, cms_type, detected_seo_plugin, last_verified_at')
      .eq('user_id', session.user.id)
      .eq('is_active', true)

    setConnections(
      Object.fromEntries((conns || []).map((c: SiteConnection) => [c.site_id, c]))
    )
    try {
      const res = await fetch('/api/sites/fix-status', { cache: 'no-store' })
      if (res.ok) {
        const body = (await res.json()) as { sites?: Record<string, { audit: string; fixes: FixesState }> }
        setFixStatus(body.sites ?? {})
      }
    } catch {
      /* rows fall back to the connection alone */
    }
    setLoading(false)
  }

  async function handleAdd() {
    setSaving(true)
    setError(null)
    const { data: { session } } = await supabase.auth.getSession()
    // The spec's version returned here without clearing `saving`, leaving the
    // button stuck on "Adding…" forever.
    if (!session) {
      setError('Your session expired — please refresh and sign in again.')
      setSaving(false)
      return
    }

    // No preset brand list: the owner's own label, or the domain itself.
    const label = brand.trim() || normaliseDomain(domain)
    const result = await addConnectedSite(supabase, session.user.id, domain, label)
    if (!result.success) {
      setError(result.error || 'Failed to add site')
      setSaving(false)
      return
    }

    setDomain('')
    setBrand('')
    setShowForm(false)
    setSaving(false)
    load()
  }

  async function generateShareLink(siteId: string) {
    setShareBusy(siteId)
    try {
      const res = await fetch('/api/fix-strategies/reports/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId }),
      })
      if (res.ok) await load()
    } finally {
      setShareBusy(null)
    }
  }

  async function revokeShareLink(siteId: string) {
    setShareBusy(siteId)
    try {
      const res = await fetch('/api/fix-strategies/reports/token', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId }),
      })
      if (res.ok) await load()
    } finally {
      setShareBusy(null)
    }
  }

  function copyShareLink(siteId: string, token: string) {
    const url = `${window.location.origin}/report/${token}`
    navigator.clipboard.writeText(url)
    setCopiedShareFor(siteId)
    setTimeout(() => setCopiedShareFor((cur) => (cur === siteId ? null : cur)), 2000)
  }

  return (
    <div className="space-y-4">
      <Suspense fallback={null}>
        <GithubAppConnect />
      </Suspense>
      <div className="border-t border-gray-100 pt-4" />

      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-base font-semibold text-gray-900">Your Sites</h3>
          <p className="text-xs text-gray-500 mt-0.5">
            Add each host you want audited. Connecting Search Console (below) can also add
            every property on your Google account at once. Use Connect for fixes on a site to see which
            platform it runs and whether automatic fixes are available for it.
          </p>
        </div>
        <button
          onClick={() => setShowForm(!showForm)}
          className="flex items-center gap-1.5 text-sm font-medium text-white bg-orange-500 hover:bg-orange-600 px-3 py-1.5 rounded-lg transition-colors flex-shrink-0"
        >
          <IconPlus className="w-4 h-4" />
          Add site
        </button>
      </div>

      {showForm && (
        <div className="p-4 bg-gray-50 rounded-xl border border-gray-200 space-y-3">
          <input
            type="text"
            placeholder="example.com or app.example.com"
            value={domain}
            onChange={e => setDomain(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && domain) handleAdd() }}
            className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:border-orange-400"
          />
          <input
            type="text"
            placeholder="Site name (optional)"
            value={brand}
            onChange={e => setBrand(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:border-orange-400"
          />
          {error && <p className="text-xs text-red-600">{error}</p>}
          <button
            onClick={handleAdd}
            disabled={saving || !domain}
            className="px-4 py-2 bg-orange-500 hover:bg-orange-600 text-white text-sm font-medium rounded-lg disabled:opacity-50 transition-colors"
          >
            {saving ? 'Adding…' : 'Add site'}
          </button>
        </div>
      )}

      <div className="space-y-2">
        {loading ? (
          <p className="text-sm text-gray-400 text-center py-6">Loading your sites…</p>
        ) : sites.length === 0 ? (
          <div className="text-center py-8 border-2 border-dashed border-gray-200 rounded-xl">
            <IconGlobe className="w-8 h-8 text-gray-300 mx-auto mb-2" />
            <p className="text-sm text-gray-400">No sites connected yet</p>
            <p className="text-xs text-gray-400 mt-1">Add your domain so the audit runs against your real site.</p>
          </div>
        ) : sites.map(site => (
          <div key={site.id} className="p-3 bg-white border border-gray-200 rounded-lg space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <IconGlobe className="w-4 h-4 text-gray-400 flex-shrink-0" />
                <span className="text-sm font-medium text-gray-800 truncate">{site.domain}</span>
                {site.brand?.trim() && (
                  <span className="text-xs text-gray-400 capitalize flex-shrink-0">({site.brand.trim()})</span>
                )}
                {site.isPrimary && (
                  <span className="text-xs bg-orange-50 text-orange-600 px-2 py-0.5 rounded-full flex items-center gap-1 flex-shrink-0">
                    <IconStar className="w-3 h-3" /> Primary
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3 flex-shrink-0">
                <button
                  onClick={() => setConnectTarget({ id: site.id, domain: site.domain })}
                  className={`text-xs transition-colors ${connections[site.id]
                    ? 'text-green-600 hover:text-green-700'
                    : 'text-blue-600 hover:text-blue-700'}`}
                >
                  {connections[site.id]
                    ? `✓ ${connections[site.id].cms_type} · Platform and fixes`
                    : 'Connect for fixes'}
                </button>
                {!site.isPrimary && (
                  <button
                    onClick={async () => {
                      const { data: { session } } = await supabase.auth.getSession()
                      if (session) { await setPrimarySite(supabase, session.user.id, site.id); load() }
                    }}
                    className="text-xs text-gray-400 hover:text-orange-500 transition-colors"
                  >
                    Make primary
                  </button>
                )}
                <button
                  onClick={async () => { await removeConnectedSite(supabase, site.id); load() }}
                  className="text-gray-300 hover:text-red-400 transition-colors"
                  aria-label={`Remove ${site.domain}`}
                >
                  <IconTrash className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="text-xs text-gray-500 space-y-0.5" data-testid="site-audit-fixes">
              <p>{AUDIT_LABEL}</p>
              <p>
                Automatic fixes:{' '}
                {fixStatus[site.id]?.fixes.label ??
                  (connections[site.id]?.cms_type === 'github'
                    ? 'Connected via GitHub'
                    : 'Not connected: connect to let SEORANKO open fix PRs')}
              </p>
            </div>
            <div className="flex items-center gap-2 pl-6">
              {site.reportShareToken ? (
                <>
                  <span className="text-xs text-green-600">Fix report link active</span>
                  <button
                    onClick={() => copyShareLink(site.id, site.reportShareToken!)}
                    className="text-xs text-blue-600 hover:text-blue-700"
                  >
                    {copiedShareFor === site.id ? 'Copied!' : 'Copy link'}
                  </button>
                  <button
                    onClick={() => revokeShareLink(site.id)}
                    disabled={shareBusy === site.id}
                    className="text-xs text-gray-400 hover:text-red-500 disabled:opacity-50"
                  >
                    {shareBusy === site.id ? 'Revoking…' : 'Revoke'}
                  </button>
                </>
              ) : (
                <button
                  onClick={() => generateShareLink(site.id)}
                  disabled={shareBusy === site.id}
                  className="text-xs text-gray-400 hover:text-orange-500 disabled:opacity-50"
                >
                  {shareBusy === site.id ? 'Creating…' : 'Create shareable fix report link'}
                </button>
              )}
            </div>
            <div
              id={`site-jurisdiction-${site.id}`}
              className="pl-6 pt-2 space-y-1"
            >
              {site.id === sites[0]?.id ? (
                <span id="site-jurisdiction" className="sr-only">
                  Site jurisdiction
                </span>
              ) : null}
              <label className="text-xs text-[#6B6B6B] block">
                Site jurisdiction
                <select
                  className="mt-1 w-full max-w-xs border border-[#E8E8E4] rounded px-2 py-1 text-sm text-gray-900 bg-white"
                  value={site.privacyJurisdiction || ''}
                  disabled={jurisdictionBusy === site.id}
                  onChange={(e) => {
                    const value = e.target.value
                    setJurisdictionBusy(site.id)
                    setJurisdictionMsg((m) => ({ ...m, [site.id]: '' }))
                    void (async () => {
                      try {
                        const res = await fetch(
                          '/api/connected-sites/jurisdiction',
                          {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              siteId: site.id,
                              jurisdiction: value || null,
                            }),
                          },
                        )
                        const body = (await res.json()) as {
                          error?: string
                          resolvedFindingIds?: string[]
                        }
                        if (!res.ok) throw new Error(body.error || 'Save failed')
                        await load()
                        setJurisdictionMsg((m) => ({
                          ...m,
                          [site.id]:
                            (body.resolvedFindingIds?.length || 0) > 0
                              ? 'Saved — jurisdiction finding closed. Other privacy wording still needs your review.'
                              : 'Saved. SEORANKO will not write legal text automatically.',
                        }))
                      } catch (err) {
                        setJurisdictionMsg((m) => ({
                          ...m,
                          [site.id]:
                            err instanceof Error ? err.message : 'Save failed',
                        }))
                      } finally {
                        setJurisdictionBusy(null)
                      }
                    })()
                  }}
                >
                  <option value="">Not set</option>
                  {SITE_JURISDICTION_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-[11px] text-[#9B9B9B]">
                Used to choose supervisory-authority wording. Never auto-applied
                to the live site.
              </p>
              {jurisdictionMsg[site.id] ? (
                <p className="text-[11px] text-[#6B6B6B]">
                  {jurisdictionMsg[site.id]}
                </p>
              ) : null}
            </div>
            <PrivacyNoticeAssembler siteId={site.id} siteDomain={site.domain} />
          </div>
        ))}
      </div>

      {connectTarget && (
        <ConnectSiteModal
          domain={connectTarget.domain}
          currentCmsType={connections[connectTarget.id]?.cms_type || null}
          onClose={() => setConnectTarget(null)}
        />
      )}
    </div>
  )
}
