'use client'

import { GithubAppConnect } from '@/components/GithubAppConnect'
import { SitesManager } from '@/components/SitesManager'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { PageBody, PageHeader, SectionTitle } from '@/components/ui/PageHeader'
import { useSites } from '@/components/ui/SitesContext'

export default function SitesPage() {
  const { sites } = useSites()
  return (
    <PageBody>
      <PageHeader title="Sites" lead="The sites you audit, and what each one is connected to." />
      <div id="sites">
        <SitesManager />
      </div>
      {sites.length > 0 && (
        <section>
          <SectionTitle>Connections</SectionTitle>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <GithubAppConnect />
            <div id="search-console">
              <Card
                title="Google Search Console"
                aside={
                  <ButtonLink href="/dashboard/settings/search-console" variant="secondary">
                    Open Search Console
                  </ButtonLink>
                }
              >
                <p className="text-reading text-subtle">
                  Optional. See what Google last recorded for each page, next to what SEORANKO found.
                </p>
              </Card>
            </div>
          </div>
        </section>
      )}
    </PageBody>
  )
}
