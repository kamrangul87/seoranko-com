import { describe, expect, it } from 'vitest'
import { countPassingDays } from './store'

const NOW = Date.parse('2026-12-28T12:00:00Z')
const run = (status: 'passed' | 'failed' | 'running', at: string) => ({ status, started_at: at, finished_at: at })

describe('consecutive passing e2e days', () => {
  it('counts a day once, however many runs pass on it', () => {
    const rows = [run('passed', '2026-12-28T06:20:00Z')]
    expect(countPassingDays(rows, NOW)).toBe(1)
    expect(countPassingDays(rows, NOW, true)).toBe(1)
    expect(countPassingDays([], NOW, true)).toBe(1)
  })

  it('one pass is enough for a day with failures', () => {
    const rows = [
      run('failed', '2026-12-28T06:20:00Z'),
      run('passed', '2026-12-28T09:00:00Z'),
      run('passed', '2026-12-27T06:20:00Z'),
    ]
    expect(countPassingDays(rows, NOW)).toBe(2)
  })

  it('resets on a day whose runs all failed, today included', () => {
    const yesterday = run('passed', '2026-12-27T06:20:00Z')
    expect(countPassingDays([run('failed', '2026-12-28T06:20:00Z'), yesterday], NOW)).toBe(0)
    expect(
      countPassingDays(
        [run('passed', '2026-12-28T06:20:00Z'), run('failed', '2026-12-27T06:20:00Z'), run('passed', '2026-12-26T06:20:00Z')],
        NOW,
      ),
    ).toBe(1)
  })

  it('keeps the streak while today has nothing finished, and ends it at a day without runs', () => {
    expect(countPassingDays([run('running', '2026-12-28T11:59:00Z'), run('passed', '2026-12-27T06:20:00Z')], NOW)).toBe(1)
    expect(countPassingDays([run('passed', '2026-12-28T06:00:00Z'), run('passed', '2026-12-26T06:00:00Z')], NOW)).toBe(1)
  })
})
