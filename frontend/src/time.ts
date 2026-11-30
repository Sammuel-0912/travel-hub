import type { TripEvent } from './types'

const WEEKDAYS = '日一二三四五六'
const DAY_MS = 86_400_000

/** 某時區的「今天」（偏移 offsetDays 天），格式 YYYY-MM-DD */
export function dateIn(tz: string, offsetDays = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(Date.now() + offsetDays * DAY_MS),
  )
}

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)

export function dayLabel(date: string, tz: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  const base = `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${WEEKDAYS[d.getUTCDay()]}）`
  const rel = { [dateIn(tz, -1)]: '昨天', [dateIn(tz)]: '今天', [dateIn(tz, 1)]: '明天' }[date]
  return rel ? `${rel} · ${base}` : base
}

export const timeOf = (dt: string | null) => (dt && dt.length > 10 ? dt.slice(11, 16) : '')
export const dateOf = (dt: string | null) => (dt ? dt.slice(0, 10) : null)

export type DayEntry = { event: TripEvent; kind: 'start' | 'stay' | 'checkout' }
export type Day = { date: string | null; entries: DayEntry[] }

/** 依日期分組；飯店會在住宿期間每天出現（入住／續住／退房）。未定日期放最後。 */
export function groupByDay(events: TripEvent[]): Day[] {
  const days = new Map<string, DayEntry[]>()
  const undated: DayEntry[] = []
  const push = (date: string, entry: DayEntry) => (days.get(date) ?? days.set(date, []).get(date)!).push(entry)

  for (const event of events) {
    const start = dateOf(event.start_at)
    if (!start) {
      undated.push({ event, kind: 'start' })
      continue
    }
    push(start, { event, kind: 'start' })
    const end = dateOf(event.end_at)
    if (event.category === 'hotel' && end && end > start) {
      for (let d = addDays(start, 1), i = 0; d < end && i < 30; d = addDays(d, 1), i++) push(d, { event, kind: 'stay' })
      push(end, { event, kind: 'checkout' })
    }
  }

  const sortKey = (e: DayEntry) => (e.kind === 'stay' ? '00:00' : e.kind === 'checkout' ? timeOf(e.event.end_at) || '10:00' : timeOf(e.event.start_at) || '99:99')
  const result: Day[] = [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, entries]) => ({ date, entries: entries.sort((a, b) => sortKey(a).localeCompare(sortKey(b))) }))
  if (undated.length) result.push({ date: null, entries: undated })
  return result
}
