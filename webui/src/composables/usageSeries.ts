/**
 * The per-day series behind the usage chart.
 *
 * `by_day` is a sparse map: it holds only the days something actually ran. Drawing those
 * keys side by side, evenly spaced, makes 10/31 and 11/07 look like consecutive days, so a
 * reader infers a steady weekly rhythm where there was a week of nothing. The series below
 * fills the window with every calendar day, marks the empty ones, and lets the chart show a
 * gap as a gap.
 */

export interface UsageBucket {
  prompt: number
  completion: number
  total: number
  count: number
}

export interface DayPoint extends UsageBucket {
  /** `YYYY-MM-DD`, local time. */
  day: string
  /** Nothing ran on this date: it is inside the window, not missing from the data. */
  gap: boolean
}

export interface DaySeries {
  points: DayPoint[]
  first: string
  last: string
}

const EMPTY: UsageBucket = { prompt: 0, completion: 0, total: 0, count: 0 }

function num(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function bucketOf(raw: Partial<UsageBucket> | undefined): UsageBucket {
  return {
    prompt: num(raw?.prompt),
    completion: num(raw?.completion),
    total: num(raw?.total),
    count: num(raw?.count),
  }
}

/** Local calendar day as `YYYY-MM-DD`. Built by hand: `toISOString` shifts the date in UTC+8. */
export function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/**
 * Parse a bucket key into a local date.
 *
 * Core writes `YYYY-MM-DD`, but a key may arrive as a full timestamp after a hand-edited
 * export. Only the date part is read, and it is read as local time so the day does not
 * shift by the UTC offset.
 */
export function parseDay(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(key)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? null : date
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  next.setDate(next.getDate() + days)
  return next
}

function midnight(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function build(buckets: Map<string, UsageBucket>, end: Date, days: number): DayPoint[] {
  const points: DayPoint[] = []
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const key = dayKey(addDays(end, -offset))
    const bucket = buckets.get(key)
    points.push(bucket ? { day: key, ...bucket, gap: false } : { day: key, ...EMPTY, gap: true })
  }
  return points
}

/**
 * A continuous `windowDays` series ending on the most useful day.
 *
 * The window normally ends today. Two exceptions, both of which keep real data on screen
 * instead of an empty grid:
 *  - the newest record is in the future (clock skew, a restored backup) → end there;
 *  - nothing ran inside the window at all → end on the newest record, so the chart shows the
 *    last stretch of activity rather than 30 blank columns. `first`/`last` always describe
 *    the window actually drawn, so the caller can print it.
 */
export function buildDaySeries(
  byDay: Record<string, Partial<UsageBucket>> | null | undefined,
  windowDays: number,
  now: Date,
): DaySeries {
  const days = Math.floor(windowDays)
  if (!Number.isFinite(days) || days <= 0) return { points: [], first: '', last: '' }

  const buckets = new Map<string, UsageBucket>()
  let newest: Date | null = null
  for (const [key, raw] of Object.entries(byDay || {})) {
    const date = parseDay(key)
    if (!date) continue
    buckets.set(dayKey(date), bucketOf(raw))
    if (!newest || date > newest) newest = date
  }

  const today = midnight(now)
  let end = newest && newest > today ? newest : today
  let points = build(buckets, end, days)

  if (newest && points.every((point) => point.gap)) {
    end = newest
    points = build(buckets, end, days)
  }

  return { points, first: points[0].day, last: points[points.length - 1].day }
}

/** How many columns to skip between axis labels, so a 30-day axis stays readable. */
export function labelStep(count: number, maxLabels = 7): number {
  if (count <= 0) return 1
  return Math.max(1, Math.ceil(count / Math.max(1, maxLabels)))
}
