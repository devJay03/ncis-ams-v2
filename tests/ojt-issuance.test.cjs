const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const Database = require('better-sqlite3')
const { PDFDocument } = require('pdf-lib')
const { AttendanceDatabase } = require('../dist-electron/electron/database')
const { newOjtReference, sha256 } = require('../dist-electron/electron/issued-ojt-reports')
const { schema, schemaVersion, schemaV4, schemaV5, schemaV7, issuedReportTriggers } = require('../dist-electron/electron/schema')
const { stageSqlBackup } = require('../dist-electron/electron/sql-backup')
const { referencePattern } = require('../dist-electron/shared/ojt-weekly')

const from = '2026-11-23'
const to = '2026-11-27'
const generatedAt = '2026-11-28T03:04:05.123Z'
const now = new Date(generatedAt)
const oldTemplate = sha256(Buffer.from('original template'))
const newTemplate = sha256(Buffer.from('updated template'))

async function createPdf(title) {
  const doc = await PDFDocument.create()
  doc.addPage()
  doc.setTitle(title)
  return Buffer.from(await doc.save())
}

test('issued OJT PDFs are immutable and survive corrections, reopening and SQL backup restore', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'ncis-issuance-'))
  const filename = join(folder, 'attendance.sqlite3')
  const destination = new AttendanceDatabase(join(folder, 'restored.sqlite3'))
  let source = new AttendanceDatabase(filename)
  const raw = new Database(filename)
  t.after(() => {
    destination.close()
    raw.close()
    source.close()
    rmSync(folder, { recursive: true, force: true })
  })
  raw.exec(`
    INSERT INTO schedules (id, title, monday_in, monday_out, tuesday_in, tuesday_out)
      VALUES (1, 'OJT Shift', '08:00:00', '17:00:00', '08:00:00', '17:00:00');
    INSERT INTO attendees (id, school_id, fname, lname, schedule_id, attendee_type, created_at)
      VALUES (1, '001', 'Ana', 'Reyes', 1, 'OJT', '2026-11-16T00:00:00.000Z'),
        (2, '002', 'Ben', 'Santos', 1, 'OJT', '2026-11-16T00:00:00.000Z');
  `)
  source.saveDailyAttendance(1, from, '08:00:00', null)
  source.assignCard(2, 'AA02')
  source.recordDailyTap('AA02', '2026-11-24T00:00:00.000Z', true)
  const first = source.ojtReportSnapshot(from, now)
  assert.deepEqual(first.sheets.map(sheet => sheet.days.map(day => [day.date, day.timeOut])),
    [[[from, null], ['2026-11-24', null]], [[from, null], ['2026-11-24', null]]])
  assert.equal(first.sheets[0].days[0].remarks, 'Missing Time Out')
  assert.equal(first.sheets[1].days[1].remarks, 'Absent')
  assert(source.ojtWeeklyReport(from, now).sheets[0].days.some(day => day.remarks === 'Absent'))

  const codes = Array.from({ length: 128 }, newOjtReference)
  assert(codes.every(code => referencePattern.test(code)))
  assert.equal(new Set(codes).size, codes.length)
  const [firstCode, secondCode, missingCode] = codes
  const original = await createPdf(firstCode)
  assert.deepEqual(source.issuedOjtReports.save(firstCode, generatedAt, first, oldTemplate, original),
    { referenceCode: firstCode, generatedAt, from, to, ojtCount: 2 })
  assert.equal(source.issuedOjtReports.save(firstCode, generatedAt, first, newTemplate, original), undefined)
  assert.throws(() => raw.exec('UPDATE issued_reports SET ojt_count = 3'), /immutable/)
  assert.throws(() => raw.exec('DELETE FROM issued_reports'), /immutable/)
  assert.equal(raw.prepare(`
    INSERT OR REPLACE INTO issued_reports
    SELECT id, reference_code, period_from, period_to, generated_at, 99, snapshot, template_version, pdf_sha256, pdf
    FROM issued_reports WHERE reference_code = ?
  `).run(firstCode).changes, 0)
  assert.equal(source.issuedOjtReports.verify(missingCode), null)
  assert.equal(source.issuedOjtReports.verify('invalid'), null)
  assert.throws(() => source.issuedOjtReports.original(missingCode), /No issued report/)
  const oldBackup = stageSqlBackup(source.exportSqlBackup())
  t.after(() => oldBackup.close())

  source.saveDailyAttendance(1, from, '08:00:00', '17:00:00')
  source.saveCalendarEvent({ name: 'Test ceremony', type: 'Special Event', startDate: from, endDate: from,
    startTime: '08:00:00', endTime: '09:00:00' })
  const corrected = source.ojtReportSnapshot(from, now)
  assert.equal(corrected.sheets[0].days[0].excuse.events[0].name, 'Test ceremony')
  assert.equal(corrected.sheets[0].days[0].requiredSeconds, 8 * 3600)
  const revised = await createPdf(secondCode)
  source.issuedOjtReports.save(secondCode, generatedAt, corrected, newTemplate, revised)
  assert.equal(source.setAttendeeStatus([1], 'Archived'), 1)
  const afterArchive = source.ojtReportSnapshot(from, now)
  assert.deepEqual(afterArchive.sheets.map(sheet => sheet.attendeeId), [2])
  assert.equal(source.issuedOjtReports.save(secondCode, generatedAt, afterArchive, newTemplate, original), undefined)
  assert.deepEqual(source.issuedOjtReports.original(secondCode).pdf, revised)
  source.close()
  source = new AttendanceDatabase(filename)
  assert.deepEqual(source.issuedOjtReports.original(firstCode.toLowerCase()).pdf, original)
  assert.deepEqual(source.issuedOjtReports.original(secondCode).pdf, revised)
  assert.deepEqual(raw.prepare('SELECT template_version FROM issued_reports ORDER BY id').pluck().all(), [oldTemplate, newTemplate])
  assert.deepEqual(JSON.parse(raw.prepare('SELECT snapshot FROM issued_reports WHERE reference_code = ?').pluck().get(firstCode)), first)

  const combined = source.exportSqlBackup()
  const stage = stageSqlBackup(combined)
  t.after(() => stage.close())
  destination.restoreSqlBackup(stage, join(folder, 'restore-recovery.sql'))
  assert.equal(destination.snapshot().attendees.find(row => row.id === 1).status, 'Archived')
  assert.deepEqual(destination.issuedOjtReports.original(firstCode).pdf, original)
  assert.deepEqual(destination.issuedOjtReports.original(secondCode).pdf, revised)
  assert.equal(destination.calendarEvents()[0].name, 'Test ceremony')
  destination.deleteAttendees([1])
  assert.equal(destination.issuedOjtReports.verify(secondCode).pdfStatus, 'ready')
  assert.deepEqual(destination.issuedOjtReports.original(secondCode).pdf, revised)
  destination.restoreSqlBackup(oldBackup, join(folder, 'old-recovery.sql'))
  assert.deepEqual(destination.issuedOjtReports.original(secondCode).pdf, revised)
  assert.deepEqual(destination.calendarEvents(), [])
  assert.equal(destination.ojtReportSnapshot(from, now).sheets[0].days[0].timeOut, null)

  // Simulate storage damage separately from supported mutations.
  raw.exec('DROP TRIGGER ncis_issued_reports_no_update')
  raw.prepare('UPDATE issued_reports SET pdf = ? WHERE reference_code = ?').run(Buffer.alloc(0), firstCode)
  raw.prepare('UPDATE issued_reports SET pdf = ? WHERE reference_code = ?').run(original, secondCode)
  assert.equal(source.issuedOjtReports.verify(firstCode).pdfStatus, 'missing')
  assert.equal(source.issuedOjtReports.verify(secondCode).pdfStatus, 'corrupt')
  assert.throws(() => source.issuedOjtReports.original(firstCode), /missing/)
  assert.throws(() => source.issuedOjtReports.original(secondCode), /integrity/)
  assert.throws(() => source.restoreSqlBackup(stage, join(folder, 'conflict-recovery.sql')), /conflicting issued report reference/)
  assert.equal(source.issuedOjtReports.verify(firstCode).pdfStatus, 'missing')
})

