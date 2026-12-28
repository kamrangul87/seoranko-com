import type { HTMLAttributes, ReactNode } from 'react'

export function Card({
  title,
  aside,
  children,
  className = '',
  padded = true,
  ...rest
}: Omit<HTMLAttributes<HTMLElement>, 'title'> & {
  title?: ReactNode
  /** Right of the title: a chip or a button. */
  aside?: ReactNode
  padded?: boolean
}) {
  return (
    <section
      className={`rounded-card border border-line bg-surface ${padded ? 'p-5 sm:p-6' : ''} ${className}`}
      {...rest}
    >
      {(title || aside) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          {title && <h2 className="text-title-card font-semibold">{title}</h2>}
          {aside}
        </div>
      )}
      {children}
    </section>
  )
}
