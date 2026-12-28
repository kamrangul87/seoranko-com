'use client'
import { useState, useEffect } from 'react'
import { Loading } from '@/components/ui/Loading'
import { PageBody, PageHeader } from '@/components/ui/PageHeader'
import { OrganisationSchemaSettings } from '@/components/OrganisationSchemaSettings'
import { ChangePasswordPanel } from '@/components/ChangePasswordPanel'
import { createClient } from '@/lib/supabase/client'
import type { User } from '@supabase/supabase-js'

interface OrgSettings {
  org_name: string
  org_url: string
  org_description: string
  org_linkedin: string
  org_twitter: string
  org_github: string
  org_address_country: string
  org_founding_year: string
}

export default function SettingsPage() {
  const [orgInitial, setOrgInitial] = useState<Partial<OrgSettings>>({})
  const [loading, setLoading] = useState(true)
  const [userId, setUserId] = useState<string | null>(null)

  useEffect(() => {
    const supabase = createClient()
    supabase.auth.getUser().then(async ({ data: { user } }: { data: { user: User | null } }) => {
      if (!user) { setLoading(false); return }
      setUserId(user.id)
      const { data } = await supabase.from('user_profiles').select('*').eq('id', user.id).single()
      if (data) {
        setOrgInitial({
          org_name: data.org_name || '',
          org_url: data.org_url || data.website_url || '',
          org_description: data.org_description || '',
          org_linkedin: data.org_linkedin || '',
          org_twitter: data.org_twitter || '',
          org_github: data.org_github || '',
          org_address_country: data.org_address_country || '',
          org_founding_year: data.org_founding_year ? String(data.org_founding_year) : '',
        })
      }
      setLoading(false)
    })
  }, [])

  async function handleSaveOrg(data: OrgSettings) {
    if (!userId) return
    const supabase = createClient()
    await supabase.from('user_profiles').update({
      org_name: data.org_name,
      org_url: data.org_url,
      org_description: data.org_description,
      org_linkedin: data.org_linkedin,
      org_twitter: data.org_twitter,
      org_github: data.org_github,
      org_address_country: data.org_address_country,
      org_founding_year: data.org_founding_year ? parseInt(data.org_founding_year) : null,
    }).eq('id', userId)
  }

  return (
    <PageBody narrow>
      <PageHeader title="Settings" lead="Your password and organisation details." />
      {loading ? (
        <Loading label="Loading your settings…" />
      ) : (
        <>
          <div id="account">
            <ChangePasswordPanel />
          </div>
          <OrganisationSchemaSettings initial={orgInitial} onSave={handleSaveOrg} />
        </>
      )}
    </PageBody>
  )
}
