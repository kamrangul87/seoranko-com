import type { Evidence, Incident, Severity } from './types'

export type IncidentView = {
  id: string
  severity: Severity
  title: string
  why: string
  next: string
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
  nextCheckAt: string | null
  confirming: boolean
  watchingSince: string | null
  aiBlockedByChoice: string[]
  open: IncidentView[]
  recent: IncidentView[]
  homepage: string
  watched: string[]
}
