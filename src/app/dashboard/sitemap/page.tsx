'use client'

import { Suspense } from 'react'
import { SitemapGeneratorPanel } from '@/components/SitemapGeneratorPanel'
import { Loading } from '@/components/ui/Loading'
import { PageBody, PageHeader } from '@/components/ui/PageHeader'

export default function SitemapPage() {
  return (
    <Suspense fallback={<Loading label="Loading…" />}>
      <PageBody>
        <PageHeader title="Sitemap" lead="Generate and check sitemap.xml from your last scan. Indexable URLs only." />
        <SitemapGeneratorPanel />
      </PageBody>
    </Suspense>
  )
}