for (const version of [4, 5]) test(`v${version} databases and SQL backups upgrade without dropping existing data`, t => {
  const folder = mkdtempSync(join(tmpdir(), 'ncis-issuance-upgrade-'))
  const filename = join(folder, 'attendance.sqlite3')
  let app = new AttendanceDatabase(filename)
  t.after(() => { app.close(); rmSync(folder, { recursive: true, force: true }) })
  app.saveStudent({ number: '0001', name: 'Legacy student' })
  const current = app.exportSqlBackup()
  let legacy = current.slice(0, current.lastIndexOf('-- SHA256 '))
    .replace(`schema version ${schemaVersion}`, `schema version ${version}`)
    .replace(schema.trim(), (version === 4 ? schemaV4 : schemaV5).trim())
    .replace(/^INSERT INTO attendees (.+), status(\) VALUES \(.+), CAST\(X'416374697665' AS TEXT\)(\);)$/m, 'INSERT INTO attendees $1$2$3')
    .replace(`PRAGMA user_version = ${schemaVersion};`, `PRAGMA user_version = ${version};`)
  if (version === 4) legacy = legacy.replace(issuedReportTriggers.trim() + '\n', '')
  const stage = stageSqlBackup(legacy + '-- SHA256 ' + sha256(Buffer.from(legacy)) + '\n')
  t.after(() => stage.close())
  assert.equal(stage.prepare('SELECT fname FROM attendees').pluck().get(), 'Legacy student')
  assert.equal(stage.prepare('SELECT status FROM attendees').pluck().get(), 'Active')
  assert.equal(stage.prepare('SELECT count(*) FROM issued_reports').pluck().get(), 0)
  app.close()
  const old = new Database(filename)
  if (version === 4) old.exec('DROP TABLE issued_reports;')
  old.exec(`ALTER TABLE attendees DROP COLUMN status; PRAGMA user_version = ${version};`)
  old.close()
  app = new AttendanceDatabase(filename)
  const upgraded = new Database(filename)
  try {
    assert.equal(upgraded.pragma('user_version', { simple: true }), schemaVersion)
    assert.equal(upgraded.prepare('SELECT count(*) FROM issued_reports').pluck().get(), 0)
  } finally {
    upgraded.close()
  }
  assert.equal(app.snapshot().attendees[0].name, 'Legacy student')
  assert.equal(app.snapshot().attendees[0].status, 'Active')
})

