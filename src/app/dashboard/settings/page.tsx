'use client'
import Link from 'next/link'
import { DashboardNav } from '@/components/DashboardNav'
import { BetaOnboardingChecklist } from '@/components/BetaOnboardingChecklist'
import { SitesManager } from '@/components/SitesManager'

export default function SitesPage() {
  return (
    <div className="flex h-screen bg-[#FAFAF8] text-[#0F0F0F] overflow-hidden" style={{ fontFamily: "'Outfit', sans-serif", fontSize: '15px' }}>
      <DashboardNav />
      <main className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-8 py-8">
          <div className="mb-8">
            <h1 className="text-2xl font-bold mb-1">Sites</h1>
            <p className="text-[#6B6B6B] text-sm">
              Add your domains, connect GitHub for automatic fixes, and connect Google Search
              Console to see what Google last recorded for each URL.
            </p>
          </div>

          <div className="mb-6">
            <BetaOnboardingChecklist />
          </div>

          <div className="space-y-6">
            <div id="sites" className="bg-white border border-[#E8E8E4] rounded-[10px] p-6">
              <SitesManager />
            </div>
            <div id="search-console" className="bg-white border border-[#E8E8E4] rounded-[10px] p-6">
              <h3 className="text-base font-semibold text-gray-900">Google Search Console</h3>
              <p className="text-xs text-gray-500 mt-0.5 mb-3">
                Connect your Google account, choose which properties to track, and run URL
                Inspection to compare Google&apos;s view with the crawler&apos;s.
              </p>
              <Link
                href="/dashboard/settings/search-console"
                className="inline-flex items-center text-sm font-medium text-white bg-gray-900 hover:bg-gray-800 px-3 py-1.5 rounded-lg"
              >
                Open Search Console
              </Link>
            </div>
          </div>
        </div>
      </main>
    </div>
  )
}
