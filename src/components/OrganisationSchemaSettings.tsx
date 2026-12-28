'use client'
import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Field, Input, Textarea } from '@/components/ui/Field'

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

interface OrganisationSchemaSettingsProps {
  initial: Partial<OrgSettings>
  onSave: (data: OrgSettings) => Promise<void>
}

export function OrganisationSchemaSettings({ initial, onSave }: OrganisationSchemaSettingsProps) {
  const [data, setData] = useState<OrgSettings>({
    org_name: initial.org_name || '',
    org_url: initial.org_url || '',
    org_description: initial.org_description || '',
    org_linkedin: initial.org_linkedin || '',
    org_twitter: initial.org_twitter || '',
    org_github: initial.org_github || '',
    org_address_country: initial.org_address_country || '',
    org_founding_year: initial.org_founding_year || ''
  })
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  const update = (field: keyof OrgSettings) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setData(prev => ({ ...prev, [field]: e.target.value }))
    setSaved(false)
  }

  const handleSave = async () => {
    setSaving(true)
    await onSave(data)
    setSaving(false)
    setSaved(true)
    setTimeout(() => setSaved(false), 3000)
  }

  return (
    <Card title="Organisation details">
      <p className="text-reading text-subtle">
        Kept with your account. SEORANKO doesn&apos;t publish them or add them to your site.
      </p>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <Field label="Organisation name">
          <Input value={data.org_name} onChange={update('org_name')} />
        </Field>
        <Field label="Website">
          <Input type="url" value={data.org_url} onChange={update('org_url')} placeholder="https://www.example.com" />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Short description">
            <Textarea value={data.org_description} onChange={update('org_description')} rows={2} />
          </Field>
        </div>
        <Field label="LinkedIn page">
          <Input type="url" value={data.org_linkedin} onChange={update('org_linkedin')} placeholder="https://" />
        </Field>
        <Field label="X profile">
          <Input type="url" value={data.org_twitter} onChange={update('org_twitter')} placeholder="https://" />
        </Field>
        <Field label="GitHub organisation">
          <Input type="url" value={data.org_github} onChange={update('org_github')} placeholder="https://" />
        </Field>
        <Field label="Country code" help="Two letters, such as DE or US.">
          <Input value={data.org_address_country} onChange={update('org_address_country')} />
        </Field>
        <Field label="Year founded">
          <Input type="number" value={data.org_founding_year} onChange={update('org_founding_year')} />
        </Field>
      </div>
      <Button className="mt-6" onClick={handleSave} disabled={saving}>
        {saving ? 'Saving…' : saved ? 'Saved' : 'Save details'}
      </Button>
    </Card>
  )
}
