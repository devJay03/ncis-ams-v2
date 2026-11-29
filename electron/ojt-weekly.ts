import { reportDates, type OjtDay, type OjtSheet, type OjtWeek } from '../shared/ojt-weekly'
import { mondayOf, shiftDate } from '../shared/attendance-time'
import { cutoffDates, type CutoffAttendeeType, type CutoffDay, type CutoffFilter, type CutoffPeriod, type CutoffReport, type CutoffSnapshot } from '../shared/cutoff-report'
import type { DailyAttendance } from '../shared/attendance'
import type { ScheduleTimes } from '../shared/schedule'
import type { CalendarEvent } from '../shared/calendar-event'
import { expectedTimes, millisecondsOfDay, timeInRemark, timeOutRemark } from './schedule'
import { adjustedRemarks, attendanceExcuse, excusedRemark, missingAttendance, requiredAfter, requiredBefore, scanMilliseconds } from './attendance-excuse'

type ScanDeductions = { lateMilliseconds: number; undertimeMilliseconds: number }
type ReportDay = OjtDay & Partial<ScanDeductions>

export type OjtRosterEntry = Pick<OjtSheet, 'attendeeId' | 'name' | 'number'> & {
  startDate: string
  endDate: string | null
  schedule: ScheduleTimes | undefined
}
export type OjtScan = Pick<DailyAttendance, 'name' | 'number' | 'timeIn' | 'timeOut' | 'scheduledIn' | 'scheduledOut' |
  'timeInRemark' | 'timeOutRemark'> & { attendeeId: number; date: string; tappedAt: string | null; lastScanAt: string | null }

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

function buildAttendanceSheets(dates: string[], roster: OjtRosterEntry[], scans: OjtScan[], events: CalendarEvent[],
  clock: { date: string; time: string }, type: string, issue = false, measureDeductions = false) {
  const rosterById = new Map(roster.map(entry => [entry.attendeeId, entry]))
  const attendees = new Map<number, Pick<OjtSheet, 'attendeeId' | 'name' | 'number'>>(
    roster.map(({ attendeeId, name, number }) => [attendeeId, { attendeeId, name, number }]))
  const scansByDay = new Map<string, OjtScan>()
  for (const scan of scans) {
    scansByDay.set(`${scan.attendeeId}/${scan.date}`, scan)
    attendees.set(scan.attendeeId, { attendeeId: scan.attendeeId, name: scan.name, number: scan.number })
  }
  return [...attendees.values()].sort((left, right) =>
    compare(left.name, right.name) || compare(left.number, right.number) || left.attendeeId - right.attendeeId
  ).map(attendee => {
    const entry = rosterById.get(attendee.attendeeId)
    const days = dates.flatMap(date => {
      const scan = scansByDay.get(`${attendee.attendeeId}/${date}`)
      const day = reportDay(date, entry, scan, events, clock, type, measureDeductions)
      return issue && !scan && day.requiredSeconds === undefined ? [] : [day]
    })
    return { ...attendee, days }
  })
}

function reportRows<Day extends OjtDay>(sheets: (Omit<OjtSheet, 'days'> & { days: Day[] })[]) {
  return sheets.flatMap(({ days, ...attendee }) => days.map(day => ({
    ...attendee, ...day,
  }))).sort((left, right) => compare(left.date, right.date) ||
    compare(left.timeIn ?? '99', right.timeIn ?? '99') || compare(left.name, right.name) ||
    compare(left.number, right.number) || left.attendeeId - right.attendeeId)
}

export function buildOjtReport(week: OjtWeek, roster: OjtRosterEntry[], scans: OjtScan[], events: CalendarEvent[],
  clock: { date: string; time: string }, issue = false) {
  const sheets = buildAttendanceSheets(reportDates(week), roster, scans, events, clock, 'OJT', issue)
  return { week, sheets, rows: reportRows(sheets) }
}

export function buildCutoffReport(period: CutoffPeriod, roster: (OjtRosterEntry & { attendeeType: CutoffAttendeeType })[],
  scans: (OjtScan & { attendeeType: CutoffAttendeeType })[], events: CalendarEvent[],
  clock: { date: string; time: string }, filter: CutoffFilter): CutoffReport {
  const sheets = buildCutoffSheets(period, roster, scans, events, clock, filter, false)
  return { period, sheets, rows: reportRows(sheets) }
}

export function buildCutoffSnapshot(period: CutoffPeriod, roster: (OjtRosterEntry & { attendeeType: CutoffAttendeeType })[],
  scans: (OjtScan & { attendeeType: CutoffAttendeeType })[], events: CalendarEvent[],
  clock: { date: string; time: string }, filter: CutoffFilter): CutoffSnapshot {
  const sheets = buildCutoffSheets(period, roster, scans, events, clock, filter, true).map(({ days, ...attendee }) => {
    let lateMilliseconds = 0
    let undertimeMilliseconds = 0
    let absences = 0
    const reportDays = days.map(({ lateMilliseconds: late = 0, undertimeMilliseconds: undertime = 0, ...day }) => {
      lateMilliseconds += late
      undertimeMilliseconds += undertime
      absences += Number(day.remarks === 'Absent')
      return day
    })
    return { ...attendee, days: reportDays, lateMilliseconds, undertimeMilliseconds, absences }
  })
  return { period, filter, sheets }
}

