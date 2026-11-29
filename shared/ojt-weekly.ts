import { dayLabel, weekdays } from './schedule'
import { attendanceClock, calendarDate, formatAttendanceTime, shiftDate } from './attendance-time'
import type { AttendanceExcuse } from './calendar-event'

export type OjtWeek = { from: string; to: string; status: 'Ongoing' | 'Completed'; coverageFrom?: string }
export type OjtDay = {
  date: string
  timeIn: string | null
  timeOut: string | null
  renderedSeconds: number | null
  remarks: string
  requiredSeconds?: number
  excuse?: AttendanceExcuse
}
export type OjtSheet = { attendeeId: number; name: string; number: string; days: OjtDay[] }
export type OjtWeeklyReport = { week: OjtWeek; sheets: OjtSheet[]; rows: (OjtDay & Omit<OjtSheet, 'days'>)[] }
export type OjtReportSnapshot = Pick<OjtWeeklyReport, 'week' | 'sheets'>
export type OjtIssuance = {
  referenceCode: string
  generatedAt: string
  from: string
  to: string
  ojtCount: number
}
export type OjtVerification = OjtIssuance & { pdfStatus: 'ready' | 'missing' | 'corrupt' }

export const ojtReportType = 'OJT Weekly Attendance Report'
export const referenceAlphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
export const referencePattern = new RegExp(`^EDP(?:-[${referenceAlphabet}]{4}){3}$`)

export function weekDates(from: string, length = 5) {
  return Array.from({ length }, (_, index) => shiftDate(from, index))
}

export function reportDates({ from, to, coverageFrom }: Pick<OjtWeek, 'from' | 'to' | 'coverageFrom'>) {
  const dates: string[] = []
  for (let date = coverageFrom ?? from; date <= to; date = shiftDate(date, 1)) {
    dates.push(date)
    if (date === to) break
  }
  return dates
}

export function weeklyTotals(days: OjtDay[]) {
  return days.reduce((total, day) => ({
    requiredDays: total.requiredDays + Number((day.requiredSeconds ?? 0) > 0),
    absences: total.absences + Number(day.remarks === 'Absent'),
    requiredSeconds: total.requiredSeconds + (day.requiredSeconds ?? 0),
    workedSeconds: total.workedSeconds + (day.renderedSeconds ?? 0),
    excusedSeconds: total.excusedSeconds + (day.excuse?.excusedSeconds ?? 0),
  }), { requiredDays: 0, absences: 0, requiredSeconds: 0, workedSeconds: 0, excusedSeconds: 0 })
}

export function reportDayLabel(date: string) {
  return dayLabel(weekdays[calendarDate(date).getUTCDay()])
}

const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

export function reportDateLabel(date: string) {
  return dateFormat.format(calendarDate(date))
}

export function generationLabel(timestamp: string) {
  const { date, time } = attendanceClock(new Date(timestamp))
  return `${reportDateLabel(date)}, ${formatAttendanceTime(time, { seconds: true })}`
}

export function reportTimes({ timeIn, timeOut, remarks }: Pick<OjtDay, 'timeIn' | 'timeOut' | 'remarks'>) {
  const fallback = timeIn || timeOut || remarks.startsWith('Missing Time') || remarks === 'Awaiting attendance'
    ? 'Pending' : 'N/A'
  return [formatAttendanceTime(timeIn, { fallback }), formatAttendanceTime(timeOut, { fallback })] as const
}

export function weekLabel({ from, to }: Pick<OjtWeek, 'from' | 'to'>) {
  if (from.slice(0, 7) === to.slice(0, 7)) {
    return dateFormat.format(calendarDate(from)).replace(/, /, `–${Number(to.slice(8))}, `)
  }
  return dateFormat.formatRange(calendarDate(from), calendarDate(to))
}

export function renderedHours(seconds: number | null) {
  if (seconds === null) return '—'
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
}
