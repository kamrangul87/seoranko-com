/**
 * Design tokens for the signed-in app: the only place a colour or a font size
 * is written down. tailwind.config.ts turns them into class names; components
 * in src/components/ui use those classes, and screens use the components.
 *
 * Allowed outside this file (checked by src/components/ui/design-tokens.test.ts):
 *  - src/components/SeorankoLogo.tsx: the logo artwork, shared with the
 *    marketing site.
 *  - the older names in tailwind.config.ts and src/app/globals.css: the
 *    marketing site and the public share report, restyled in a later phase.
 */

export const NEUTRAL = {
  /** Text and primary buttons. */
  ink: '#0B1220',
  /** Primary button hover. */
  'ink-soft': '#1D2638',
  /** Secondary text. */
  subtle: '#5B6472',
  /** Secondary text and rules on an ink background. */
  'on-ink': '#C9D0DB',
  'line-on-ink': '#475467',
  line: '#E6E8EC',
  /** Outline of inputs and secondary buttons (3:1 against the surface). */
  'line-strong': '#838C9B',
  surface: '#FFFFFF',
  canvas: '#F6F7F9',
} as const

/** Logo and small brand accents only. Never a status, never text. */
export const BRAND = { brand: '#FF6B2C' } as const

/** Strict meaning. Used for nothing but the status they name. */
export const STATUS = {
  blocks: { fg: '#B42318', bg: '#FEF3F2' },
  needs: { fg: '#B54708', bg: '#FFFAEB' },
  working: { fg: '#175CD3', bg: '#EFF8FF' },
  live: { fg: '#067647', bg: '#ECFDF3' },
  info: { fg: '#475467', bg: '#F2F4F7' },
} as const

export type StatusTone = keyof typeof STATUS

/** px, line height, letter spacing. */
export const TYPE = {
  /** Uppercase meta labels only. */
  meta: ['12px', '16px', '0.04em'],
  secondary: ['14px', '20px', '0'],
  /** The minimum for reading text. */
  reading: ['16px', '24px', '0'],
  'title-card': ['18px', '26px', '-0.006em'],
  'title-section': ['24px', '32px', '-0.014em'],
  'title-page': ['32px', '40px', '-0.022em'],
  headline: ['44px', '48px', '-0.03em'],
} as const

export const RADIUS = { card: '12px', control: '8px' } as const
export const CONTENT_MAX_WIDTH = '1120px'

/** Every text/background pair the components use. All must pass WCAG AA (4.5:1). */
export const TEXT_PAIRS: ReadonlyArray<{ name: string; fg: string; bg: string }> = [
  { name: 'ink on surface', fg: NEUTRAL.ink, bg: NEUTRAL.surface },
  { name: 'ink on canvas', fg: NEUTRAL.ink, bg: NEUTRAL.canvas },
  { name: 'subtle on surface', fg: NEUTRAL.subtle, bg: NEUTRAL.surface },
  { name: 'subtle on canvas', fg: NEUTRAL.subtle, bg: NEUTRAL.canvas },
  { name: 'surface on ink', fg: NEUTRAL.surface, bg: NEUTRAL.ink },
  { name: 'surface on ink-soft', fg: NEUTRAL.surface, bg: NEUTRAL['ink-soft'] },
  { name: 'on-ink on ink', fg: NEUTRAL['on-ink'], bg: NEUTRAL.ink },
  ...(Object.keys(STATUS) as StatusTone[]).flatMap((k) => [
    { name: `${k} on ${k}-bg`, fg: STATUS[k].fg, bg: STATUS[k].bg },
    { name: `${k} on surface`, fg: STATUS[k].fg, bg: NEUTRAL.surface },
    { name: `ink on ${k}-bg`, fg: NEUTRAL.ink, bg: STATUS[k].bg },
  ]),
]

/** Non-text pairs (control outlines, bars, focus ring): 3:1. */
export const NON_TEXT_PAIRS: ReadonlyArray<{ name: string; fg: string; bg: string }> = [
  { name: 'line-strong on surface', fg: NEUTRAL['line-strong'], bg: NEUTRAL.surface },
  { name: 'line-strong on canvas', fg: NEUTRAL['line-strong'], bg: NEUTRAL.canvas },
  { name: 'focus ring on canvas', fg: STATUS.working.fg, bg: NEUTRAL.canvas },
  { name: 'focus ring on surface', fg: STATUS.working.fg, bg: NEUTRAL.surface },
]

export const tailwindColors: Record<string, string> = {
  ...NEUTRAL,
  ...BRAND,
  ...Object.fromEntries(
    (Object.keys(STATUS) as StatusTone[]).flatMap((k) => [
      [k, STATUS[k].fg],
      [`${k}-bg`, STATUS[k].bg],
    ]),
  ),
}

export const tailwindFontSize: Record<string, [string, { lineHeight: string; letterSpacing: string }]> =
  Object.fromEntries(
    Object.entries(TYPE).map(([k, [size, lineHeight, letterSpacing]]) => [
      k,
      [size, { lineHeight, letterSpacing }] as [string, { lineHeight: string; letterSpacing: string }],
    ]),
  )