function buildCutoffSheets(period: CutoffPeriod, roster: (OjtRosterEntry & { attendeeType: CutoffAttendeeType })[],
  scans: (OjtScan & { attendeeType: CutoffAttendeeType })[], events: CalendarEvent[],
  clock: { date: string; time: string }, filter: CutoffFilter, measureDeductions: boolean) {
  const scanTypes = new Map(scans.map(scan => [`${scan.attendeeId}/${scan.date}`, scan.attendeeType]))
  const attendeeTypes = new Map([...scans, ...roster].map(attendee => [attendee.attendeeId, attendee.attendeeType]))
  return buildAttendanceSheets(cutoffDates(period), roster, scans, events, clock, 'Faculty & Staff', false, measureDeductions)
    .flatMap(({ days, ...attendee }) => {
      const selectedDays = days.flatMap((day): (CutoffDay & Partial<ScanDeductions>)[] => {
        // A saved scan belongs to the type recorded that day, even if the attendee's type has since changed.
        const attendeeType = scanTypes.get(`${attendee.attendeeId}/${day.date}`) ?? attendeeTypes.get(attendee.attendeeId)
        return attendeeType && (filter === 'All' || filter === attendeeType) ? [{ ...day, attendeeType }] : []
      })
      return selectedDays.length ? [{ ...attendee, days: selectedDays }] : []
    })
}

function reportDay(date: string, entry: OjtRosterEntry | undefined, scan: OjtScan | undefined, events: CalendarEvent[],
  clock: { date: string; time: string }, type: string, measureDeductions: boolean): ReportDay {
  const blank = { date, timeIn: null, timeOut: null, renderedSeconds: null }
  if (date > clock.date) return { ...blank, remarks: 'Future date' }
  const expected = expectedTimes(entry?.schedule, date)
  const scheduledIn = scan?.scheduledIn ?? (expected.scheduled ? expected.timeIn : null)
  const scheduledOut = scan?.scheduledOut ?? (expected.scheduled ? expected.timeOut : null)
  const adjustment = attendanceExcuse(events, date, scheduledIn, scheduledOut)
  const requirement = adjustment ? { requiredSeconds: adjustment.excuse.requiredSeconds, excuse: adjustment.excuse } :
    scheduledIn && scheduledOut ? { requiredSeconds: (millisecondsOfDay(scheduledOut) - millisecondsOfDay(scheduledIn)) / 1000 } : {}
  if (!scan) {
    if (!entry || date < entry.startDate || (entry.endDate && date > entry.endDate)) {
      return { ...blank, remarks: `Outside ${type} roster` }
    }
    if (adjustment) return { ...blank, ...requirement, remarks: missingAttendance(adjustment, date, clock) }
    if (!expected.scheduled) return { ...blank, remarks: 'Not scheduled' }
    const elapsed = date < clock.date || clock.time >= expected.timeOut
    return { ...blank, ...requirement, remarks: elapsed ? 'Absent' : 'Awaiting attendance' }
  }
  const { timeIn, timeOut } = scan
  const inMilliseconds = scanMilliseconds(timeIn, scan.tappedAt)
  const outMilliseconds = scanMilliseconds(timeOut, scan.lastScanAt)
  const adjusted = adjustment && adjustedRemarks(adjustment, timeIn, timeOut, inMilliseconds, outMilliseconds)
  const inRemark = adjusted ? adjusted.timeInRemark : timeIn && ((scan.scheduledIn ? scan.timeInRemark : null) ??
    (scheduledIn ? timeInRemark(timeIn, scheduledIn) : scan.timeInRemark))
  const outRemark = adjusted ? adjusted.timeOutRemark : timeOut && ((scan.scheduledOut ? scan.timeOutRemark : null) ??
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
  const remark = adjustment && !timeIn && !timeOut ? missingAttendance(adjustment, date, clock) :
    adjustment?.excuse.requiredSeconds === 0 ? excusedRemark(adjustment) :
      remarks.join(' · ') || (inRemark || outRemark ? 'On Time' : 'Present')
  const day = { date, timeIn, timeOut, renderedSeconds, ...requirement, remarks: remark }
  if (!measureDeductions || !scheduledIn || !scheduledOut) return day

  const required = adjustment?.required ?? [{ from: millisecondsOfDay(scheduledIn), to: millisecondsOfDay(scheduledOut) }]
  return {
    ...day,
    lateMilliseconds: timeIn && inRemark === 'Late' ? requiredBefore(required, millisecondsOfDay(timeIn) + inMilliseconds) : 0,
    undertimeMilliseconds: timeOut && outRemark === 'Undertime' ? requiredAfter(required, millisecondsOfDay(timeOut) + outMilliseconds) : 0,
  }
}
