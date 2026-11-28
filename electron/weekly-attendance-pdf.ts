import { BrowserWindow } from 'electron'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { excuseLabel } from '../shared/calendar-event'
import type { CutoffFilter, CutoffReport } from '../shared/cutoff-report'
import { renderedHours, reportTimes, weekLabel, weeklyTotals, type OjtReportSnapshot, type OjtSheet, type OjtWeek } from '../shared/ojt-weekly'

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escape = (value: string) => value.replace(/[&<>"']/g, character => entities[character])

export async function printWeeklyAttendance(report: OjtReportSnapshot, type: 'OJT' | 'Faculty' | 'Staff', reference?: string) {
  return printAttendance(weeklyAttendanceHtml(report, type, reference))
}

export async function printCutoffAttendance(report: CutoffReport, filter: CutoffFilter) {
  return printAttendance(cutoffAttendanceHtml(report, filter))
}

async function printAttendance(html: string) {
  const directory = await mkdtemp(join(tmpdir(), 'ncis-attendance-report-'))
  let window: BrowserWindow | undefined
  try {
    const file = join(directory, 'report.html')
    await writeFile(file, html, 'utf8')
    window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } })
    await window.loadFile(file)
    return await window.webContents.printToPDF({ pageSize: 'A4', landscape: true, printBackground: true })
  } finally {
    window?.destroy()
    await rm(directory, { recursive: true, force: true }).catch(error => {
      console.error('Could not remove temporary attendance report files', error)
    })
  }
}

export function weeklyAttendanceHtml(report: OjtReportSnapshot, type: 'OJT' | 'Faculty' | 'Staff', reference?: string) {
  return attendanceHtml(report.week, report.sheets, `${type} Weekly Attendance Report`, 'week',
    reference ? { headingDetail: 'Hours and Excused Periods', periodDetail: `Reference code ${reference}` } : {})
}

export function cutoffAttendanceHtml(report: CutoffReport, filter: CutoffFilter) {
  const sheets = report.sheets.map(sheet => ({
    ...sheet, attendeeTypes: [...new Set(sheet.days.map(day => day.attendeeType))].join(' / '),
  }))
  return attendanceHtml(report.period, sheets, 'Faculty & Staff Cutoff Attendance Report', 'cutoff',
    { periodDetail: filter === 'All' ? 'All faculty and staff' : filter })
}

function attendanceHtml(period: OjtWeek, attendance: (OjtSheet & { attendeeTypes?: string })[], title: string,
  periodName: 'week' | 'cutoff', { headingDetail, periodDetail }: { headingDetail?: string; periodDetail?: string }) {
  const headings = ['Date', 'Time In', 'Time Out', 'Required', 'Excused', 'Worked', 'Remarks', 'Events and excused periods']
  const sheets = attendance.map(sheet => {
    const totals = weeklyTotals(sheet.days)
    const rows = sheet.days.map(day => '<tr>' + [
      day.date, ...reportTimes(day), renderedHours(day.requiredSeconds ?? null),
      renderedHours(day.excuse?.excusedSeconds ?? null), renderedHours(day.renderedSeconds),
      day.remarks, day.excuse ? excuseLabel(day.excuse) : '—',
    ].map(field => `<td>${escape(field)}</td>`).join('') + '</tr>').join('')
    return `<section><h2>${escape(sheet.name)} · ${escape(sheet.number)}${sheet.attendeeTypes ? ` · ${escape(sheet.attendeeTypes)}` : ''}</h2>
      <p>${totals.requiredDays} required days · ${totals.absences} absences · ${renderedHours(totals.requiredSeconds)} required ·
        ${renderedHours(totals.excusedSeconds)} excused · ${renderedHours(totals.workedSeconds)} worked</p>
      <table><thead><tr>${headings.map(heading => `<th scope="col">${heading}</th>`).join('')}</tr></thead>
      <tbody>${rows}</tbody></table></section>`
  }).join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <title>${escape(title)}</title><style>
      body { font: 12px "Segoe UI", sans-serif; color: #182131; }
      h1 { font-size: 22px; margin: 0 0 8px; } h2 { font-size: 15px; margin-bottom: 4px; break-after: avoid; }
      p { margin: 0 0 10px; } section { margin: 18px 0; }
      table { width: 100%; border-collapse: collapse; } tr { break-inside: avoid; }
      td, th { border: 1px solid #9caac1; padding: 5px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
      th { background: #eaf0f8; } td:nth-child(-n+6) { white-space: nowrap; }
      ${periodName === 'cutoff' ? 'section { break-inside: avoid; }' : ''}
    </style></head><body><h1>${escape(title)}${headingDetail ? ` — ${escape(headingDetail)}` : ''}</h1>
    <p>${escape(weekLabel(period))} · ${period.status}${periodDetail ? ` · ${escape(periodDetail)}` : ''}</p>
    ${sheets || `<p>No attendance entries for this ${periodName}.</p>`}</body></html>`
}
