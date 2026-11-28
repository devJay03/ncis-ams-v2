import { shiftDate } from './attendance-time'
import type { OjtDay, OjtSheet, OjtWeek } from './ojt-weekly'

export const cutoffAttendeeTypes = ['Faculty', 'Staff'] as const
export const cutoffFilters = ['All', ...cutoffAttendeeTypes] as const
export type CutoffAttendeeType = typeof cutoffAttendeeTypes[number]
export type CutoffFilter = typeof cutoffFilters[number]
export type CutoffPeriod = { from: string; to: string; status: OjtWeek['status'] }
export type CutoffDay = OjtDay & { attendeeType: CutoffAttendeeType }
export type CutoffReport = {
  period: CutoffPeriod
  sheets: (Omit<OjtSheet, 'days'> & { days: CutoffDay[] })[]
  rows: (Omit<OjtSheet, 'days'> & CutoffDay)[]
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

export function cutoffDates({ from, to }: Pick<CutoffPeriod, 'from' | 'to'>) {
  const dates: string[] = []
  for (let date = from; date <= to; date = shiftDate(date, 1)) dates.push(date)
  return dates
}

export function sortCutoffs(periods: readonly CutoffPeriod[], field: 'from' | 'to', direction: 'ascending' | 'descending') {
  return [...periods].sort((a, b) => direction === 'ascending' ? a[field].localeCompare(b[field]) : b[field].localeCompare(a[field]))
}
