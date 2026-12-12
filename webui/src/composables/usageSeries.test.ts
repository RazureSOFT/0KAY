import { describe, expect, it } from 'vitest'
import { buildDaySeries, dayKey, labelStep, parseDay } from './usageSeries'

const now = new Date(2026, 11, 12) // 2026-12-12

describe('buildDaySeries', () => {
  it('draws every calendar day in the window, not just the days with a bucket', () => {
    // The bug this exists for: 10/31 and 11/07 sat next to each other, so the axis claimed a
    // weekly rhythm the data never had.
    const series = buildDaySeries(
      {
        '2026-12-10': { prompt: 10, completion: 1, total: 11, count: 2 },
        '2026-12-12': { prompt: 20, completion: 2, total: 22, count: 3 },
      },
      5,
      now,
    )
    expect(series.points.map((p) => p.day)).toEqual([
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
    ])
    expect(series.points.map((p) => p.gap)).toEqual([true, true, false, true, false])
    expect(series.first).toBe('2026-12-08')
    expect(series.last).toBe('2026-12-12')
  })

  it('keeps a day that ran nothing distinguishable from a day with no bucket', () => {
    const series = buildDaySeries({ '2026-12-11': { total: 0, prompt: 0, completion: 0, count: 1 } }, 2, now)
    const empty = series.points[0]
    expect(empty.day).toBe('2026-12-11')
    expect(empty.gap).toBe(false)
    expect(empty.count).toBe(1)
    expect(series.points[1].gap).toBe(true)
  })

  it('reads a full timestamp key as its date, in local time', () => {
    // `2026-12-11T23:30:00+08:00` is 12/11 to the person who ran it. Parsing it as UTC would
    // move the day, and the bucket would fall outside a 2-day window.
    const series = buildDaySeries({ '2026-12-11T23:30:00+08:00': { total: 5 } }, 2, now)
    expect(series.points.map((p) => p.day)).toEqual(['2026-12-11', '2026-12-12'])
    expect(series.points[0].total).toBe(5)
    expect(series.points[0].gap).toBe(false)
  })

  it('fills missing fields with zero instead of NaN', () => {
    const series = buildDaySeries({ '2026-12-12': { total: 7 } }, 1, now)
    expect(series.points[0]).toEqual({
      day: '2026-12-12',
      prompt: 0,
      completion: 0,
      total: 7,
      count: 0,
      gap: false,
    })
  })

  it('ends on the newest record when that is ahead of the clock', () => {
    const series = buildDaySeries({ '2026-12-20': { total: 9 } }, 3, now)
    expect(series.last).toBe('2026-12-20')
    expect(series.points.map((p) => p.total)).toEqual([0, 0, 9])
  })

  it('shows the last stretch of activity when the window would be empty', () => {
    // An install unused for two months: 30 blank columns say "broken", not "no usage".
    const series = buildDaySeries({ '2026-10-05': { total: 4 } }, 7, now)
    expect(series.last).toBe('2026-10-05')
    expect(series.first).toBe('2026-09-29')
    expect(series.points[6].total).toBe(4)
  })

  it('keeps today when the window has data, even if an older record exists', () => {
    const series = buildDaySeries({ '2026-10-05': { total: 4 }, '2026-12-11': { total: 8 } }, 3, now)
    expect(series.last).toBe('2026-12-12')
    expect(series.points.map((p) => p.total)).toEqual([0, 8, 0])
  })

  it('ignores keys that are not dates', () => {
    const series = buildDaySeries({ 'not-a-day': { total: 3 }, '2026-12-12': { total: 1 } }, 1, now)
    expect(series.points).toHaveLength(1)
    expect(series.points[0].total).toBe(1)
  })

  it('returns nothing for a non-positive window', () => {
    expect(buildDaySeries({ '2026-12-12': { total: 1 } }, 0, now)).toEqual({ points: [], first: '', last: '' })
    expect(buildDaySeries(null, -5, now).points).toEqual([])
  })
})

describe('dayKey', () => {
  it('does not shift the date by the UTC offset', () => {
    expect(dayKey(new Date(2026, 0, 1))).toBe('2026-01-01')
    expect(dayKey(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31')
  })

  it('round-trips through parseDay', () => {
    const date = parseDay('2026-02-28')
    expect(date && dayKey(date)).toBe('2026-02-28')
  })
})

describe('labelStep', () => {
  it('keeps a long axis to about seven labels', () => {
    expect(labelStep(30)).toBe(5)
    expect(labelStep(14)).toBe(2)
    expect(labelStep(7)).toBe(1)
  })

  it('never returns zero, which would label nothing', () => {
    expect(labelStep(0)).toBe(1)
    expect(labelStep(-3)).toBe(1)
  })
})
