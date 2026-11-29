const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const Database = require('better-sqlite3')
const JSZip = require('jszip')
const { PDFDocument } = require('pdf-lib')
const { AttendanceDatabase } = require('../dist-electron/electron/database')
const { DesktopPreferences, reportGenerationSettings } = require('../dist-electron/electron/desktop-preferences')
const { openCutoffTemplate } = require('../dist-electron/electron/cutoff-report-docx')
const { newOjtReference, sha256 } = require('../dist-electron/electron/issued-ojt-reports')
const { stageSqlBackup } = require('../dist-electron/electron/sql-backup')

const template = readFileSync(join(__dirname, '../docs/templates/faculty_staffs_attendance_report.docx'))
const from = '2025-12-26'
const to = '2026-01-10'
const now = new Date('2026-01-11T09:00:00+08:00')

function fixture(t, configureGeneration) {
  const folder = mkdtempSync(join(tmpdir(), 'ncis-cutoff-report-'))
  const path = join(folder, 'attendance.sqlite3')
  const db = new AttendanceDatabase(path, undefined, configureGeneration?.(folder))
  const sql = new Database(path)
  t.after(() => { sql.close(); db.close(); rmSync(folder, { recursive: true, force: true }) })
  sql.exec(`
    INSERT INTO schedules (id, title, monday_in, monday_out, tuesday_in, tuesday_out, friday_in, friday_out)
      VALUES (1, 'Faculty shift', '08:00:00', '17:00:00', '10:00:00', '19:00:00', '08:00:00', '17:00:00');
    INSERT INTO schedules (id, title, saturday_in, saturday_out)
      VALUES (2, 'Staff shift', '12:00:00', '18:00:00');
    INSERT INTO attendees (id, school_id, fname, lname, schedule_id, attendee_type, created_at)
      VALUES (1, 'F001', 'Ana & Mia', 'Reyes', 1, 'Faculty', '2025-11-01T00:00:00.000Z'),
        (2, 'S001', 'Ben', 'Santos', 2, 'Staff', '2025-11-01T00:00:00.000Z'),
        (3, 'O001', 'Chris', 'Lee', 1, 'OJT', '2025-11-01T00:00:00.000Z');
  `)
  db.saveDailyAttendance(1, '2025-12-11', '09:00:00', null) // Unscheduled Thursday
  db.saveDailyAttendance(1, '2025-12-12', '08:15:00', '17:00:00') // Within grace
  db.saveDailyAttendance(1, from, '08:25:00', '16:40:00')
  db.saveDailyAttendance(1, '2025-12-30', '10:50:00', '18:10:00')
  db.saveDailyAttendance(1, '2026-01-02', null, '16:45:00')
  db.saveDailyAttendance(1, '2026-01-06', '10:21:00', null)
  db.saveDailyAttendance(2, to, '12:00:00', '17:30:00')
  db.saveCalendarEvent({ name: 'Holiday', type: 'Holiday', startDate: '2025-12-29', endDate: '2025-12-29',
    startTime: null, endTime: null })
  for (const [name, startTime, endTime] of [
    ['Morning event', '10:10:00', '10:40:00'],
    ['Afternoon event', '18:30:00', '19:00:00'],
  ]) {
    db.saveCalendarEvent({ name, type: 'Special Event', startDate: '2025-12-30', endDate: '2025-12-30', startTime, endTime })
  }
  return db
}

test('cutoff snapshots use scheduled days, grace periods, excuses, and the endpoints of both ranges', t => {
  const db = fixture(t)
  const earlier = db.cutoffReportSnapshot('2025-12-11', 'Faculty', now)
  assert.equal(earlier.period.to, '2025-12-25')
  assert.equal(earlier.sheets[0].days.length, 15)
  assert.equal(earlier.sheets[0].lateMilliseconds, 0)
  assert.equal(earlier.sheets[0].absences, 5)

  const ongoing = db.cutoffReportSnapshot(from, 'All', new Date('2025-12-30T17:00:00+08:00'))
  assert.equal(ongoing.sheets[0].absences, 0)
  assert.equal(ongoing.sheets[0].days.at(-1).remarks, 'Future date')

  const report = db.cutoffReportSnapshot(from, 'All', now)
  assert.deepEqual(report.period, { from, to, status: 'Completed' })
  const [faculty, staff] = report.sheets
  assert.equal(report.sheets.length, 2)
  assert.equal(faculty.days.length, 16)
  assert.equal(staff.days.at(-1).date, to)
  assert.deepEqual([faculty.lateMilliseconds, faculty.undertimeMilliseconds, faculty.absences],
    [66 * 60_000, 55 * 60_000, 2])
  assert.deepEqual([staff.lateMilliseconds, staff.undertimeMilliseconds, staff.absences], [0, 30 * 60_000, 2])
  assert.equal(faculty.days.find(day => day.date === '2026-01-02').timeIn, null)
  assert.match(faculty.days.find(day => day.date === '2026-01-06').remarks, /Missing Time Out/)
})

