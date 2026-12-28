import type { StatusTone } from '@/design/tokens'

/** The one place a status gets its words and classes. */
export const STATUS_META: Record<StatusTone, { label: string; chip: string; text: string }> = {
  blocks: { label: 'Blocks indexing', chip: 'bg-blocks-bg text-blocks', text: 'text-blocks' },
  needs: { label: 'Needs you', chip: 'bg-needs-bg text-needs', text: 'text-needs' },
  working: { label: 'Working', chip: 'bg-working-bg text-working', text: 'text-working' },
  live: { label: 'Verified live', chip: 'bg-live-bg text-live', text: 'text-live' },
  info: { label: 'Informational', chip: 'bg-info-bg text-info', text: 'text-info' },
}

export type { StatusTone }
