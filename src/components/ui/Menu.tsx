'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'

/** Button that opens a small panel of links. Closes on Escape, outside click or a choice. */
export function Menu({
  label,
  trigger,
  children,
  align = 'left',
  testId,
}: {
  /** Accessible name of the button. */
  label: string
  trigger: ReactNode
  children: ReactNode
  align?: 'left' | 'right'
  testId?: string
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        button.current?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={root} className="relative min-w-0" data-testid={testId}>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-[40px] max-w-full items-center gap-2 rounded-control border border-line bg-surface px-3 py-2 text-secondary font-medium hover:bg-canvas"
      >
        {trigger}
      </button>
      {open && (
        <div
          onClick={() => setOpen(false)}
          className={`absolute top-full z-40 mt-2 max-h-[70vh] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-card border border-line bg-surface p-2 shadow-md ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {children}
        </div>
      )}
    </div>
  )
}

export const MENU_ITEM_CLASS =
  'flex min-h-[40px] w-full items-center gap-3 rounded-control px-3 py-2 text-left text-secondary font-medium text-ink hover:bg-canvas'
