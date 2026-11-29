import type { AttendeeAttendanceRecord, DailyAttendance } from './attendance'
import { timeSortKey } from './table-sort'

export function filterAttendance(rows: readonly DailyAttendance[], search: string) {
  const query = search.trim().toLocaleLowerCase('en-PH')
  return rows.filter(row => row.name.toLocaleLowerCase('en-PH').includes(query) ||
    row.number.toLocaleLowerCase('en-PH').includes(query))
}

export function attendanceRemark(row: Omit<AttendeeAttendanceRecord, 'id' | 'dateLogged'>, unavailable = 'Unavailable') {
  return row.remark ?? [
    row.timeInRemark ?? (row.timeIn ? unavailable : 'Pending time in'),
    row.timeOut ? row.timeOutRemark ?? unavailable : 'Pending time out',
  ].join(' / ')
}

export const attendanceSortKeys = {
  timeIn: (row: Pick<DailyAttendance, 'timeIn'>) => timeSortKey(row.timeIn),
  timeOut: (row: Pick<DailyAttendance, 'timeOut'>) => timeSortKey(row.timeOut),
  remarks: attendanceRemark,
}

export const liveAttendanceSortKeys = {
  ...attendanceSortKeys,
  number: (row: DailyAttendance) => row.number,
  name: (row: DailyAttendance) => row.name,
  type: (row: DailyAttendance) => row.attendeeType,
}

export const compareAttendanceIds = (left: DailyAttendance, right: DailyAttendance) => left.id - right.id
