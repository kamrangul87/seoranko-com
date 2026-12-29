import type { Metadata } from 'next'
import { UnsubscribeForm } from '@/components/UnsubscribeForm'

export const metadata: Metadata = { title: 'Unsubscribe | SEORANKO', robots: { index: false, follow: false } }

export default function UnsubscribePage({ params }: { params: { token: string } }) {
  return (
    <main className="min-h-screen bg-canvas px-4 py-16 text-ink">
      <div className="mx-auto max-w-[600px]">
        <UnsubscribeForm token={params.token} />
      </div>
    </main>
  )
}
