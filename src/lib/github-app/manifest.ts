/**
 * GitHub App manifest for one-click registration (launch 1.5).
 */

import { GITHUB_APP_URLS } from './urls'

/**
 * Permissions: contents R/W, PRs R/W, commit statuses W, metadata R,
 * deployments R (production deploy wait + deployment_status events).
 */
export const SEORANKO_GITHUB_APP_PERMISSIONS = {
  contents: 'write',
  pull_requests: 'write',
  statuses: 'write',
  deployments: 'read',
  metadata: 'read',
} as const

/**
 * Events that GitHub delivers to every App automatically and rejects in
 * `default_events` ("Default events unsupported: installation and
 * installation_repositories"). Only list subscribe-able events that are
 * genuinely required. Webhook handlers still process installation
 * deliveries — they arrive regardless of this list.
 */
export const SEORANKO_GITHUB_APP_EVENTS: readonly string[] = [
  // Fix runs advance on these (src/lib/github-app/fix-run-events.ts); the
  // pg_cron heartbeat remains the fallback if a delivery is missed.
  'pull_request',
  'deployment_status',
]

/** Events GitHub refuses in App Manifest default_events. */
export const GITHUB_APP_MANIFEST_UNSUPPORTED_EVENTS = [
  'installation',
  'installation_repositories',
] as const

export function buildSeorankoGithubAppManifest(): Record<string, unknown> {
  return {
    name: 'SEORANKO',
    url: GITHUB_APP_URLS.homepage,
    description:
      'SEORANKO findings fix-flow: open PRs and report commit statuses on connected sites.',
    public: false,
    redirect_url: GITHUB_APP_URLS.manifestRedirect,
    callback_urls: [GITHUB_APP_URLS.oauthCallback],
    setup_url: GITHUB_APP_URLS.setup,
    setup_on_update: true,
    request_oauth_on_install: true,
    hook_attributes: {
      url: GITHUB_APP_URLS.webhook,
      active: true,
    },
    default_permissions: { ...SEORANKO_GITHUB_APP_PERMISSIONS },
    default_events: [...SEORANKO_GITHUB_APP_EVENTS],
  }
}