test('the cutoff Word template fills its original fields and the issued PDF survives backup restore', async t => {
  const db = fixture(t)
  const report = db.cutoffReportSnapshot(from, 'All', now)
  const generatedAt = now.toISOString()
  const referenceCode = newOjtReference()
  const populate = await openCutoffTemplate(template)
  const filled = await JSZip.loadAsync(await populate(report.period, report.sheets[0], { referenceCode, generatedAt }))
  const source = await JSZip.loadAsync(template)
  const header = 'word/header1.xml'
  assert.equal(await filled.file(header).async('string'), await source.file(header).async('string'))
  const content = await filled.file('word/document.xml').async('string')
  for (const value of ['EDP ATTENDANCE', 'Ana &amp; Mia Reyes', 'ID Number: F001', 'Type: Faculty',
    'Period: December 26, 2025 to January 10, 2026', 'Late (in Mins): 66', 'Undertime (in Mins): 55',
    'Absents (days): 2', '8:25 AM', '4:40 PM', 'Pending', 'Holiday']) {
    assert(content.includes(value), value)
  }
  assert.equal([...content.matchAll(/<w:tr(?:\s|>)/g)].length, 17)
  const footer = await filled.file('word/footer1.xml').async('string')
  assert(footer.includes('Generated at January 11, 2026, 9:00:00 AM'))
  assert(footer.includes(`Reference Code: ${referenceCode}`))

  const pdf = await PDFDocument.create()
  for (const sheet of report.sheets) pdf.addPage().drawText(sheet.name)
  const original = Buffer.from(await pdf.save())
  const issue = db.issuedOjtReports.saveCutoff(referenceCode, generatedAt, report, sha256(template), original)
  assert.deepEqual(issue, { referenceCode, generatedAt, from, to, filter: 'All', attendeeCount: 2 })
  assert.deepEqual(db.issuedOjtReports.verify(` ${referenceCode.toLowerCase()} `), { ...issue, pdfStatus: 'ready' })
  db.saveDailyAttendance(1, from, '08:00:00', '17:00:00')
  const stage = stageSqlBackup(db.exportSqlBackup())
  const restored = new AttendanceDatabase(':memory:')
  const folder = mkdtempSync(join(tmpdir(), 'ncis-cutoff-restore-'))
  t.after(() => { restored.close(); stage.close(); rmSync(folder, { recursive: true, force: true }) })
  restored.restoreSqlBackup(stage, join(folder, 'restore.sql'))
  assert.deepEqual(restored.issuedOjtReports.original(referenceCode).pdf, original)
})

