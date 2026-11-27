import type { RecordRow } from '../shared/attendance'

function textCell(value: string) {
  const safe = /^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value) ? `'${value}` : value
  return `"${safe.replaceAll('"', '""')}"`
}

export function dateForFilename(date: Date) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function attendanceCsv(rows: RecordRow[]) {
  const lines = ['Session ID,Subject,Section,Student Number,Student Name,Date (local),Time (local),Timestamp (UTC)']
  for (const row of rows) {
    const date = new Date(row.tappedAt)
    const time = date.toLocaleTimeString('en-GB', { hour12: false })
    const cells = [row.subject, row.section, row.number, row.name, dateForFilename(date), time, row.tappedAt]
    lines.push([row.sessionId, ...cells.map(textCell)].join(','))
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}
