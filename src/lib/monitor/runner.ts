/**
 * One batch: claim the due sites, check each, turn confirmed breaks into
 * incidents. Emails leave through the outbox (alerts.ts).
 */
import {
  BATCH_BUDGET_MS,
  CONFIRM_AFTER_MS,
  CONFIRM_MAX_ATTEMPTS,
  LEASE_SECONDS,
  MAX_SITES_PER_BATCH,
  UNREACHABLE_DAYS,
} from './constants'
import { collect, sha, type CollectDeps, type Scope } from './collect'
import { evaluate, nextBaseline } from './evaluate'
import { isPlaceholderDomain, type SiteSkipReason } from '@/lib/placeholder-sites'
import { nextCheckAt, utcDay } from './schedule'
import type { MonitorPlanLimits } from '@/lib/stripe/plan-limits'
import type { Evidence, Incident, IncidentKind, MonitorSite, PendingBreak, SiteValues, Verdict } from './types'

export type StatePatch = Partial<{
  next_check_at: string
  confirm_at: string | null
  confirm_attempts: number
  pending: PendingBreak[]
  baseline: MonitorSite['baseline']
  baseline_at: string
  last_check_at: string
  last_outcome: string
  unreachable_days: number
  last_unreachable_day: string | null
  lease_until: null
}>

export type NewIncident = Omit<Incident, 'id' | 'closed_at' | 'resolution' | 'recovery'>

export type MonitorStore = {
  claimDue(limit: number, leaseSeconds: number): Promise<{ busy: boolean; sites: MonitorSite[] }>
  /** Null = plan data could not be read. */
  planFor(userId: string): Promise<MonitorPlanLimits>
  /** The user's monitored sites, default site first, then oldest. */
  siteOrder(userId: string): Promise<string[]>
  watchedPages(site: MonitorSite, homepage: string, limit: number): Promise<string[]>
  knownSitemaps(siteId: string): Promise<string[]>
  openIncidents(siteId: string): Promise<Incident[]>
  /** False when the same problem is already open. */
  openIncident(row: NewIncident): Promise<boolean>
  touchIncidents(ids: string[], at: string): Promise<void>
  closeIncident(id: string, resolution: NonNullable<Incident['resolution']>, recovery: Evidence[] | null, at: string): Promise<void>
  saveCheck(row: {
    site_id: string
    user_id: string
    kind: 'daily' | 'confirm'
    outcome: 'healthy' | 'break' | 'unreachable'
    checked_at: string
    requests: number
    hash: string
    values: SiteValues
  }): Promise<void>
  saveState(siteId: string, patch: StatePatch): Promise<void>
}

export type RunnerDeps = CollectDeps & {
  store: MonitorStore
  now: () => number
  /** False when the domain has no DNS record at all. */
  resolves: (domain: string) => Promise<boolean>
  onError: (message: string, err: unknown, extra: Record<string, unknown>) => void
}

const keyOf = (v: { kind: string; url: string }) => `${v.kind}|${v.url}`
const PAGE_KINDS: ReadonlySet<IncidentKind> = new Set(['site-down', 'page-error', 'redirect', 'noindex', 'canonical', 'robots-blocks', 'not-readable'])
const TLS_KINDS: IncidentKind[] = ['tls-14', 'tls-3', 'tls-expired']

export const homepageOf = (domain: string) => `https://${domain}/`

export async function runBatch(deps: RunnerDeps) {
  const started = deps.now()
  const { busy, sites } = await deps.store.claimDue(MAX_SITES_PER_BATCH, LEASE_SECONDS)
  const checked: Array<{ siteId: string; result: string }> = []
  for (const site of sites) {
    if (deps.now() - started > BATCH_BUDGET_MS) {
      // Still due: the next batch takes it.
      await deps.store.saveState(site.site_id, { lease_until: null })
      checked.push({ siteId: site.site_id, result: 'postponed' })
      continue
    }
    try {
      checked.push({ siteId: site.site_id, result: await checkSite(site, deps) })
    } catch (err) {
      deps.onError('Site monitor: a check failed', err, { siteId: site.site_id })
      checked.push({ siteId: site.site_id, result: 'failed' })
      // Not again this quarter of an hour, and never lost for a whole day.
      await deps.store
        .saveState(site.site_id, {
          lease_until: null,
          next_check_at: new Date(Math.max(Date.parse(site.next_check_at), deps.now() + 3_600_000)).toISOString(),
        })
        .catch((e) => deps.onError('Site monitor: could not release a site', e, { siteId: site.site_id }))
    }
  }
  return { busy, checked }
}

