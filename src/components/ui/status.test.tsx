import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { STATUS, type StatusTone } from '@/design/tokens'
import { FixStepper } from './FixStepper'
import { STATUS_META } from './status'
import { StatusChip } from './StatusChip'

const TONES = Object.keys(STATUS) as StatusTone[]

describe('StatusChip', () => {
  it.each(TONES)('%s shows an icon, words and its own colour', (tone) => {
    const html = renderToStaticMarkup(<StatusChip status={tone} />)
    expect(html).toContain('<svg')
    expect(html).toContain(STATUS_META[tone].label)
    expect(html).toContain(`bg-${tone}-bg`)
    expect(html).toContain(`text-${tone}`)
  })
  it('never loses its words', () => {
    expect(renderToStaticMarkup(<StatusChip status="live" label="" />)).toContain('Verified live')
  })
  it('gives each status its own icon and words', () => {
    const icons = TONES.map((t) => renderToStaticMarkup(<StatusChip status={t} />).match(/<svg[\s\S]*<\/svg>/)![0])
    expect(new Set(icons).size).toBe(TONES.length)
    expect(new Set(TONES.map((t) => STATUS_META[t].label)).size).toBe(TONES.length)
  })
})

describe('FixStepper', () => {
  const html = renderToStaticMarkup(
    <FixStepper
      steps={[
        { label: 'Proposed', state: 'done', at: '2026-12-28T07:47:25Z' },
        { label: 'PR opened', state: 'done', at: null },
        { label: 'Preview checked', state: 'current' },
        { label: 'Merged', state: 'failed' },
        { label: 'Live checked', state: 'todo' },
      ]}
    />,
  )
  it('says in words where each step stands', () => {
    for (const w of ['dateTime="2026-12-28T07:47:25Z"', 'Done, time not recorded', 'In progress', 'Failed', 'Not yet']) {
      expect(html).toContain(w)
    }
  })
  it('keeps red for problems that block indexing', () => {
    expect(html).not.toContain('text-blocks')
  })
})
