import type { ReactNode } from 'react'
// Self-hosted through next/font/local: no request leaves the site for fonts.
import { GeistSans } from 'geist/font/sans'
import { GeistMono } from 'geist/font/mono'
import '@/design/app.css'
import { DashboardShell } from '@/components/ui/DashboardShell'

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <div className={`ds-app ${GeistSans.variable} ${GeistMono.variable}`}>
      <DashboardShell>{children}</DashboardShell>
    </div>
  )
}
