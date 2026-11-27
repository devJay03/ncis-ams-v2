import type { DailyAttendance } from './attendance'

export type AttendanceSort = { field: 'name' | 'timeIn' | 'timeOut'; direction: 'ascending' | 'descending' }

const names = new Intl.Collator('en-PH', { sensitivity: 'base', numeric: true })

export function filterAndSortAttendance(rows: readonly DailyAttendance[], search: string, sort: AttendanceSort) {
  const query = search.trim().toLocaleLowerCase('en-PH')
  const { field, direction } = sort
  return rows.filter(row => row.name.toLocaleLowerCase('en-PH').includes(query) ||
    row.number.toLocaleLowerCase('en-PH').includes(query)).sort((left, right) => {
    const a = left[field]
    const b = right[field]
    if (a === null || b === null) return Number(a === null) - Number(b === null) || left.id - right.id
    const comparison = field === 'name' ? names.compare(a, b) : a.localeCompare(b)
    return (direction === 'ascending' ? comparison : -comparison) || left.id - right.id
  })
}

export function attendancePageSize(availableHeight: number, rowHeight: number) {
  if (availableHeight >= 20 * rowHeight) return 20
  if (availableHeight >= 15 * rowHeight) return 15
  return 10
}

export function attendancePage<T>(rows: readonly T[], requestedPage: number, size: number) {
  const pageCount = Math.max(1, Math.ceil(rows.length / size))
  const page = Math.min(requestedPage, pageCount - 1)
  const start = page * size
  return { page, pageCount, start, rows: rows.slice(start, start + size) }
}
