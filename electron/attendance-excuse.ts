import type { AttendanceExcuse, CalendarEvent } from '../shared/calendar-event'
import { attendanceClock } from '../shared/attendance-time'
import { millisecondsOfDay, timeOutRemark } from './schedule'

const asTime = (milliseconds: number) => new Date(milliseconds).toISOString().slice(11, 19)

export function attendanceExcuse(events: CalendarEvent[], date: string, start: string | null, end: string | null) {
  if (!start || !end || start >= end) return null
  const from = millisecondsOfDay(start)
  const to = millisecondsOfDay(end)
  const applied: CalendarEvent[] = []
  const overlaps = events.flatMap(event => {
    if (date < event.startDate || date > event.endDate) return []
    const left = event.startTime ? Math.max(from, millisecondsOfDay(event.startTime)) : from
    const right = event.endTime ? Math.min(to, millisecondsOfDay(event.endTime)) : to
    if (left >= right) return []
    applied.push(event)
    return [{ from: left, to: right }]
  }).sort((a, b) => a.from - b.from)
  if (!overlaps.length) return null

  const combined: typeof overlaps = []
  for (const period of overlaps) {
    const previous = combined.at(-1)
    if (previous && period.from <= previous.to) previous.to = Math.max(previous.to, period.to)
    else combined.push(period)
  }
  const required: typeof overlaps = []
  let cursor = from
  for (const period of combined) {
    if (cursor < period.from) required.push({ from: cursor, to: period.from })
    cursor = period.to
  }
  if (cursor < to) required.push({ from: cursor, to })
  const excusedSeconds = combined.reduce((total, period) => total + (period.to - period.from) / 1000, 0)
  const excuse: AttendanceExcuse = {
    events: applied, excusedSeconds, requiredSeconds: (to - from) / 1000 - excusedSeconds,
    periods: combined.map(period => ({ from: asTime(period.from), to: asTime(period.to) })),
  }
  return { excuse, required, end }
}

type Adjustment = NonNullable<ReturnType<typeof attendanceExcuse>>

export function requiredBefore(required: Adjustment['required'], time: number) {
  return required.reduce((total, period) => total + Math.max(0, Math.min(time, period.to) - period.from), 0)
}

export function requiredAfter(required: Adjustment['required'], time: number) {
  return required.reduce((total, period) => total + Math.max(0, period.to - Math.max(time, period.from)), 0)
}

export function excusedRemark({ excuse }: Adjustment) {
  return (excuse.events.find(event => event.startTime === null) ?? excuse.events[0]).type
}

export function missingAttendance(adjustment: Adjustment, date: string, clock: { date: string; time: string }) {
  const last = adjustment.required.at(-1)
  if (!last) return excusedRemark(adjustment)
  return date < clock.date || (date === clock.date && clock.time >= asTime(last.to)) ? 'Absent' : 'Awaiting attendance'
}

export function adjustedRemarks(adjustment: Adjustment, timeIn: string | null, timeOut: string | null,
  inMilliseconds = 0, outMilliseconds = 0) {
  const last = adjustment.required.at(-1)
  if (!last) return { timeInRemark: null, timeOutRemark: null }
  const arrived = timeIn ? millisecondsOfDay(timeIn) + inMilliseconds : 0
  const missed = requiredBefore(adjustment.required, arrived)
  return {
    timeInRemark: timeIn ? (missed > 15 * 60_000 ? 'Late' : 'On Time') as 'Late' | 'On Time' : null,
    timeOutRemark: timeOut ? millisecondsOfDay(timeOut) + outMilliseconds < last.to ? 'Undertime' as const :
      timeOutRemark(timeOut, adjustment.end, outMilliseconds) === 'Overtime' ? 'Overtime' as const : 'On Time' as const : null,
  }
}

export function scanMilliseconds(time: string | null, timestamp: string | null | undefined) {
  if (!time || !timestamp) return 0
  const instant = new Date(timestamp)
  // Stored scan times are Manila wall time. Corrections can replace either time independently.
  return Number.isFinite(+instant) && attendanceClock(instant).time === time ? instant.getUTCMilliseconds() : 0
}
