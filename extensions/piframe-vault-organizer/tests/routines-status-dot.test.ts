import { describe, expect, it } from 'vitest'
import { evaluateTacticalStatusDot } from '../src/renderer/tactical-actions'

const NOW_MS = new Date(2027, 0, 2, 12, 0, 0, 0).getTime()

describe('evaluateTacticalStatusDot', () => {
  const evaluate = evaluateTacticalStatusDot

  it('returns null when there are no actions and no routines, or only stopped routines', () => {
    expect(evaluate([], [], NOW_MS)).toBeNull()
    expect(evaluate(undefined, undefined, NOW_MS)).toBeNull()
    expect(evaluate([], [{ status: 'stopped', endDate: '2027-04-01' }], NOW_MS)).toBeNull()
  })

  it('returns green for any ongoing routine regardless of null, future, today, or past endDate', () => {
    for (const endDate of [null, '2027-06-01', '2027-01-02', '2026-12-01']) {
      expect(evaluate([], [{ status: 'ongoing', endDate }], NOW_MS)).toEqual({
        color: 'green',
        label: 'Ongoing routine'
      })
    }
  })

  it('returns green for ongoing routine when actions are only done or cancelled', () => {
    expect(
      evaluate(
        [
          { dueAt: '2026-12-01', status: 'done' },
          { dueAt: '2026-12-01', status: 'cancelled' }
        ],
        [{ status: 'ongoing', endDate: null }],
        NOW_MS
      )
    ).toEqual({
      color: 'green',
      label: 'Ongoing routine'
    })
  })

  it('gives planned actions precedence over ongoing routines (red > yellow > green)', () => {
    const ongoing = [{ status: 'ongoing' as const, endDate: '2026-12-01' }]

    expect(evaluate([{ dueAt: '2027-01-10', status: 'planned' }], ongoing, NOW_MS)).toEqual({
      color: 'green',
      label: 'Planned action scheduled'
    })

    expect(evaluate([{ dueAt: '2027-01-02', status: 'planned' }], ongoing, NOW_MS)).toEqual({
      color: 'yellow',
      label: 'Planned action due within 24 hours'
    })

    expect(evaluate([{ dueAt: '2027-01-01', status: 'planned' }], ongoing, NOW_MS)).toEqual({
      color: 'red',
      label: 'Planned action overdue'
    })
  })
})
