import { mondayOf, shiftDate, weekDates, type OjtDay, type OjtSheet, type OjtWeek } from '../shared/ojt-weekly'
import type { DailyAttendance } from '../shared/attendance'
import type { ScheduleTimes } from '../shared/schedule'
import { expectedTimes, millisecondsOfDay, timeInRemark, timeOutRemark } from './schedule'

export type OjtRosterEntry = Pick<OjtSheet, 'attendeeId' | 'name' | 'number'> & {
  startDate: string
  endDate: string | null
  schedule: ScheduleTimes | undefined
}
export type OjtScan = Pick<DailyAttendance, 'name' | 'number' | 'timeIn' | 'timeOut' | 'scheduledIn' | 'scheduledOut' |
  'timeInRemark' | 'timeOutRemark'> & { attendeeId: number; date: string }
type Holiday = { from: string; to: string }

export function ojtWeek(from: string, today: string): OjtWeek {
  const to = shiftDate(from, 4)
  return { from, to, status: today > to ? 'Completed' : 'Ongoing' }
}

export function ojtWeeks(firstDate: string | null, today: string) {
  const current = mondayOf(today)
  const first = firstDate && firstDate < current ? mondayOf(firstDate) : current
  const weeks: OjtWeek[] = []
  for (let from = current; from >= first; from = shiftDate(from, -7)) weeks.push(ojtWeek(from, today))
  return weeks
}

const compare = (left: string, right: string) => left.localeCompare(right, 'en-PH')

export function buildOjtReport(week: OjtWeek, roster: OjtRosterEntry[], scans: OjtScan[], holidays: Holiday[],
  clock: { date: string; time: string }, actualOnly = false) {
  const rosterById = new Map(roster.map(entry => [entry.attendeeId, entry]))
  const attendees = new Map<number, Pick<OjtSheet, 'attendeeId' | 'name' | 'number'>>(
    roster.map(({ attendeeId, name, number }) => [attendeeId, { attendeeId, name, number }]))
  const scansByDay = new Map<string, OjtScan>()
  for (const scan of scans) {
    scansByDay.set(`${scan.attendeeId}/${scan.date}`, scan)
    attendees.set(scan.attendeeId, { attendeeId: scan.attendeeId, name: scan.name, number: scan.number })
  }
  const dates = weekDates(week.from)
  const sheets = [...attendees.values()].sort((left, right) =>
    compare(left.name, right.name) || compare(left.number, right.number) || left.attendeeId - right.attendeeId
  ).map(attendee => {
    const entry = rosterById.get(attendee.attendeeId)
    const days = dates.flatMap(date => {
      const scan = scansByDay.get(`${attendee.attendeeId}/${date}`)
      return actualOnly && !scan ? [] : [reportDay(date, entry, scan, holidays, clock)]
    })
    return { ...attendee, days }
  })
  const rows = sheets.flatMap(({ days, ...attendee }) => days.map(day => ({
    ...attendee, ...day,
  }))).sort((left, right) => compare(left.date, right.date) ||
    compare(left.timeIn ?? '99', right.timeIn ?? '99') || compare(left.name, right.name) ||
    compare(left.number, right.number) || left.attendeeId - right.attendeeId)
  return { week, sheets, rows }
}

function reportDay(date: string, entry: OjtRosterEntry | undefined, scan: OjtScan | undefined, holidays: Holiday[],
  clock: { date: string; time: string }): OjtDay {
  const blank = { date, timeIn: null, timeOut: null, renderedSeconds: null }
  if (date > clock.date) return { ...blank, remarks: 'Future date' }
  const expected = expectedTimes(entry?.schedule, date)
  if (!scan) {
    if (!entry || date < entry.startDate || (entry.endDate && date > entry.endDate)) return { ...blank, remarks: 'Outside OJT roster' }
    if (holidays.some(holiday => holiday.from <= date && date <= holiday.to)) return { ...blank, remarks: 'Holiday' }
    if (!expected.scheduled) return { ...blank, remarks: 'Not scheduled' }
    const elapsed = date < clock.date || clock.time >= expected.timeOut
    return { ...blank, remarks: elapsed ? 'Absent' : 'Awaiting attendance' }
  }
  const { timeIn, timeOut } = scan
  const scheduledIn = scan.scheduledIn ?? (expected.scheduled ? expected.timeIn : null)
  const scheduledOut = scan.scheduledOut ?? (expected.scheduled ? expected.timeOut : null)
  const inRemark = timeIn && ((scan.scheduledIn ? scan.timeInRemark : null) ??
    (scheduledIn ? timeInRemark(timeIn, scheduledIn) : scan.timeInRemark))
  const outRemark = timeOut && ((scan.scheduledOut ? scan.timeOutRemark : null) ??
    (scheduledOut ? timeOutRemark(timeOut, scheduledOut) : scan.timeOutRemark))
  const remarks: string[] = []
  let renderedSeconds: number | null = null
  if (!timeIn || !timeOut) {
    remarks.push(timeIn ? 'Missing Time Out' : timeOut ? 'Missing Time In' : 'Missing Time In and Time Out')
  } else if (timeOut < timeIn) {
    remarks.push('Time Out precedes Time In')
  } else {
    renderedSeconds = (millisecondsOfDay(timeOut) - millisecondsOfDay(timeIn)) / 1000
  }
  if (inRemark === 'Late') remarks.push(inRemark)
  if (outRemark === 'Undertime' || outRemark === 'Overtime') remarks.push(outRemark)
  return { date, timeIn, timeOut, renderedSeconds, remarks: remarks.join(' · ') || (inRemark || outRemark ? 'On Time' : 'Present') }
}
