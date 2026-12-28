import Link from 'next/link'
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react'

type Variant = 'primary' | 'secondary' | 'quiet'

const BASE =
  'inline-flex min-h-[40px] items-center justify-center gap-2 rounded-control text-secondary font-medium transition-colors disabled:opacity-50'

const VARIANT: Record<Variant, string> = {
  primary: 'bg-ink px-4 py-2 text-surface hover:bg-ink-soft',
  secondary: 'border border-line-strong bg-surface px-4 py-2 text-ink hover:bg-canvas',
  quiet: 'py-2 text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink',
}

export function buttonClass(variant: Variant = 'primary', className = ''): string {
  return `${BASE} ${VARIANT[variant]} ${className}`
}

export function Button({
  variant = 'primary',
  className = '',
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type={type} className={buttonClass(variant, className)} {...rest} />
}

/** Internal routes use next/link; `external` opens a new tab. */
export function ButtonLink({
  href,
  variant = 'primary',
  className = '',
  external,
  children,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & {
  href: string
  variant?: Variant
  external?: boolean
  children: ReactNode
}) {
  const cls = buttonClass(variant, className)
  if (external) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={cls} {...rest}>
        {children}
      </a>
    )
  }
  return (
    <Link href={href} className={cls} {...rest}>
      {children}
    </Link>
  )
}

/** A link inside a sentence. */
export function TextLink({
  href,
  external,
  className = '',
  children,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; external?: boolean; children: ReactNode }) {
  const cls = `font-medium text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink ${className}`
  if (external) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={cls} {...rest}>
        {children}
      </a>
    )
  }
  return (
    <Link href={href} className={cls} {...rest}>
      {children}
    </Link>
  )
}
