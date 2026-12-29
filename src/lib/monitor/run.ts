import 'server-only'
import * as Sentry from '@sentry/nextjs'
import { domainResolves } from '@/lib/domain-resolves'
import { safeCrawlFetch } from '@/lib/fix-strategies/findings-ui/crawl/safe-crawl-fetch'
import { createServiceRoleClient } from '@/lib/supabase/service-role'
import { flushAlerts, sendWithResend } from './alerts'
import { runBatch } from './runner'
import { supabaseAlertStore, supabaseMonitorStore } from './store'
import { readTls } from './tls'

const APP_URL = () => (process.env.NEXT_PUBLIC_APP_URL?.trim() || 'https://www.seoranko.com').replace(/\/+$/, '')

/** One pg_cron call: check the due sites, then send what is waiting. */
export async function runMonitor() {
  const batch = await runBatch({
    store: supabaseMonitorStore(),
    fetchUrl: safeCrawlFetch,
    readTls,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    resolves: domainResolves,
    onError(message, err, extra) {
      console.error(message, extra, err)
      Sentry.captureException(err, { fingerprint: ['site-monitor', message], extra })
    },
  })
  // Another batch is still running, and it sends its own alerts.
  if (batch.busy) return { ...batch, alerts: null }
  const alerts = await flushAlerts({
    store: supabaseAlertStore(),
    send: sendWithResend,
    now: () => Date.now(),
    appUrl: APP_URL(),
    warn(message, extra) {
      console.error(message, extra)
      Sentry.captureMessage(message, { level: 'warning', fingerprint: ['site-monitor', message], extra })
    },
  })
  return { ...batch, alerts }
}

const OVERDUE_MS = 2 * 3_600_000

/** Heartbeat: a watchdog that has stopped must not stay quiet. Once an hour. */
export async function alertOverdueMonitor(now = Date.now()): Promise<number> {
  if (new Date(now).getUTCMinutes() !== 10) return 0
  const { count, error } = await createServiceRoleClient()
    .from('monitor_state')
    .select('site_id, connected_sites!inner(notification_preferences!inner(monitoring_enabled))', { count: 'exact', head: true })
    .eq('connected_sites.notification_preferences.monitoring_enabled', true)
    .lt('next_check_at', new Date(now - OVERDUE_MS).toISOString())
  if (error) throw new Error(`overdue monitor checks: ${error.message}`)
  if (count) {
    const msg = `Site monitor: ${count} site${count === 1 ? ' is' : 's are'} over 2 hours late for a check`
    console.error(msg)
    Sentry.captureMessage(msg, { level: 'error', fingerprint: ['site-monitor-overdue'] })
  }
  return count ?? 0
}