test('v7 databases and SQL backups preserve existing OJT references and original PDFs', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'ncis-issuance-v7-'))
  const filename = join(folder, 'attendance.sqlite3')
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const raw = new Database(filename)
  raw.exec(schemaV7 + issuedReportTriggers + 'PRAGMA user_version = 7;')
  const referenceCode = newOjtReference()
  const original = await createPdf(referenceCode)
  const snapshot = JSON.stringify({
    week: { from, to, status: 'Completed' },
    sheets: [{ attendeeId: 1, name: 'Ana Reyes', number: '001', days: [] }],
  })
  raw.prepare(`
    INSERT INTO issued_reports (reference_code, generated_at, period_from, period_to, ojt_count, snapshot, template_version, pdf_sha256, pdf)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
  `).run(referenceCode, generatedAt, from, to, snapshot, oldTemplate, sha256(original), original)
  raw.close()

  const app = new AttendanceDatabase(filename)
  try {
    assert.deepEqual(app.issuedOjtReports.original(referenceCode).pdf, original)
    const current = app.exportSqlBackup()
    const legacy = current.slice(0, current.lastIndexOf('-- SHA256 '))
      .replace(`schema version ${schemaVersion}`, 'schema version 7')
      .replace(schema.trim(), schemaV7.trim())
      .replace(`PRAGMA user_version = ${schemaVersion};`, 'PRAGMA user_version = 7;')
    const stage = stageSqlBackup(legacy + '-- SHA256 ' + sha256(Buffer.from(legacy)) + '\n')
    try {
      assert.deepEqual(stage.prepare('SELECT pdf FROM issued_reports WHERE reference_code = ?').pluck().get(referenceCode), original)
    } finally {
      stage.close()
    }
  } finally {
    app.close()
  }
})
