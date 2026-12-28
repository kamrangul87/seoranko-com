import type { ReactNode } from 'react'

const PATHS = {
  // Status icons: one shape each, so a status never relies on colour alone.
  blocks: (
    <>
      <path d="M7.9 2.5h8.2l5.4 5.4v8.2l-5.4 5.4H7.9l-5.4-5.4V7.9z" />
      <path d="M8 12h8" />
    </>
  ),
  needs: (
    <>
      <path d="M12 3.2 1.9 20.5h20.2z" />
      <path d="M12 9.5v4.6M12 17.3v.1" />
    </>
  ),
  working: (
    <>
      <path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1" />
      <path d="M20.8 2.8v4.4h-4.4" />
    </>
  ),
  live: (
    <>
      <circle cx="12" cy="12" r="9.2" />
      <path d="m7.8 12.3 2.8 2.8 5.7-6" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9.2" />
      <path d="M12 11.2v5M12 7.7v.1" />
    </>
  ),
  sites: (
    <>
      <circle cx="12" cy="12" r="9.2" />
      <path d="M2.8 12h18.4M12 2.8c2.6 2.7 3.9 5.8 3.9 9.2s-1.3 6.5-3.9 9.2c-2.6-2.7-3.9-5.8-3.9-9.2S9.4 5.5 12 2.8z" />
    </>
  ),
  audit: (
    <>
      <circle cx="10.8" cy="10.8" r="7.3" />
      <path d="m16.2 16.2 5 5M7.8 11l2.1 2.1 4-4.2" />
    </>
  ),
  fixes: <path d="M14.6 6.2a4.6 4.6 0 0 1 5.9-1.4l-3 3 .3 2.2 2.2.3 1.8-1.8a4.7 4.7 0 0 1-6.6 5.1L8 20.8a2.6 2.6 0 0 1-3.7-3.7l7.3-7.2a4.6 4.6 0 0 1 3-3.7z" />,
  billing: (
    <>
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <path d="M2.5 10h19M6.5 15h4" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h9M17.5 7H20M4 17h2.5M11 17h9" />
      <circle cx="15.2" cy="7" r="2.3" />
      <circle cx="8.7" cy="17" r="2.3" />
    </>
  ),
  chevron: <path d="m6 9.5 6 6 6-6" />,
  back: <path d="M19.5 12h-15M11 5.5 4.5 12l6.5 6.5" />,
  close: <path d="m5.5 5.5 13 13M18.5 5.5l-13 13" />,
  plus: <path d="M12 4.5v15M4.5 12h15" />,
  external: <path d="M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" />,
  print: <path d="M7 8.5V3h10v5.5M7 17.5H4.5a1.5 1.5 0 0 1-1.5-1.5v-6a1.5 1.5 0 0 1 1.5-1.5h15A1.5 1.5 0 0 1 21 10v6a1.5 1.5 0 0 1-1.5 1.5H17M7 14h10v7H7z" />,
} satisfies Record<string, ReactNode>

export type IconName = keyof typeof PATHS

export function Icon({ name, className = 'h-5 w-5' }: { name: IconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-icon={name}
      className={`flex-shrink-0 ${className}`}
    >
      {PATHS[name]}
    </svg>
  )
}
