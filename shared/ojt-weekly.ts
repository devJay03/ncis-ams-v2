import { dayLabel, weekdays } from './schedule'
import { attendanceClock, attendanceTimeZone } from './attendance-time'

export type OjtWeek = { from: string; to: string; status: 'Ongoing' | 'Completed' }
export type OjtDay = {
  date: string
  timeIn: string | null
  timeOut: string | null
  renderedSeconds: number | null
  remarks: string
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

const calendarDate = (date: string) => new Date(`${date}T00:00:00Z`)

export function shiftDate(date: string, days: number) {
  const calendar = calendarDate(date)
  calendar.setUTCDate(calendar.getUTCDate() + days)
  return calendar.toISOString().slice(0, 10)
}

export function mondayOf(date: string) {
  return shiftDate(date, -((calendarDate(date).getUTCDay() + 6) % 7))
}

export function weekDates(from: string) {
  return Array.from({ length: 5 }, (_, index) => shiftDate(from, index))
}

export function reportDayLabel(date: string) {
  return dayLabel(weekdays[calendarDate(date).getUTCDay()])
}

const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

export function reportDateLabel(date: string) {
  return dateFormat.format(calendarDate(date))
}

const generationFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: attendanceTimeZone, hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true,
})

export function generationLabel(timestamp: string) {
  const instant = new Date(timestamp)
  return `${reportDateLabel(attendanceClock(instant).date)}, ${generationFormat.format(instant)}`
}

export function weekLabel({ from, to }: OjtWeek) {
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
