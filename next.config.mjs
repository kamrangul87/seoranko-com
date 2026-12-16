import { withSentryConfig } from '@sentry/nextjs'

/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    serverComponentsExternalPackages: ['sharp', '@sparticuz/chromium', 'puppeteer-core'],
  },
  transpilePackages: ['d3-force', 'd3-quadtree', 'd3-dispatch', 'd3-timer'],
  async redirects() {
    // Temporary (307 via permanent: false) — legacy content/keyword/ranking
    // surfaces → Overview. Mirrors LEGACY_DASHBOARD_ROUTES in
    // src/lib/legacy-dashboard-routes.ts; middleware also enforces these.
    // Do not delete the page files in this pass.
    const legacyToOverview = [
      '/dashboard/sitemap',
    ]
    return legacyToOverview.map((source) => ({
      source,
      destination: '/dashboard',
      permanent: false,
    }))
  },
};

export default withSentryConfig(nextConfig, {
  // Upload source maps when SENTRY_AUTH_TOKEN is set (CI / Vercel).
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  silent: !process.env.SENTRY_AUTH_TOKEN,
  widenClientFileUpload: true,
  disableLogger: true,
  automaticVercelMonitors: true,
  sourcemaps: {
    disable: !process.env.SENTRY_AUTH_TOKEN,
  },
})
