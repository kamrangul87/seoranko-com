import type { ReadableView } from '@/lib/crawl-render/readability'
import type { Evidence, Incident, Severity } from './types'

export type IncidentView = {
  id: string
  severity: Severity
  title: string
  why: string
  next: string
  /** Where the setting lives on this site's platform, when we know it. */
  platformStep: string | null
  evidence: Evidence[]
  firstSeenAt: string
  confirmedAt: string
  lastSeenAt: string
  closedAt: string | null
  resolution: Incident['resolution']
  canAccept: boolean
  emailedAt: string | null
  /** Why the email has not gone out, when it has not. */
  emailNote: string | null
}

export type MonitorView = {
  enabled: boolean
  emails: boolean
  delivery: 'immediate' | 'digest'
  plan: { sites: number; everyDays: number; watchedPages: number; label: string; included: boolean }
  lastCheckAt: string | null
  unreachable: boolean
  /** The domain has no DNS record and we have never reached it. */
  noDns: boolean
  nextCheckAt: string | null
  confirming: boolean
  watchingSince: string | null
  aiBlockedByChoice: string[]
  open: IncidentView[]
  recent: IncidentView[]
  homepage: string
  watched: string[]
  /** The key pages without and with JavaScript; null = no finished crawl yet. */
  readable: ReadableView | null
}