export async function checkSite(site: MonitorSite, deps: RunnerDeps): Promise<string> {
  const { store } = deps
  const now = deps.now()
  const at = new Date(now).toISOString()

  // A site we have reached before is a real one: if its domain stops
  // resolving, that is a break to report, not a placeholder to skip.
  const skip: SiteSkipReason | null = isPlaceholderDomain(site.domain)
    ? 'placeholder_domain'
    : site.baseline == null && !(await deps.resolves(site.domain))
      ? 'does_not_resolve'
      : null
  if (skip) {
    // Once: the stored outcome keeps the next days quiet.
    if (site.last_outcome !== skip) console.info('[site-monitor] site skipped', { siteId: site.site_id, reason: skip })
    await store.saveState(site.site_id, {
      lease_until: null,
      last_outcome: skip,
      pending: [],
      confirm_at: null,
      next_check_at: nextCheckAt(site.site_id, now, 1).toISOString(),
    })
    return skip
  }

  // Fail closed: no plan, no check. The throw is logged by the batch.
  const plan = await store.planFor(site.user_id)
  const order = await store.siteOrder(site.user_id)
  const place = order.indexOf(site.site_id)
  if (place < 0 || place >= plan.sites) {
    await store.saveState(site.site_id, {
      lease_until: null,
      last_outcome: 'not_in_plan',
      pending: [],
      confirm_at: null,
      next_check_at: nextCheckAt(site.site_id, now, 1).toISOString(),
    })
    return 'not_in_plan'
  }

  const homepage = homepageOf(site.domain)
  const watched = await store.watchedPages(site, homepage, plan.watchedPages)
  const confirming = site.pending.length > 0 && site.confirm_at != null && Date.parse(site.confirm_at) <= now
  const open = await store.openIncidents(site.site_id)

  const scope: Scope = confirming
    ? confirmScope(site.pending, homepage, watched)
    : { pages: [homepage, ...watched.filter((u) => u !== homepage)], robots: true, sitemaps: 'all', tls: true }
  const known = scope.sitemaps === 'all' ? await store.knownSitemaps(site.site_id) : []
  const { values, requests } = await collect(
    {
      homepage,
      scope,
      baseline: site.baseline,
      knownSitemaps: known.length ? known : [`${homepage}sitemap.xml`],
      dayNumber: Math.floor(now / 86_400_000),
    },
    deps,
  )
  const verdicts = evaluate({ values, baseline: site.baseline, homepage, now })

  const home = values.pages?.find((p) => p.url === homepage)
  const expired = verdicts.some((v) => v.kind === 'tls-expired' && v.state === 'break')
  const unreachable = home != null && home.status == null && !home.brokenRedirect && !expired
  const breaks = verdicts.filter((v) => v.state === 'break')
  await store.saveCheck({
    site_id: site.site_id,
    user_id: site.user_id,
    kind: confirming ? 'confirm' : 'daily',
    outcome: unreachable ? 'unreachable' : breaks.length ? 'break' : 'healthy',
    checked_at: at,
    requests,
    hash: sha(JSON.stringify(values)),
    values,
  })

  const result = confirming
    ? await finishConfirm(site, verdicts, { store, now, at })
    : await finishDaily(site, { values, verdicts, breaks, open, watched, homepage, unreachable, plan }, { store, now, at })
  return result
}

function confirmScope(pending: PendingBreak[], homepage: string, watched: string[]): Scope {
  const pages = new Set<string>()
  const sitemaps: string[] = []
  let robots = false
  let tls = false
  for (const p of pending) {
    if (p.kind.startsWith('sitemap')) sitemaps.push(p.url)
    else if (p.kind.startsWith('tls')) tls = true
    else if (p.kind.startsWith('robots') || p.kind === 'ai-blocked') robots = true
    else pages.add(p.url)
  }
  // "Down with the whole site" is judged against the homepage.
  if ([...pages].some((u) => u !== homepage) && pending.some((p) => p.kind === 'site-down')) pages.add(homepage)
  const order = [homepage, ...watched]
  return { pages: [...pages].sort((a, b) => order.indexOf(a) - order.indexOf(b)), robots, sitemaps, tls }
}

type Ctx = { store: MonitorStore; now: number; at: string }

async function finishConfirm(site: MonitorSite, verdicts: Verdict[], { store, now, at }: Ctx): Promise<string> {
  const byKey = new Map(verdicts.map((v) => [keyOf(v), v]))
  const confirmed = new Map<IncidentKind, Array<{ was: PendingBreak; is: Verdict }>>()
  const unknown: PendingBreak[] = []
  for (const was of site.pending) {
    const is = byKey.get(keyOf(was))
    if (!is) unknown.push(was)
    else if (is.state === 'break') confirmed.set(was.kind, [...(confirmed.get(was.kind) ?? []), { was, is }])
    // state 'ok': gone within ten minutes, so nobody is told.
  }

  let opened = 0
  for (const [kind, items] of confirmed) {
    const isNew = await store.openIncident({
      site_id: site.site_id,
      user_id: site.user_id,
      kind,
      severity: items.some((i) => i.is.severity === 'critical') ? 'critical' : items[0].is.severity,
      subject: items[0].is.url,
      evidence: items.map(({ is }) => ({ url: is.url, before: is.before, after: is.after })),
      first_seen_at: items.map((i) => i.was.firstSeenAt).sort()[0],
      confirmed_at: at,
      last_seen_at: at,
    })
    if (isNew) opened += 1
  }

  const again = unknown.length > 0 && site.confirm_attempts + 1 < CONFIRM_MAX_ATTEMPTS
  await store.saveState(site.site_id, {
    lease_until: null,
    last_check_at: at,
    last_outcome: confirmed.size ? 'break' : unknown.length ? 'unreachable' : 'healthy',
    pending: again ? unknown : [],
    confirm_attempts: again ? site.confirm_attempts + 1 : 0,
    confirm_at: again ? new Date(now + CONFIRM_AFTER_MS).toISOString() : null,
  })
  return opened ? 'incident_opened' : again ? 'confirm_again' : 'not_confirmed'
}

