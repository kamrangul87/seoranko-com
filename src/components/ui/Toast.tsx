'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Icon } from './Icon'
import { STATUS_META, type StatusTone } from './status'

type ToastItem = { id: number; status: StatusTone; message: string; testId?: string }
type Show = (message: string, opts?: { status?: StatusTone; testId?: string }) => void

const ToastContext = createContext<Show>(() => undefined)

export function useToast(): Show {
  return useContext(ToastContext)
}

const VISIBLE_MS = 6000

/** Confirms something the person just did. Errors stay on the page as a Notice instead. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastItem | null>(null)
  const show = useCallback<Show>((message, opts) => {
    setToast({ id: Date.now(), message, status: opts?.status ?? 'info', testId: opts?.testId })
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), VISIBLE_MS)
    return () => clearTimeout(t)
  }, [toast])

  const value = useMemo(() => show, [show])
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        data-print="hide"
        className="pointer-events-none fixed inset-x-4 bottom-24 z-50 flex justify-center lg:bottom-8"
      >
        {toast && (
          <div
            key={toast.id}
            data-testid={toast.testId ?? 'toast'}
            className="pointer-events-auto flex max-w-md items-center gap-3 rounded-card border border-line bg-surface py-2 pl-4 pr-2 shadow-md"
          >
            <Icon name={toast.status} className={`h-5 w-5 ${STATUS_META[toast.status].text}`} />
            <p className="text-secondary font-medium">{toast.message}</p>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => setToast(null)}
              className="flex h-10 w-10 items-center justify-center rounded-control text-subtle hover:text-ink"
            >
              <Icon name="close" className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </ToastContext.Provider>
  )
}
