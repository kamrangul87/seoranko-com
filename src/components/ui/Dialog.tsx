'use client'

import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from './Button'

export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      className="m-auto w-[calc(100vw-2rem)] max-w-lg rounded-card border border-line bg-surface p-6 text-ink backdrop:bg-ink/50"
    >
      <h2 className="break-words text-title-card font-semibold">{title}</h2>
      <div className="mt-3 space-y-4 text-reading">{children}</div>
      <div className="mt-6 flex justify-end">
        <Button variant="secondary" onClick={() => ref.current?.close()}>
          Close
        </Button>
      </div>
    </dialog>
  )
}