async function finishDaily(
  site: MonitorSite,
  d: {
    values: SiteValues
    verdicts: Verdict[]
    breaks: Verdict[]
    open: Incident[]
    watched: string[]
    homepage: string
    unreachable: boolean
    plan: MonitorPlanLimits
  },
  { store, now, at }: Ctx,
): Promise<string> {
  const byKey = new Map(d.verdicts.map((v) => [keyOf(v), v]))
  const stage = d.breaks.find((v) => TLS_KINDS.includes(v.kind))?.kind
  const covered = new Set<string>()
  const stillOpen: string[] = []

  for (const i of d.open) {
    if (i.kind === 'unreachable') {
      if (d.unreachable) stillOpen.push(i.id)
      else await store.closeIncident(i.id, 'recovered', [{ url: d.homepage, before: 'No answer', after: 'Answers again' }], at)
      continue
    }
    if (stage && TLS_KINDS.includes(i.kind) && i.kind !== stage) {
      // The next stage opens its own incident; this one did not recover.
      await store.closeIncident(i.id, 'superseded', null, at)
      continue
    }
    const watchedNow = (url: string) => !PAGE_KINDS.has(i.kind) || url === d.homepage || d.watched.includes(url)
    const relevant = i.evidence.filter((e) => watchedNow(e.url))
    if (relevant.length === 0) {
      await store.closeIncident(i.id, 'accepted', null, at)
      continue
    }
    const seen = relevant.map((e) => byKey.get(`${i.kind}|${e.url}`))
    if (seen.every((v) => v?.state === 'ok')) {
      const recovery = seen.map((v, n) => ({ url: relevant[n].url, before: relevant[n].after, after: v!.after }))
      await store.closeIncident(i.id, 'recovered', recovery, at)
      continue
    }
    i.evidence.forEach((e) => covered.add(`${i.kind}|${e.url}`))
    if (seen.some((v) => v?.state === 'break')) stillOpen.push(i.id)
  }
  if (stillOpen.length) await store.touchIncidents(stillOpen, at)

  const today = utcDay(now)
  let days = site.unreachable_days
  if (!d.unreachable) days = 0
  else if (site.last_unreachable_day !== today) {
    days = site.last_unreachable_day === utcDay(now - 86_400_000) ? days + 1 : 1
  }
  // Only a site we have reached before can become unreachable.
  if (d.unreachable && days >= UNREACHABLE_DAYS && site.baseline && !d.open.some((i) => i.kind === 'unreachable')) {
    await store.openIncident({
      site_id: site.site_id,
      user_id: site.user_id,
      kind: 'unreachable',
      severity: 'critical',
      subject: d.homepage,
      evidence: [{ url: d.homepage, before: 'Answered', after: d.values.pages?.[0]?.error ?? 'No answer' }],
      first_seen_at: `${utcDay(now - (days - 1) * 86_400_000)}T00:00:00.000Z`,
      confirmed_at: at,
      last_seen_at: at,
    })
  }

  // Carry the first sighting over when a confirmation is already waiting.
  const firstSeen = new Map(site.pending.map((p) => [keyOf(p), p.firstSeenAt]))
  const pending: PendingBreak[] = d.breaks
    .filter((v) => !covered.has(keyOf(v)))
    .map((v) => ({ kind: v.kind, severity: v.severity, url: v.url, before: v.before, after: v.after, firstSeenAt: firstSeen.get(keyOf(v)) ?? at }))

  const first = site.baseline == null
  const baseline = d.unreachable ? site.baseline : nextBaseline(site.baseline, d.values, d.verdicts)
  await store.saveState(site.site_id, {
    lease_until: null,
    last_check_at: at,
    last_outcome: d.unreachable ? 'unreachable' : d.breaks.length ? 'break' : 'healthy',
    pending,
    confirm_attempts: 0,
    confirm_at: pending.length ? new Date(now + CONFIRM_AFTER_MS).toISOString() : null,
    unreachable_days: days,
    last_unreachable_day: d.unreachable ? today : null,
    // Without an answer, tomorrow is soon enough on every plan.
    next_check_at: nextCheckAt(site.site_id, now, d.unreachable ? 1 : d.plan.everyDays).toISOString(),
    baseline,
    ...(first && baseline ? { baseline_at: at } : {}),
  })
  if (d.unreachable) return 'unreachable'
  if (pending.length) return 'confirming'
  return first ? 'baseline' : d.breaks.length ? 'still_broken' : 'healthy'
}
