import { createHash } from 'node:crypto'
import { SCHEDULE_SLOT_MINUTES } from './constants'

const DAY = 86_400_000

/** The site's own time of day, spread evenly over the day by site ID. */
export function slotMs(siteId: string): number {
  const slots = (24 * 60) / SCHEDULE_SLOT_MINUTES
  const n = createHash('sha256').update(siteId).digest().readUInt32BE(0) % slots
  return n * SCHEDULE_SLOT_MINUTES * 60_000
}

/** The next slot about `everyDays` away (at least half a day less than that). */
export function nextCheckAt(siteId: string, nowMs: number, everyDays: number): Date {
  const earliest = nowMs + everyDays * DAY - DAY / 2
  let t = Math.floor(nowMs / DAY) * DAY + slotMs(siteId)
  while (t < earliest) t += DAY
  return new Date(t)
}

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}
