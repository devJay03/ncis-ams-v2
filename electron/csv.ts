import type { RecordRow } from '../shared/attendance'
import { attendanceClock, formatAttendanceTime } from '../shared/attendance-time'

function textCell(value: string) {
  const safe = /^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value) ? `'${value}` : value
  return `"${safe.replaceAll('"', '""')}"`
}

export function dateForFilename(date: Date) {
  return attendanceClock(date).date
}

export function attendanceCsv(rows: RecordRow[]) {
  const lines = ['Session ID,Subject,Section,Student Number,Student Name,Date (local),Time (local),Timestamp (UTC),Time Out (local)']
  for (const row of rows) {
    const cells = [row.subject, row.section, row.number, row.name, row.dateLogged,
      formatAttendanceTime(row.timeIn, { fallback: 'Pending' }), row.tappedAt ?? '',
      formatAttendanceTime(row.timeOut, { fallback: 'Pending' })]
    lines.push([row.sessionId ?? '', ...cells.map(textCell)].join(','))
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}
