import type { ReactNode } from 'react'
import { fullDateTime } from '@/lib/fix-strategies/findings-ui/site-view'
import { Icon } from './Icon'

export type FixStep = {
  label: string
  state: 'done' | 'current' | 'failed' | 'todo'
  /** ISO time the step finished; null when it wasn't recorded. */
  at?: string | null
  detail?: ReactNode
}

const STATE = {
  done: { icon: 'live', cls: 'bg-live-bg text-live', word: 'Done' },
  current: { icon: 'working', cls: 'bg-working-bg text-working', word: 'In progress' },
  failed: { icon: 'needs', cls: 'bg-needs-bg text-needs', word: 'Failed' },
  todo: { icon: null, cls: 'border border-line-strong bg-surface text-subtle', word: 'Not yet' },
} as const

/** The path every fix takes, in order, with the time each step finished. */
export function FixStepper({ steps }: { steps: FixStep[] }) {
  return (
    <ol data-testid="fix-stepper" className="grid gap-y-0 lg:grid-cols-6">
      {steps.map((s, i) => {
        const st = STATE[s.state]
        const last = i === steps.length - 1
        return (
          <li
            key={s.label}
            data-state={s.state}
            data-print="keep"
            className="relative flex gap-4 pb-6 last:pb-0 print:pb-3 lg:block lg:pb-0 lg:pr-4"
          >
            {!last && (
              <span
                aria-hidden="true"
                className="absolute bottom-0 left-4 top-8 w-px bg-line lg:bottom-auto lg:left-8 lg:right-0 lg:top-4 lg:h-px lg:w-auto"
              />
            )}
            <span className={`relative flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full ${st.cls}`}>
              {st.icon && <Icon name={st.icon} className="h-5 w-5" />}
            </span>
            <div className="min-w-0 lg:mt-3">
              <p className="text-reading font-semibold">{s.label}</p>
              <p className="text-secondary text-subtle">
                {s.at ? (
                  <time dateTime={s.at}>{fullDateTime(s.at)}</time>
                ) : s.state === 'done' ? (
                  'Done, time not recorded'
                ) : (
                  st.word
                )}
              </p>
              {s.detail && <p className="text-secondary text-subtle">{s.detail}</p>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
