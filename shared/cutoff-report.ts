import { shiftDate } from './attendance-time'
import type { OjtDay, OjtIssuance, OjtSheet, OjtVerification, OjtWeek } from './ojt-weekly'

export const cutoffReportType = 'Faculty & Staff Cutoff Attendance Report'
export const cutoffAttendeeTypes = ['Faculty', 'Staff'] as const
export const cutoffFilters = ['All', ...cutoffAttendeeTypes] as const
export type CutoffAttendeeType = typeof cutoffAttendeeTypes[number]
export type CutoffFilter = typeof cutoffFilters[number]
export type CutoffPeriod = OjtWeek
export { reportDates as cutoffDates } from './ojt-weekly'
export type CutoffDay = OjtDay & { attendeeType: CutoffAttendeeType }
export type CutoffReport = {
  period: CutoffPeriod
  sheets: (Omit<OjtSheet, 'days'> & { days: CutoffDay[] })[]
  rows: (Omit<OjtSheet, 'days'> & CutoffDay)[]
}
export type CutoffSnapshot = {
  period: CutoffPeriod
  filter: CutoffFilter
  sheets: (CutoffReport['sheets'][number] & {
    lateMilliseconds: number
    undertimeMilliseconds: number
    absences: number
  })[]
}
export type CutoffIssuance = Omit<OjtIssuance, 'ojtCount'> & {
  filter: CutoffFilter
  attendeeCount: number
}
export type ReportVerification = OjtVerification | (CutoffIssuance & Pick<OjtVerification, 'pdfStatus'>)

export function cutoffPdfFilename({ from, to, filter }: Pick<CutoffIssuance, 'from' | 'to' | 'filter'>) {
  return `${filter === 'All' ? 'Faculty_Staff' : filter}_Cutoff_${from}_to_${to}.pdf`
}

function cutoffContaining(date: string, today: string): CutoffPeriod {
  const month = date.slice(0, -3)
  const day = Number(date.slice(-2))
  if (day >= 11 && day <= 25) {
    const to = `${month}-25`
    return { from: `${month}-11`, to, status: today > to ? 'Completed' : 'Ongoing' }
  }
  const fromMonth = day <= 10 ? shiftDate(`${month}-01`, -1).slice(0, -3) : month
  const toMonth = day <= 10 ? month : shiftDate(`${month}-01`, 31).slice(0, -3)
  const to = `${toMonth}-10`
  return { from: `${fromMonth}-26`, to, status: today > to ? 'Completed' : 'Ongoing' }
}

export function isCutoffRange(from: string, to: string) {
  const period = cutoffContaining(from, to)
  return from === period.from && to === period.to
}

export function cutoffPeriods(firstAttendance: string | null, today: string): CutoffPeriod[] {
  const current = cutoffContaining(today, today)
  const first = firstAttendance && firstAttendance <= today ? cutoffContaining(firstAttendance, today).from : current.from
  const periods: CutoffPeriod[] = []
  for (let period = current; period.from >= first; period = cutoffContaining(shiftDate(period.from, -1), today)) {
    periods.push(period)
    if (period.from === first) break
  }
  return periods
}
