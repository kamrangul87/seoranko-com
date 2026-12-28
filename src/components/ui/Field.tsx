import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react'

const CONTROL =
  'mt-1.5 block min-h-[44px] w-full rounded-control border border-line-strong bg-surface px-3 py-2 text-reading text-ink placeholder:text-subtle disabled:opacity-60'

/** A visible label around one control, with optional help underneath. */
export function Field({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <label className="block text-secondary font-medium text-ink">
        {label}
        {children}
      </label>
      {help && <p className="mt-1.5 text-secondary text-subtle">{help}</p>}
    </div>
  )
}

export function Input({ className = '', ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`${CONTROL} ${className}`} {...rest} />
}
export function Textarea({ className = '', ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`${CONTROL} ${className}`} {...rest} />
}
export function Select({ className = '', ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`${CONTROL} ${className}`} {...rest} />
}