test('configured dates persist independently and restrict reports without moving period boundaries', async t => {
  let folder, preferences
  const db = fixture(t, path => {
    folder = path
    preferences = new DesktopPreferences(folder)
    return () => preferences.reportGeneration
  })
  const generatedAt = now.toISOString()
  const originalPdf = await PDFDocument.create()
  originalPdf.addPage()
  const original = Buffer.from(await originalPdf.save())
  const originalCode = newOjtReference()
  const oldCutoff = db.cutoffReportSnapshot(from, 'All', now)
  db.issuedOjtReports.saveCutoff(originalCode, generatedAt, oldCutoff, sha256(template), original)
  const ojtFrom = '2025-12-29'
  db.saveDailyAttendance(3, ojtFrom, '08:00:00', '17:00:00')
  db.saveDailyAttendance(3, '2025-12-31', '09:00:00', '15:00:00')
  const oldOjt = db.ojtReportSnapshot(ojtFrom, now)
  const oldOjtCode = newOjtReference()
  db.issuedOjtReports.save(oldOjtCode, generatedAt, oldOjt, sha256(template), original)
  assert.deepEqual(preferences.reportGeneration, { ojtStartDate: null, cutoffStartDate: null })
  assert.equal(reportGenerationSettings.safeParse({ ojtStartDate: '2025-02-29', cutoffStartDate: null }).success, false)

  preferences.save({ reportGeneration: { ojtStartDate: '2025-12-31', cutoffStartDate: null } })
  preferences = new DesktopPreferences(folder)
  assert.deepEqual(db.cutoffReportSnapshot(from, 'All', now), oldCutoff)
  const week = { from: ojtFrom, to: '2026-01-02', status: 'Completed', coverageFrom: '2025-12-31' }
  assert.deepEqual(db.ojtReportWeeks(now).at(-1), week)
  assert.deepEqual(db.ojtWeeklyReport(ojtFrom, now).rows.map(day => day.date), ['2025-12-31', '2026-01-01', '2026-01-02'])
  const ojt = db.ojtReportSnapshot(ojtFrom, now)
  assert.deepEqual(ojt.sheets[0].days.map(day => day.date), ['2025-12-31', '2026-01-02'])
  assert(db.issuedOjtReports.save(newOjtReference(), generatedAt, ojt, sha256(template), original))
  assert.throws(() => db.ojtWeeklyReport('2025-12-22', now), /unavailable/)
  assert.throws(() => db.ojtReportSnapshot('2025-12-22', now), /unavailable/)
  assert.throws(() => db.issuedOjtReports.save(newOjtReference(), generatedAt, { ...oldOjt, week }, sha256(template), original),
    /snapshot does not match/)

  const cutoffStartDate = '2026-01-03'
  preferences.save({ reportGeneration: { ...preferences.reportGeneration, cutoffStartDate } })
  preferences = new DesktopPreferences(folder)
  assert.deepEqual(preferences.reportGeneration, { ojtStartDate: '2025-12-31', cutoffStartDate })
  const period = { ...oldCutoff.period, coverageFrom: cutoffStartDate }
  assert.deepEqual(db.cutoffReportPeriods(now).at(-1), period)
  assert.deepEqual(db.cutoffAttendanceReport(from, 'All', now).period, period)
  assert.throws(() => db.cutoffAttendanceReport('2025-12-11', 'All', now), /unavailable/)
  assert.throws(() => db.cutoffReportSnapshot('2025-12-11', 'All', now), /unavailable/)
  const cutoff = db.cutoffReportSnapshot(from, 'All', now)
  assert(cutoff.sheets.every(sheet => sheet.days.length === 8 && sheet.days[0].date === cutoffStartDate))
  assert.deepEqual(cutoff.sheets.map(sheet => [sheet.lateMilliseconds, sheet.undertimeMilliseconds, sheet.absences]),
    [[21 * 60_000, 0, 2], [0, 30 * 60_000, 1]])
  const referenceCode = newOjtReference()
  assert(db.issuedOjtReports.saveCutoff(referenceCode, generatedAt, cutoff, sha256(template), original))
  const populate = await openCutoffTemplate(template)
  const [day, ...remainingDays] = cutoff.sheets[0].days
  const filled = await JSZip.loadAsync(await populate(cutoff.period,
    { ...cutoff.sheets[0], days: [{ ...day, remarks: 'Outside Faculty & Staff roster' }, ...remainingDays] },
    { referenceCode, generatedAt }))
  const xml = await filled.file('word/document.xml').async('string')
  assert.match(xml, /Period: December 26, 2025 to January 10, 2026/)
  assert.match(xml, /January 3, 2026/)
  assert.match(xml, /Unregistered/)
  assert.doesNotMatch(xml, /January 2, 2026|Outside Faculty/)
  assert.equal([...xml.matchAll(/<w:tr(?:\s|>)/g)].length, 9)
  assert.deepEqual(db.issuedOjtReports.original(originalCode).pdf, original)
  assert.deepEqual(db.issuedOjtReports.original(oldOjtCode).pdf, original)
  const stage = stageSqlBackup(db.exportSqlBackup())
  stage.close()

  preferences.save({ reportGeneration: { ojtStartDate: '2026-01-10', cutoffStartDate } })
  assert.deepEqual(db.ojtReportWeeks(now), []) // A weekend start falls after the last day of the OJT week.
  assert.deepEqual(db.cutoffReportPeriods(new Date('2026-01-02T12:00:00+08:00')), [])
  preferences.save({ reportGeneration: { ojtStartDate: null, cutoffStartDate: null } })
  assert.deepEqual(db.cutoffReportSnapshot(from, 'All', now), oldCutoff)
  assert.deepEqual(db.ojtReportSnapshot(ojtFrom, now), oldOjt)
})
