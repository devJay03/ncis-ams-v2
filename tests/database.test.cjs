const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } = require('node:fs')
const { createHash, randomBytes } = require('node:crypto')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { test } = require('node:test')
const Database = require('better-sqlite3')
const { AttendanceDatabase, hashLocalPassword, rememberedSessionKey } = require('../dist-electron/electron/database')
const { Authentication } = require('../dist-electron/electron/authentication')
const { initializeDatabase } = require('../dist-electron/electron/migration')
const { expectedTimes } = require('../dist-electron/electron/schedule')
const { schema, schemaVersion, schemaV4, schemaV6, attendeeProfileColumns, timestampTriggers,
  issuedReportTriggers } = require('../dist-electron/electron/schema')
const { scheduleTimeFields } = require('../dist-electron/shared/schedule')
const { attendanceCsv } = require('../dist-electron/electron/csv')
const { backupFilename, readSqlBackup, stageSqlBackup, writeSqlBackup } = require('../dist-electron/electron/sql-backup')
const { DatabaseBackups } = require('../dist-electron/electron/database-backups')
const { DesktopPreferences } = require('../dist-electron/electron/desktop-preferences')
const { fittingWindowModes, windowBounds } = require('../dist-electron/electron/display-settings')

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ncis-db-test-'))
  const filename = join(dir, 'attendance.sqlite3')
  const connections = []
  t.after(() => {
    for (const db of connections.reverse()) db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    filename,
    open: (Type = Database, database = filename) => {
      const db = new Type(database)
      connections.push(db)
      return db
    },
    backups: () => readdirSync(dir).filter(file => file.endsWith('.bak')).map(file => join(dir, file)),
  }
}

const tableNames = db => db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name").pluck().all()
const allDates = { from: '', to: '', subject: '', section: '' }

test('display presets account for decorations and stay centered within the monitor work area', () => {
  const frame = { width: 16, height: 39 }
  const primary = { x: 0, y: 0, width: 1920, height: 1040 }
  const secondary = { x: -2560, y: 0, width: 2560, height: 1400 }
  assert.deepEqual(fittingWindowModes(primary, frame), ['1280x720', '1366x768', '1600x900'])
  const largeModes = fittingWindowModes(secondary, frame)
  assert.deepEqual(largeModes, ['1280x720', '1366x768', '1600x900', '1920x1080'])
  for (const mode of largeModes) {
    const [width, height] = mode.split('x').map(Number)
    const outer = windowBounds(mode, secondary, frame)
    assert.equal(outer.width, width + frame.width)
    assert.equal(outer.height, height + frame.height)
    assert.ok(Math.abs(outer.x + outer.width / 2 - secondary.x - secondary.width / 2) <= 1)
    assert.ok(Math.abs(outer.y + outer.height / 2 - secondary.y - secondary.height / 2) <= 1)
  }
  const small = { x: 32, y: 10, width: 1093, height: 575 }
  assert.deepEqual(fittingWindowModes(small, frame), ['fit'])
  assert.deepEqual(windowBounds('fit', small, frame), small)
})

test('SQLite backups capture WAL data and support resets and restore with persistent desktop preferences', t => {
  const { filename, open } = fixture(t)
  const directory = dirname(filename)
  const app = open(AttendanceDatabase)
  const raw = open()
  const preferences = new DesktopPreferences(directory)
  const backups = new DatabaseBackups(app, filename, preferences)
  const custom = join(directory, 'custom backups')
  const moved = join(directory, 'unavailable backups')
  mkdirSync(custom)
  const defaultName = backups.create('manual')
  backups.setFolder(custom)
  preferences.save({ windowMode: 'fullscreen' })
  assert.deepEqual(backups.management().backups, [])
  app.saveStudent({ number: 'A-01', name: 'Sample Attendee' })
  app.saveDailyAttendance(1, '2026-11-16', '08:00:00', null)
  const retainedHash = hashLocalPassword('a distinct administrator')
  raw.prepare("UPDATE users SET username = 'owner', password = ?").run(retainedHash)
  raw.exec(`
    INSERT INTO users (name, username, password, role) SELECT 'Operator', 'operator', password, 'operator' FROM users;
    INSERT INTO settings (key, value) VALUES ('fixture.setting', 'retained');
    INSERT INTO schedules (title) VALUES ('Sample schedule');
    INSERT INTO holidays (name, start_date, end_date) VALUES ('Sample holiday', '2026-11-16', '2026-11-16');
    INSERT INTO images (attendance_id, date_logged, time, type) VALUES (1, '2026-11-16', '08:00:00', 'time_in');
  `)
  const pdf = Buffer.from('%PDF-fixture')
  app.issuedOjtReports.save('EDP-AAAA-AAAA-AAAA', '2026-11-20T08:00:00.000Z', {
    week: { from: '2026-11-16', to: '2026-11-20', status: 'Completed' },
    sheets: [{ attendeeId: 1, name: 'Sample Attendee', number: 'A-01', days: [] }],
  }, 'a'.repeat(64), pdf)
  assert.throws(() => app.confirmAdminPassword(1, 'incorrect'), /incorrect/)
  app.confirmAdminPassword(1, 'a distinct administrator')

  renameSync(custom, moved)
  assert.match(backups.management().folderError, /unavailable/)
  assert.throws(() => app.resetAttendance(() => backups.create('attendance-reset')), /Backup failed/)
  assert.deepEqual(app.managementCounts(), { attendees: 1, attendance: 1 })
  assert.equal(backups.folder, custom)
  renameSync(moved, custom)
  let recovery
  app.resetAttendance(() => { recovery = backups.create('attendance-reset') })
  assert.deepEqual(app.managementCounts(), { attendees: 1, attendance: 0 })
  for (const table of ['images', 'issued_reports']) assert.equal(raw.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), 0)
  for (const table of ['attendees', 'schedules', 'holidays']) assert.equal(raw.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), 1)
  assert.equal(raw.prepare("SELECT value FROM settings WHERE key = 'fixture.setting'").pluck().get(), 'retained')
  assert.equal(raw.prepare('SELECT count(*) FROM users').pluck().get(), 2)

  const entry = backups.management().backups.find(item => item.filename === recovery)
  assert.equal(entry.operation, 'attendance-reset')
  assert.ok(entry.size > 0)
  assert.ok(Number.isFinite(Date.parse(entry.date)))
  const downloaded = join(directory, 'download.sqlite3')
  backups.download(recovery, downloaded)
  const snapshot = backups.open(downloaded)
  try {
    assert.equal(snapshot.prepare('SELECT count(*) FROM attendances').pluck().get(), 1)
    assert.equal(snapshot.prepare('SELECT pdf FROM issued_reports').pluck().get().compare(pdf), 0)
  } finally {
    snapshot.close()
  }
  app.resetDatabase(1, () => backups.create('database-reset'))
  for (const table of ['attendees', 'schedules', 'holidays', 'settings', 'rfids', 'years']) {
    assert.equal(raw.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), 0)
  }
  assert.deepEqual(raw.prepare('SELECT username, password FROM users').all(), [{ username: 'owner', password: retainedHash }])
  const reopened = open(AttendanceDatabase)
  assert.equal(reopened.verifyLocalUser('admin', 'admin'), null)
  const restoredPreferences = new DesktopPreferences(directory)
  assert.equal(restoredPreferences.current.backupFolder, custom)
  assert.equal(restoredPreferences.current.windowMode, 'fullscreen')
  assert.ok(Number.isFinite(Date.parse(restoredPreferences.current.lastBackupDate)))
  assert.throws(() => backups.open(filename), /separate SQLite backup/)
  const incompatible = join(directory, 'incompatible.sqlite3')
  open(Database, incompatible).exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)')
  assert.throws(() => backups.open(incompatible), /current NCIS-AMS database version/)
  const corrupt = join(directory, 'corrupt.sqlite3')
  writeFileSync(corrupt, 'this file is not SQLite')
  assert.throws(() => backups.open(corrupt), /unreadable|compatible/)
  const stage = backups.open(downloaded)
  try {
    app.applyBackup(stage, () => backups.create('restore'), true)
  } finally {
    stage.close()
  }
  assert.deepEqual(app.managementCounts(), { attendees: 1, attendance: 1 })
  assert.equal(app.issuedOjtReports.verify('EDP-AAAA-AAAA-AAAA').pdfStatus, 'ready')
  assert.equal(backups.management().backups.length, 3)
  backups.delete(recovery)
  assert.equal(backups.management().backups.length, 2)
  backups.setFolder()
  assert.deepEqual(backups.management().backups.map(item => item.filename), [defaultName])
  assert.equal(readdirSync(custom).length, 2)
  const sqlBackup = stageSqlBackup(app.exportSqlBackup())
  try {
    app.applyBackup(sqlBackup, () => backups.create('sql-import'), false)
  } finally {
    sqlBackup.close()
  }
  assert.ok(backups.management().backups.some(item => item.operation === 'sql-import'))
  assert.equal(app.issuedOjtReports.verify('EDP-AAAA-AAAA-AAAA').pdfStatus, 'ready')
})

test('v6 holiday rows survive migration and backup restore while test events remain isolated', t => {
  const { filename, open, backups } = fixture(t)
  const raw = open()
  raw.exec(schemaV6 + timestampTriggers + issuedReportTriggers + `
    PRAGMA user_version = 6;
    INSERT INTO holidays (id, name, start_date, end_date, is_ojts)
      VALUES (6, 'Foundation Day', '2026-12-01', '2026-12-02', 1);
  `)
  const app = open(AttendanceDatabase)
  assert.equal(backups().length, 1)
  assert.equal(raw.pragma('user_version', { simple: true }), schemaVersion)
  assert.equal(raw.prepare('SELECT is_ojts FROM holidays WHERE id = 6').pluck().get(), 1)
  const [legacy] = app.calendarEvents()
  assert.deepEqual(legacy, { id: 6, name: 'Foundation Day', type: 'Holiday', isTest: false,
    startDate: '2026-12-01', endDate: '2026-12-02', startTime: null, endTime: null })

  const sql = app.exportSqlBackup()
  const v6 = sql.slice(0, sql.lastIndexOf('-- SHA256 '))
    .replace(`schema version ${schemaVersion}`, 'schema version 6')
    .replace(schema.trim(), schemaV6.trim())
    .replace(/^INSERT INTO holidays (.+), event_type, start_time, end_time, is_test(\) VALUES \(.+), CAST\(X'[\da-f]+' AS TEXT\), NULL, NULL, 0(\);)$/m,
      'INSERT INTO holidays $1$2$3')
    .replace(`PRAGMA user_version = ${schemaVersion};`, 'PRAGMA user_version = 6;')
  const legacyBackup = stageSqlBackup(v6 + '-- SHA256 ' + createHash('sha256').update(v6).digest('hex') + '\n')
  t.after(() => legacyBackup.close())
  assert.deepEqual(legacyBackup.prepare('SELECT id, event_type FROM holidays').get(), { id: 6, event_type: 'Holiday' })

  const date = '2026-12-03'
  const repeat = { name: legacy.name, type: 'Special Event', startDate: date, endDate: date,
    startTime: '08:00:00', endTime: '10:00:00' }
  app.saveCalendarEvent(repeat)
  app.saveCalendarEvent({ ...repeat, name: 'Developer fixture' }, true)
  assert.throws(() => app.deleteCalendarEvent(legacy.id, true), /unavailable/)
  assert.throws(() => app.saveCalendarEvent({ ...legacy, name: 'Test edit' }, true), /unavailable/)
  assert.equal(app.snapshot(new Date(), true).calendarEvents.length, 3)
  assert.equal(app.snapshot().calendarEvents.length, 2)
  const stage = stageSqlBackup(app.exportSqlBackup())
  t.after(() => stage.close())
  assert.equal(stage.prepare('SELECT count(*) FROM holidays').pluck().get(), 2)
  app.clearTestAttendance()
  assert.equal(app.calendarEvents(true).length, 2)
  app.deleteCalendarEvent(legacy.id)
  app.restoreSqlBackup(stage, join(dirname(filename), 'event-recovery.sql'))
  assert.equal(app.calendarEvents().find(event => event.id === legacy.id).endDate, legacy.endDate)
  assert.equal(app.calendarEvents()[0].endTime, '10:00:00')
})

test('SQL backup is native SQLite SQL and restores archived data, hashes, relationships and remarks', async t => {
  const { filename, open } = fixture(t)
  const app = open(AttendanceDatabase)
  const raw = open()
  const times = Object.fromEntries(scheduleTimeFields.map(field => [field, null]))
  app.saveSchedule({ title: 'Day shift', times: { ...times, monday_in: '08:00:00', monday_out: '17:00:00' } })
  app.saveStudent({ number: '0009', name: "Peña O'Neil\nFixture" })
  app.assignCard(1, '00AF')
  raw.exec('UPDATE attendees SET schedule_id = 1 WHERE id = 1')
  app.saveClass({ subject: 'Math', section: 'A', studentIds: [1] })
  const at = '2024-01-08T00:20:00.000Z'
  const stateKey = 'ncis.desktop.session_state'
  const legacyDaily = { id: 1, openedAt: at }
  const readState = raw.prepare('SELECT value FROM settings WHERE key = ?').pluck()
  const state = { ...JSON.parse(readState.get(stateKey)), daily: legacyDaily }
  raw.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify(state), stateKey)
  const genuine = app.recordDailyTap('00AF', at)
  const testScan = app.recordDailyTap('00AF', at, true)
  raw.prepare('UPDATE attendances SET is_archived = 1 WHERE id = ?').run(genuine.attendanceId)
  const image = raw.prepare("INSERT INTO images (attendance_id, date_logged, time, type) VALUES (?, '2024-01-08', '08:20:00', 'time_in')")
  image.run(genuine.attendanceId)
  image.run(testScan.attendanceId)
  app.writeRememberedSession('remembered-session-fixture')
  raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('legacy.service_secret', 'unsafe-plaintext-fixture')

  const exportPath = join(dirname(filename), backupFilename(new Date('2026-11-28T05:50:00Z')))
  assert.match(exportPath, /ncis-ams_backup_2026-11-28_135000\.sql$/)
  const sql = app.exportSqlBackup()
  writeSqlBackup(exportPath, sql)
  const imported = open(Database, ':memory:')
  imported.exec(readFileSync(exportPath, 'utf8'))
  assert.deepEqual(imported.pragma('foreign_key_check'), [])
  assert.deepEqual(imported.prepare('SELECT id, is_test, is_archived FROM attendances').all(),
    [{ id: genuine.attendanceId, is_test: 0, is_archived: 1 }])
  assert.equal(imported.prepare('SELECT attendance_id FROM images').pluck().get(), genuine.attendanceId)
  assert.deepEqual(imported.prepare('SELECT key FROM settings ORDER BY key').pluck().all(),
    [`ncis.desktop.attendance_context.${genuine.attendanceId}`, 'ncis.desktop.session_state'])
  assert.equal(imported.prepare('SELECT password FROM users').pluck().get(), raw.prepare('SELECT password FROM users').pluck().get())
  assert.match(imported.prepare('SELECT password FROM users').pluck().get(), /^scrypt\$/)

  const stage = await readSqlBackup(exportPath)
  t.after(() => stage.close())
  app.saveStudent({ id: 1, number: '0009', name: 'Changed after download' })
  const recovery = join(dirname(filename), 'backups', 'recovery.sql')
  app.restoreSqlBackup(stage, recovery)
  assert.equal(app.snapshot().students[0].name, "Peña O'Neil\nFixture")
  assert.equal(app.snapshot().schedules[0].title, 'Day shift')
  assert.equal(app.snapshot().classes[0].subject, 'Math')
  assert.deepEqual(JSON.parse(readState.get(stateKey)).daily, legacyDaily)
  assert.equal(app.listArchived({ from: '', to: '', search: '', page: 1 }).rows[0].timeInRemark, 'Late')
  assert.equal(app.verifyLocalUser('admin', 'admin').role, 'admin')
  assert.equal(app.readRememberedSession(), undefined)
  const before = await readSqlBackup(recovery)
  t.after(() => before.close())
  assert.equal(before.prepare('SELECT fname FROM attendees').pluck().get(), 'Changed after download')
  assert.deepEqual(JSON.parse(before.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(stateKey)).daily, legacyDaily)
})

test('SQL restore rejects damaged, incompatible and unsafe payloads before touching live data', t => {
  const { open } = fixture(t)
  const app = open(AttendanceDatabase)
  app.saveStudent({ number: '0001', name: 'Casey Sample' })
  app.saveDailyAttendance(1, '2024-01-08', '08:00:00', null)
  const sql = app.exportSqlBackup()
  const payload = sql.slice(0, sql.lastIndexOf('-- SHA256 '))
  const withChecksum = body => body + '-- SHA256 ' + createHash('sha256').update(body).digest('hex') + '\n'
  assert.throws(() => stageSqlBackup('not a backup'), /database version/)
  assert.throws(() => stageSqlBackup(sql.replace(`version ${schemaVersion}`, 'version 12')), /database version/)
  assert.throws(() => stageSqlBackup(sql.replace('0000', '0001').slice(0, -8)), /checksum/)
  assert.throws(() => stageSqlBackup(withChecksum(payload.replace('INSERT INTO users',
    "ATTACH DATABASE ':memory:' AS extra;\nINSERT INTO users"))), /unsupported SQL/)
  const brokenRelationship = payload.replace(/(INSERT INTO attendances .*? VALUES \(1, )1,/, (_, prefix) => prefix + '999,')
  assert.notEqual(brokenRelationship, payload)
  assert.throws(() => stageSqlBackup(withChecksum(brokenRelationship)), /invalid data|integrity|relationship/)
  const hash = open().prepare('SELECT password FROM users').pluck().get()
  assert.throws(() => stageSqlBackup(withChecksum(payload.replace(Buffer.from(hash).toString('hex'),
    Buffer.from('plaintext-fixture').toString('hex')))), /invalid data/)
  assert.equal(app.snapshot().students[0].name, 'Casey Sample')
  assert.equal(app.report(allDates).rows.length, 1)
})

test('restore rolls back a failed replacement and leaves a separate usable recovery backup', async t => {
  const { filename, open } = fixture(t)
  const app = open(AttendanceDatabase)
  const raw = open()
  app.saveStudent({ number: '0001', name: 'Snapshot student' })
  const stage = stageSqlBackup(app.exportSqlBackup())
  t.after(() => stage.close())
  app.saveStudent({ id: 1, number: '0001', name: 'Current student' })
  app.saveDailyAttendance(1, '2024-01-08', '08:00:00', null)
  raw.exec("CREATE TRIGGER reject_replacement BEFORE INSERT ON attendees BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;")
  const recovery = join(dirname(filename), 'failed-recovery.sql')
  assert.throws(() => app.restoreSqlBackup(stage, recovery), /failed and rolled back/)
  assert.equal(app.snapshot().students[0].name, 'Current student')
  assert.equal(app.report(allDates).rows.length, 1)
  assert.equal(app.verifyLocalUser('admin', 'admin').role, 'admin')
  const before = await readSqlBackup(recovery)
  t.after(() => before.close())
  assert.equal(before.prepare('SELECT fname FROM attendees').pluck().get(), 'Current student')
  assert.equal(before.prepare('SELECT count(*) FROM attendances').pluck().get(), 1)
  const blockedDirectory = join(dirname(filename), 'blocked-backups')
  writeFileSync(blockedDirectory, 'a file blocks the recovery directory')
  assert.throws(() => app.restoreSqlBackup(stage, join(blockedDirectory, 'snapshot.sql')), error => {
    assert.match(error.message, /recovery backup could not be created/)
    assert.ok(error.cause, 'retain the original filesystem error for diagnostics')
    return true
  })
  assert.equal(app.snapshot().students[0].name, 'Current student')
})

test('attendee registration and edit validate identifiers and schedules and preserve legacy card assignments', t => {
  const { open } = fixture(t)
  const app = open(AttendanceDatabase)
  const raw = open()
  const times = Object.fromEntries(scheduleTimeFields.map(field => [field, null]))
  app.saveSchedule({ title: 'Morning', times })
  app.saveSchedule({ title: 'Afternoon', times })
  app.saveSchedule({ title: 'Retired', times })
  const [afternoon, morning, retired] = app.snapshot().schedules
  app.deleteSchedule(retired.id)
  const fields = { number: ' 000A ', firstName: ' Casey ', middleInitial: '', lastName: ' Sample ', suffix: '',
    scheduleId: morning.id, attendeeType: 'Staff', phoneNumber: '09171234567', email: 'casey@example.com' }
  const card = { key: 'capture', uid: ' 00af ' }
  assert.ok(app.saveAttendee(fields).errors.uid)
  assert.ok(app.saveAttendee({ ...fields, firstName: ' ', card }).errors.firstName)
  assert.ok(app.saveAttendee({ ...fields, scheduleId: retired.id, card }).errors.scheduleId)
  assert.ok(app.saveAttendee({ ...fields, scheduleId: 999, card }).errors.scheduleId)
  const invalidProfile = app.saveAttendee({
    ...fields, attendeeType: '', middleInitial: 'Maria', phoneNumber: '1234', email: 'nobody@invalid', card,
  })
  assert.deepEqual(Object.keys(invalidProfile.errors).sort(), ['attendeeType', 'email', 'middleInitial', 'phoneNumber'])
  assert.ok(app.saveAttendee({ ...fields, attendeeType: 'Other', card }).errors.attendeeType)
  assert.ok(app.saveAttendee({ ...fields, suffix: 'III\n!', card }).errors.suffix)
  assert.equal(raw.prepare('SELECT count(*) FROM rfids').pluck().get(), 0)
  assert.deepEqual(app.registrationUid(card.uid), { uid: '00AF', error: null })
  assert.deepEqual(app.saveAttendee({ ...fields, card }), { ok: true })
  const [row] = app.snapshot().attendees
  assert.deepEqual(row, { ...fields, id: 1, number: '000A', firstName: 'Casey', lastName: 'Sample', name: 'Casey Sample', uid: '00AF', status: 'Active' })
  assert.equal(raw.prepare('SELECT rfid FROM rfids').pluck().get(), '00AF')
  const duplicate = app.saveAttendee({ ...fields, number: '000a', card })
  assert.match(duplicate.errors.number, /already in use/)
  assert.match(duplicate.errors.uid, /already registered/)
  assert.equal(app.registrationUid(card.uid, row.id).uid, '00AF')
  assert.equal(app.registrationUid('invalid').uid, null)

  assert.deepEqual(app.saveAttendee({
    ...fields, id: row.id, scheduleId: afternoon.id, middleInitial: 'A.', suffix: 'III', attendeeType: 'Faculty',
    phoneNumber: '+63 (917) 123-4567', email: '',
  }), { ok: true })
  const [edited] = app.snapshot().attendees
  assert.equal(edited.uid, '00AF')
  assert.equal(edited.scheduleId, afternoon.id)
  assert.equal(edited.middleInitial, 'A')
  assert.equal(edited.name, 'Casey A. Sample III')
  assert.equal(edited.attendeeType, 'Faculty')
  assert.equal(edited.phoneNumber, '+63 (917) 123-4567')
  assert.equal(edited.email, '')
  assert.deepEqual(app.saveAttendee({ ...fields, id: row.id, card: { ...card, uid: '001b' } }), { ok: true })
  assert.equal(app.snapshot().attendees[0].uid, '001B')
  assert.equal(app.registrationUid('00af').uid, '00AF')

  raw.exec("INSERT INTO attendees (school_id, fname, lname, rfid, deleted_at) VALUES ('000B', 'Legacy', 'User', '00c1', '2026-11-01')")
  assert.match(app.registrationUid(' 00C1 ').error, /already registered/)
  assert.match(app.saveAttendee({ ...fields, number: '000b', card }).errors.number, /already in use/)
  raw.exec("INSERT INTO attendees (school_id, fname, lname, year_id) VALUES ('000C', 'Legacy', 'Unassigned', NULL)")
  const legacy = app.snapshot().attendees.find(attendee => attendee.number === '000C')
  assert.deepEqual(app.saveAttendee({ ...legacy, scheduleId: afternoon.id, attendeeType: 'OJT' }), { ok: true })
  assert.equal(app.snapshot().attendees.find(attendee => attendee.id === legacy.id).uid, null)
})

test('v2 profile migration retains original attendee values, attendance, images and report attribution', t => {
  const { open, backups } = fixture(t)
  const raw = open()
  raw.exec(schemaV4.replace(attendeeProfileColumns.join(',\n    ') + ',', ''))
  raw.exec(timestampTriggers)
  raw.exec(`
    PRAGMA user_version = 2;
    INSERT INTO schedules (id, title) VALUES (4, 'Morning');
    INSERT INTO rfids (rfid) VALUES ('00AF');
    INSERT INTO attendees (id, schedule_id, school_id, rfid, fname, mname, lname, type, suffix, contact, updated_at)
      VALUES (12, 4, '0001', '00AF', 'Casey', 'Ángeles', 'Sample', 9, 7, ' 09171234567 ', '2026-01-01T05:00:00.000Z'),
        (13, 4, '0002', NULL, 'Second', NULL, 'Sample', NULL, NULL, 'second@example.com', '2026-01-01T05:00:00.000Z');
    INSERT INTO attendances (id, attendee_id, date_logged, time_in) VALUES (25, 12, '2026-11-30', '07:00:00');
    INSERT INTO images (id, attendance_id, date_logged, time, type) VALUES (30, 25, '2026-11-30', '07:00:00', 'time_in');
    INSERT INTO settings (key, value) VALUES ('ncis.desktop.attendance_context.25',
      '{"name":"Casey Ángeles Sample","number":"0001","sessionId":2,"subject":"Lab","section":"A","tappedAt":"2026-11-29T23:00:00.000Z"}');
  `)
  const oldAttendance = raw.prepare('SELECT * FROM attendances').get()
  const oldImage = raw.prepare('SELECT * FROM images').get()
  const oldAttendee = raw.prepare('SELECT * FROM attendees WHERE id = 12').get()
  const app = open(AttendanceDatabase)
  const [row, second] = app.snapshot().attendees
  assert.deepEqual(row, { id: 12, number: '0001', uid: '00AF', firstName: 'Casey', middleInitial: 'Á', lastName: 'Sample',
    name: 'Casey Á. Sample', suffix: '', attendeeType: null, phoneNumber: '09171234567', email: '', scheduleId: 4, status: 'Active' })
  assert.equal(second.email, 'second@example.com')
  assert.equal(raw.pragma('user_version', { simple: true }), schemaVersion)
  assert.deepEqual(raw.pragma('foreign_key_check'), [])
  assert.deepEqual(raw.prepare('SELECT * FROM attendances').get(), oldAttendance)
  assert.deepEqual(raw.prepare('SELECT * FROM images').get(), oldImage)
  const upgraded = raw.prepare('SELECT * FROM attendees WHERE id = 12').get()
  for (const [field, value] of Object.entries(oldAttendee)) assert.equal(upgraded[field], value)
  assert.equal(app.report(allDates).rows[0].name, 'Casey Ángeles Sample')
  assert.throws(() => raw.exec("UPDATE attendees SET attendee_type = 'Other'"), /CHECK constraint/)
  assert.equal(backups().length, 1)
  assert.equal(open(Database, backups()[0]).pragma('user_version', { simple: true }), 2)
  assert.deepEqual(app.saveAttendee({ ...row, attendeeType: 'Officer', middleInitial: '', suffix: 'Jr.' }), { ok: true })
  assert.equal(open(AttendanceDatabase).snapshot().attendees[0].name, 'Casey Sample Jr.')
  assert.equal(raw.prepare('SELECT mname FROM attendees WHERE id = 12').pluck().get(), 'Ángeles')
})

test('archived attendee deletion is atomic and cleans up attendance, images, metadata and rosters', t => {
  const { open } = fixture(t)
  const app = open(AttendanceDatabase)
  const raw = open()
  raw.exec(`
    INSERT INTO attendees (school_id, fname, lname, status)
      VALUES ('001', 'With', 'History', 'Archived'), ('002', 'On', 'Roster', 'Archived'), ('003', 'Still', 'Active', 'Active');
    INSERT INTO attendances (attendee_id, date_logged, is_archived, deleted_at, is_test)
      VALUES (1, '2026-11-30', 1, '2026-11-30', 0), (2, '2026-11-30', 0, NULL, 1), (3, '2026-11-30', 0, NULL, 0);
    INSERT INTO images (attendance_id, date_logged, time, type)
      VALUES (1, '2026-11-30', '07:30:00', 'time_in'), (3, '2026-11-30', '07:30:00', 'time_in');
    INSERT INTO settings (key, value) VALUES ('ncis.desktop.attendance_context.1', '{}'), ('ncis.desktop.attendance_context.3', '{}');
  `)
  app.saveClass({ subject: 'Lab', section: 'A', studentIds: [1, 2, 3] })
  raw.prepare(`UPDATE settings SET value = json_set(value, '$.active', json(?)) WHERE key = 'ncis.desktop.session_state'`)
    .run(JSON.stringify({ id: 1, classId: 1, subject: 'Lab', section: 'A', openedAt: '2026-11-30',
      roster: [{ id: 2, number: '002', name: 'On Roster' }, { id: 3, number: '003', name: 'Still Active' }] }))
  const ids = table => raw.prepare(`SELECT id FROM ${table} ORDER BY id`).pluck().all()
  assert.throws(() => app.deleteAttendees([1, 3]), /only archived attendees/i)
  assert.deepEqual(ids('attendees'), [1, 2, 3])
  assert.deepEqual(ids('attendances'), [1, 2, 3])
  assert.deepEqual(ids('images'), [1, 2])
  app.deleteAttendees([1, 2])
  assert.deepEqual(ids('attendees'), [3])
  assert.deepEqual(ids('attendances'), [3])
  assert.deepEqual(ids('images'), [2])
  assert.deepEqual(raw.prepare("SELECT key FROM settings WHERE key LIKE 'ncis.desktop.attendance_context.%'").pluck().all(),
    ['ncis.desktop.attendance_context.3'])
  assert.deepEqual(app.snapshot().classes[0].studentIds, [3])
  assert.deepEqual(JSON.parse(raw.prepare("SELECT value FROM settings WHERE key = 'ncis.desktop.session_state'").pluck().get())
    .active.roster.map(row => row.id), [3])
  assert.deepEqual(raw.pragma('foreign_key_check'), [])
})

test('v3 upgrade preserves archived rows, images and attendance context while separating test rows', t => {
  const { open, backups } = fixture(t)
  const source = open()
  source.exec(schemaV4.replace(/^    is_test .*\r?\n/m, '').replace('date_logged, is_test)', 'date_logged)'))
  source.exec(`
    PRAGMA user_version = 3;
    INSERT INTO attendees (id, school_id, fname, lname) VALUES (8, '0008', 'Casey', 'Sample');
    INSERT INTO attendances (id, attendee_id, date_logged, time_in, is_archived, updated_at)
      VALUES (14, 8, '2024-01-08', '08:00:00', 1, '2024-01-08T00:00:00.000Z');
    INSERT INTO images (id, attendance_id, date_logged, time, type) VALUES (20, 14, '2024-01-08', '08:00:00', 'time_in');
    INSERT INTO settings (key, value)
      VALUES ('ncis.desktop.attendance_context.14', '{"number":"0008","name":"Casey Sample","timeInRemark":"On Time"}');
  `)
  const original = source.prepare('SELECT * FROM attendances WHERE id = 14').get()
  const app = open(AttendanceDatabase)
  assert.equal(backups().length, 1)
  assert.deepEqual(source.prepare('SELECT * FROM attendances WHERE id = 14').get(), { ...original, is_test: 0 })
  assert.equal(source.prepare('SELECT attendance_id FROM images WHERE id = 20').pluck().get(), 14)
  assert.equal(app.listArchived({ from: '', to: '', search: '0008', page: 1 }).rows[0].timeInRemark, 'On Time')
  source.exec("INSERT INTO attendances (attendee_id, date_logged, is_test) VALUES (8, '2024-01-08', 1)")
  app.restoreAttendance(14)
  assert.deepEqual(source.pragma('foreign_key_check'), [])
  assert.equal(app.report(allDates).rows.length, 1)
})

test('password changes validate the current password, rotate the hash and revoke remembered sign-in', t => {
  const { open } = fixture(t)
  const db = open(AttendanceDatabase)
  const auth = new Authentication(db, {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value),
    decryptString: value => value.toString(),
  })
  const next = { currentPassword: 'admin', newPassword: 'Sample-long-2026!', confirmation: 'Sample-long-2026!' }
  assert.throws(() => auth.changePassword(next), /Sign in/)
  assert.equal(auth.login({ username: 'admin', password: 'admin', remember: true }).remembered, true)
  assert.throws(() => auth.changePassword({ ...next, confirmation: 'mismatch' }), /match/)
  assert.throws(() => auth.changePassword({ ...next, newPassword: '123456789012', confirmation: '123456789012' }), /uppercase/)
  assert.throws(() => auth.changePassword({ ...next, currentPassword: 'wrong' }), /incorrect/)
  const oldVersion = db.adminCredentialVersion(1)
  auth.changePassword(next)
  assert.deepEqual(auth.status(), { authenticated: true, remembered: false })
  assert.equal(db.readRememberedSession(), undefined)
  assert.notEqual(db.adminCredentialVersion(1), oldVersion)
  auth.logout()
  assert.equal(auth.login({ username: 'admin', password: 'admin', remember: false }).authenticated, false)
  assert.equal(auth.login({ username: 'admin', password: next.newPassword, remember: false }).authenticated, true)
})

test('schedule CRUD persists daily pairs and protects existing references and deleted rows', t => {
  const { open } = fixture(t)
  const app = open(AttendanceDatabase)
  const raw = open()
  const daysOff = Object.fromEntries(scheduleTimeFields.map(field => [field, null]))
  const initial = { ...daysOff, monday_in: '07:15:25', monday_out: '15:45:50', sunday_in: '10:30:00', sunday_out: '12:45:00' }
  assert.deepEqual(app.snapshot().schedules, [])
  assert.throws(() => app.saveSchedule({ title: ' ', times: initial }), /Enter a schedule title/)
  assert.throws(() => app.saveSchedule({ title: 'Day shift', times: { ...initial, sunday_out: null } }), /Sunday.*both/)
  assert.throws(() => app.saveSchedule({ title: 'Day shift', times: { ...initial, sunday_out: '09:00:00' } }), /Sunday.*later/)
  assert.throws(() => app.saveSchedule({ title: 'Day shift', times: { ...initial, sunday_out: '24:00:00' } }), /Sunday.*valid/)
  assert.deepEqual(app.snapshot().schedules, [])
  app.saveSchedule({ title: 'Day shift', times: initial })
  const [{ id }] = app.snapshot().schedules
  assert.deepEqual(open(AttendanceDatabase).snapshot().schedules, [{ id, title: 'Day shift', ...initial }])
  assert.throws(() => app.saveSchedule({ title: 'Day shift', times: daysOff }), /already exists/)

  const edited = { ...daysOff, saturday_in: '08:00:00', saturday_out: '14:00:00' }
  raw.prepare("INSERT INTO attendees (schedule_id, school_id, fname, lname, deleted_at) VALUES (?, '0001', 'Test', 'User', '2026-11-01')").run(id)
  assert.throws(() => app.saveSchedule({ id, title: 'Weekend', times: { ...edited, saturday_out: '08:00:00' } }), /Saturday.*later/)
  assert.deepEqual(app.snapshot().schedules, [{ id, title: 'Day shift', ...initial }])
  app.saveSchedule({ id, title: 'Weekend', times: edited })
  assert.deepEqual(open(AttendanceDatabase).snapshot().schedules, [{ id, title: 'Weekend', ...edited }])
  assert.throws(() => app.deleteSchedule(id), /assigned to attendees/)
  assert.equal(raw.prepare('SELECT schedule_id FROM attendees').pluck().get(), id)
  assert.equal(app.snapshot().schedules.length, 1)

  raw.prepare('UPDATE attendees SET schedule_id = NULL').run()
  app.deleteSchedule(id)
  assert.deepEqual(open(AttendanceDatabase).snapshot().schedules, [])
  const deleted = raw.prepare('SELECT * FROM schedules WHERE id = ?').get(id)
  assert.ok(deleted.deleted_at)
  assert.equal(deleted.saturday_in, '08:00:00')
  assert.throws(() => app.saveSchedule({ id, title: 'Weekend', times: edited }), /not found/)
  assert.throws(() => app.deleteSchedule(id), /not found/)
})

test('fresh schema is idempotent and enforces identifiers, dates, flags and relationships', t => {
  const { open } = fixture(t)
  const db = open()
  initializeDatabase(db)
  assert.deepEqual(tableNames(db), ['attendances', 'attendees', 'holidays', 'images', 'issued_reports', 'rfids', 'schedules', 'settings', 'users', 'years'])
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1)
  db.exec(`
    INSERT INTO schedules (title) VALUES ('Regular');
    INSERT INTO years (title, start_date, end_date, is_current) VALUES ('2026', '2026-01-01', '2026-12-31', 1);
    INSERT INTO attendees (schedule_id, year_id, school_id, fname, lname, rfid) VALUES (1, 1, '0001', 'Test', 'User', '00AC');
    INSERT INTO attendances (attendee_id, date_logged, is_archived, deleted_at) VALUES (1, '2026-11-30', 1, '2026-11-30T00:00:00.000Z');
    INSERT INTO images (attendance_id, date_logged, time, type) VALUES
      (1, '2026-11-30', '07:30:00', 'time_in'), (1, '2026-11-30', '17:00:00', 'time_out');
  `)
  const app = open(AttendanceDatabase)
  assert.deepEqual(app.verifyLocalUser('admin', 'admin'), { id: 1, name: 'Administrator', username: 'admin', role: 'admin' })
  assert.equal(app.verifyLocalUser('admin', 'wrong password'), null)
  assert.match(db.prepare('SELECT password FROM users').pluck().get(), /^scrypt\$/)
  assert.throws(() => db.exec("INSERT INTO users (name, username, password, role) SELECT name, username, password, role FROM users"), /UNIQUE/)
  assert.throws(() => db.exec("INSERT INTO attendees (school_id, fname, lname) VALUES ('0001', 'Other', 'User')"), /UNIQUE/)
  assert.throws(() => db.exec("INSERT INTO attendees (school_id, fname, lname, rfid) VALUES ('0002', 'Other', 'User', '00AC')"), /UNIQUE/)
  assert.throws(() => db.exec("INSERT INTO attendances (attendee_id, date_logged) VALUES (1, '2026-11-30')"), /UNIQUE/)
  assert.throws(() => db.exec("INSERT INTO attendances (attendee_id, date_logged) VALUES (2, '2026-11-30')"), /FOREIGN KEY/)
  assert.throws(() => db.exec("INSERT INTO attendances (attendee_id, date_logged) VALUES (1, '2026-02-30')"), /CHECK/)
  assert.throws(() => db.exec("INSERT INTO images (attendance_id, date_logged, time, type) VALUES (1, '2026-11-30', '12:00:00', 'break_in')"), /CHECK/)
  assert.throws(() => db.exec("INSERT INTO years (title, start_date, end_date, is_current) VALUES ('2027', '2027-01-01', '2027-12-31', 1)"), /UNIQUE/)
  assert.throws(() => db.exec("INSERT INTO holidays (name, start_date, end_date) VALUES ('Reversed', '2026-12-02', '2026-12-01')"), /CHECK/)
  assert.throws(() => db.exec("INSERT INTO holidays (name, start_date, end_date, is_ojts) VALUES ('Invalid flag', '2026-12-01', '2026-12-02', 2)"), /CHECK/)
  const reopened = open()
  initializeDatabase(reopened)
  assert.equal(reopened.prepare('SELECT count(*) FROM images').pluck().get(), 2)
  assert.equal(reopened.pragma('foreign_keys', { simple: true }), 1)
  reopened.exec("UPDATE attendees SET updated_at = '2000-01-01T00:00:00.000Z'; DELETE FROM schedules; DELETE FROM years;")
  assert.deepEqual(reopened.prepare('SELECT schedule_id, year_id FROM attendees').get(), { schedule_id: null, year_id: null })
  assert.match(reopened.prepare('SELECT updated_at FROM attendees').pluck().get(), /^20(?!00)\d\d-.*Z$/)
  reopened.exec('DELETE FROM attendees')
  assert.equal(reopened.prepare('SELECT count(*) FROM images').pluck().get(), 0)
})

test('reopening preserves the administrator password and keeps a single account', t => {
  const { open } = fixture(t)
  open(AttendanceDatabase)
  const raw = open()
  const changedHash = hashLocalPassword('replacement test password')
  raw.prepare('UPDATE users SET password = ? WHERE username = ?').run(changedHash, 'admin')
  const reopened = open(AttendanceDatabase)
  assert.deepEqual(raw.prepare('SELECT username, password FROM users').all(), [{ username: 'admin', password: changedHash }])
  assert.equal(reopened.verifyLocalUser('admin', 'admin'), null)
  assert.equal(reopened.verifyLocalUser('admin', 'replacement test password').role, 'admin')
})

test('local authentication restores only valid remembered sessions and revokes them on logout', t => {
  const { open } = fixture(t)
  const encryptedValues = new Map()
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: value => {
      const encrypted = randomBytes(32)
      encryptedValues.set(encrypted.toString('base64'), value)
      return encrypted
    },
    decryptString: encrypted => {
      const value = encryptedValues.get(encrypted.toString('base64'))
      if (!value) throw new Error('Invalid ciphertext')
      return value
    },
  }
  const restart = (secureStorage = storage) => {
    const auth = new Authentication(open(AttendanceDatabase), secureStorage)
    auth.restore()
    return auth
  }
  const raw = open()
  const credentials = { username: 'admin', password: 'admin', remember: true }
  const signedOut = { authenticated: false, remembered: false }
  const memoryOnly = { authenticated: true, remembered: false }
  const remembered = { authenticated: true, remembered: true }
  const getSession = () => raw.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(rememberedSessionKey)
  const setSession = value => raw.prepare('UPDATE settings SET value = ? WHERE key = ?').run(value, rememberedSessionKey)
  const auth = restart()
  raw.prepare("INSERT INTO users (name, username, password, role) VALUES ('Operator', 'operator', ?, 'operator')")
    .run(hashLocalPassword('operator test password'))
  assert.deepEqual(auth.status(), signedOut)
  assert.deepEqual(auth.login({ ...credentials, password: 'incorrect' }), signedOut)
  assert.deepEqual(auth.login({ ...credentials, username: 'operator', password: 'operator test password' }), signedOut)
  assert.deepEqual(auth.login({ ...credentials, remember: false }), memoryOnly)
  assert.equal(getSession(), undefined)
  assert.deepEqual(restart().status(), signedOut)
  assert.deepEqual(restart({ isEncryptionAvailable: () => false }).login(credentials), memoryOnly)
  assert.equal(getSession(), undefined)

  assert.deepEqual(auth.login(credentials), remembered)
  const restored = restart()
  assert.deepEqual(restored.status(), remembered)
  restored.logout()
  assert.equal(getSession(), undefined)
  assert.deepEqual(auth.status(), signedOut)
  assert.deepEqual(restart().status(), signedOut)

  assert.deepEqual(auth.login(credentials), remembered)
  const expired = JSON.parse(encryptedValues.get(getSession()))
  expired.expiresAt = Date.now() - 1000
  setSession(storage.encryptString(JSON.stringify(expired)).toString('base64'))
  assert.deepEqual(restart().status(), signedOut)
  assert.equal(getSession(), undefined)
  assert.deepEqual(auth.login(credentials), remembered)
  setSession('invalid ciphertext')
  assert.deepEqual(restart().status(), signedOut)
  assert.equal(getSession(), undefined)

  assert.deepEqual(auth.login(credentials), remembered)
  raw.prepare('UPDATE users SET password = ? WHERE username = ?').run(hashLocalPassword('changed test password'), 'admin')
  assert.deepEqual(restart().status(), signedOut)
  assert.equal(getSession(), undefined)
})

test('weekday schedules, Manila midnight, RFID inventory, and restored attendance', t => {
  const { open } = fixture(t)
  const app = open(AttendanceDatabase)
  const db = open()
  const schedule = db.prepare(`
    INSERT INTO schedules (title, monday_in, monday_out, tuesday_in, tuesday_out, saturday_in, saturday_out)
    VALUES ('Weekly', '07:30:00', '17:00:00', '09:00:00', '18:00:00', '08:00:00', '12:00:00') RETURNING *
  `).get()
  assert.deepEqual(expectedTimes(schedule, '2026-11-30'), { scheduled: true, timeIn: '07:30:00', timeOut: '17:00:00' })
  assert.deepEqual(expectedTimes(schedule, '2026-12-01'), { scheduled: true, timeIn: '09:00:00', timeOut: '18:00:00' })
  assert.deepEqual(expectedTimes(schedule, '2026-12-05'), { scheduled: true, timeIn: '08:00:00', timeOut: '12:00:00' })
  assert.deepEqual(expectedTimes(schedule, '2026-12-06'), { scheduled: false })
  assert.throws(() => expectedTimes(schedule, '2026-02-30'), /Invalid attendance date/)
  for (const pair of [[null, '17:00:00'], ['07:30:00', null], ['24:00:00', '25:00:00'],
    ['07:30', '17:00:00'], ['17:00:00', '17:00:00'], ['18:00:00', '07:00:00']]) {
    assert.throws(() => db.prepare('INSERT INTO schedules (title, monday_in, monday_out) VALUES (?, ?, ?)').run('Invalid', ...pair), /CHECK/)
  }
  app.saveStudent({ number: '0001', name: 'Casey Sample' })
  app.saveStudent({ number: '0002', name: 'Second Sample' })
  app.saveClass({ subject: 'Laboratory', section: 'A', studentIds: [1, 2] })
  app.assignCard(1, '00af')
  assert.throws(() => app.assignCard(2, '00AF'), /already assigned/)
  db.exec('UPDATE attendees SET schedule_id = 1 WHERE id = 1')
  assert.equal(app.recordDailyTap('00AF', '2026-11-30T16:30:00.000Z').kind, 'recorded')
  assert.equal(app.recordDailyTap('00AF', '2026-11-30T16:31:00.000Z').kind, 'recorded')
  const [tap] = app.report({ ...allDates, from: '2026-12-01', to: '2026-12-01' }).rows
  assert.equal(tap.timeIn, '00:30:00')
  assert.equal(app.report({ ...allDates, to: '2026-11-30' }).rows.length, 0)
  assert.equal(app.recordDailyTap('00AF', '2026-12-01T01:01:00.000Z').message, 'Time out updated')

  db.exec("UPDATE attendances SET is_archived = 1, deleted_at = '2026-12-01T01:00:00.000Z'")
  assert.equal(app.report(allDates).rows.length, 0)
  assert.equal(app.saveDailyAttendance(1, '2026-12-01', '09:01:00', '17:59:59'), tap.id)
  assert.deepEqual(db.prepare('SELECT is_late, is_undertime, is_archived, deleted_at FROM attendances').get(),
    { is_late: 1, is_undertime: 1, is_archived: 0, deleted_at: null })
  assert.match(attendanceCsv(app.report(allDates).rows), /"2026-12-01","9:01 AM","2026-11-30T16:30:00.000Z","5:59 PM"/)
  app.saveDailyAttendance(1, '2026-12-06', '11:00:00', '11:30:00')
  app.saveDailyAttendance(2, '2026-12-01', '11:00:00', '11:30:00')
  assert.equal(db.prepare('SELECT sum(is_late + is_undertime) FROM attendances WHERE id <> 1').pluck().get(), 0)
  app.revokeCard(1)
  assert.equal(db.prepare('SELECT rfid FROM rfids').pluck().get(), '00AF')
  app.assignCard(1, '00AF')
  db.exec('DELETE FROM rfids')
  assert.equal(db.prepare('SELECT rfid FROM attendees WHERE id = 1').pluck().get(), '00AF')
  assert.equal(app.recordDailyTap('00AF', '2026-12-01T01:30:00.000Z').kind, 'unregistered')
})

function seedDesktop(db, duplicate = false) {
  db.exec(`
    PRAGMA user_version = 1;
    PRAGMA journal_mode = WAL;
    CREATE TABLE students (id INTEGER PRIMARY KEY, number TEXT, name TEXT);
    CREATE TABLE classes (id INTEGER PRIMARY KEY, subject TEXT, section TEXT);
    CREATE TABLE class_roster (class_id INTEGER REFERENCES classes(id), student_id INTEGER REFERENCES students(id));
    CREATE TABLE cards (id INTEGER PRIMARY KEY, student_id INTEGER REFERENCES students(id), uid TEXT, assigned_at TEXT, revoked_at TEXT);
    CREATE TABLE sessions (id INTEGER PRIMARY KEY, class_id INTEGER REFERENCES classes(id), subject TEXT, section TEXT, opened_at TEXT, closed_at TEXT);
    CREATE TABLE session_roster (session_id INTEGER REFERENCES sessions(id), student_id INTEGER REFERENCES students(id), number TEXT, name TEXT,
      PRIMARY KEY (session_id, student_id));
    CREATE TABLE attendance (session_id INTEGER, student_id INTEGER, tapped_at TEXT,
      FOREIGN KEY (session_id, student_id) REFERENCES session_roster(session_id, student_id));
    INSERT INTO students VALUES (1, '0001', 'Casey Sample');
    INSERT INTO classes VALUES (1, 'Laboratory', 'A');
    INSERT INTO class_roster VALUES (1, 1);
    INSERT INTO cards VALUES (1, 1, '00AF', '2026-11-30T04:00:00.000Z', NULL);
    INSERT INTO sessions VALUES (1, 1, 'Laboratory', 'A', '2026-11-30T16:00:00.000Z', NULL);
    INSERT INTO session_roster VALUES (1, 1, '0001', 'Casey Sample');
    INSERT INTO attendance VALUES (1, 1, '2026-11-30T16:30:00.000Z');
  `)
  if (duplicate) db.exec(`
    INSERT INTO sessions VALUES (2, 1, 'Laboratory', 'A', '2026-12-01T01:00:00.000Z', '2026-12-01T01:30:00.000Z');
    INSERT INTO session_roster VALUES (2, 1, '0001', 'Casey Sample');
    INSERT INTO attendance VALUES (2, 1, '2026-12-01T01:10:00.000Z');
  `)
}

test('version 1 attendance and historical session metadata survive migration and reopening', t => {
  const { open, backups } = fixture(t)
  const source = open()
  seedDesktop(source)
  const app = open(AttendanceDatabase)
  const attendanceDay = new Date('2026-12-01T02:00:00.000Z')
  assert.equal(app.snapshot(attendanceDay).dailyAttendance.length, 1)
  assert.deepEqual(app.snapshot().students, [{ id: 1, number: '0001', name: 'Casey Sample', uid: '00AF' }])
  assert.deepEqual(app.snapshot().classes[0].studentIds, [1])
  assert.equal(app.report(allDates).rows[0].dateLogged, '2026-12-01')
  assert.equal(source.prepare('SELECT count(*) FROM sessions').pluck().get(), 1)
  assert.equal(backups().length, 1)
  const backup = open(Database, backups()[0])
  assert.equal(backup.pragma('user_version', { simple: true }), 1)
  assert.equal(backup.prepare('SELECT count(*) FROM attendance').pluck().get(), 1)
  const reopened = open(AttendanceDatabase)
  assert.equal(reopened.snapshot(attendanceDay).dailyAttendance.length, 1)
  assert.equal(reopened.report(allDates).rows[0].sessionId, 1)
  assert.equal(backups().length, 1)
})

test('duplicate desktop check-ins stop migration and leave the source and backup intact', t => {
  const { open, backups } = fixture(t)
  const source = open()
  seedDesktop(source, true)
  assert.throws(() => open(AttendanceDatabase), /Duplicate daily attendance.*sessions 1, 2.*Backup:/)
  assert.equal(source.pragma('user_version', { simple: true }), 1)
  assert.ok(!tableNames(source).includes('attendances'))
  assert.equal(source.prepare('SELECT count(*) FROM attendance').pluck().get(), 2)
  assert.equal(open(Database, backups()[0]).prepare('SELECT count(*) FROM attendance').pluck().get(), 2)
})

test('explicit weekday details and legacy image archive flags migrate without discarding source data', t => {
  const { open } = fixture(t)
  const db = open()
  db.exec(`
    CREATE TABLE schedules (id INTEGER PRIMARY KEY, title TEXT);
    CREATE TABLE schedule_details (id INTEGER PRIMARY KEY, schedule_id REFERENCES schedules(id), weekday TEXT, time_in TEXT, time_out TEXT);
    CREATE TABLE attendees (id INTEGER PRIMARY KEY, schedule_id REFERENCES schedules(id), school_id TEXT, fname TEXT, lname TEXT, type INTEGER, suffix INTEGER);
    CREATE TABLE attendances (id INTEGER PRIMARY KEY, attendee_id REFERENCES attendees(id), date_logged TEXT);
    CREATE TABLE images (id INTEGER PRIMARY KEY, attendance_id REFERENCES attendances(id), date_logged TEXT, time TEXT, type TEXT, is_archive INTEGER);
    CREATE TABLE settings (id INTEGER PRIMARY KEY, key TEXT, value TEXT);
    INSERT INTO schedules VALUES (1, 'Regular');
    INSERT INTO schedule_details VALUES (1, 1, 'Monday', '07:30:00', '17:00:00');
    INSERT INTO attendees VALUES (1, 1, '0001', 'Test', 'User', 9, 7);
    INSERT INTO attendances VALUES (1, 1, '2026-11-30');
    INSERT INTO images VALUES (1, 1, '2026-11-30', '07:30:00', 'time_in', 1);
    INSERT INTO settings VALUES (1, 'old-key', 'old-value');
  `)
  initializeDatabase(db)
  assert.equal(db.prepare('SELECT monday_in FROM schedules').pluck().get(), '07:30:00')
  assert.equal(db.prepare('SELECT count(*) FROM schedule_details').pluck().get(), 1)
  assert.deepEqual(db.prepare('SELECT type, suffix FROM attendees').get(), { type: 9, suffix: 7 })
  assert.equal(db.prepare('SELECT is_archived FROM images').pluck().get(), 1)
  assert.equal(db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get('old-key'), 'old-value')
  assert.deepEqual(db.pragma('foreign_key_check'), [])
})

test('multiple legacy periods and duplicate approved-style records roll back the full migration', t => {
  const { open } = fixture(t)
  const db = open()
  db.exec(`
    CREATE TABLE schedules (id INTEGER PRIMARY KEY, title TEXT);
    CREATE TABLE schedule_details (id INTEGER PRIMARY KEY, schedule_id REFERENCES schedules(id), weekday TEXT, time_in TEXT, time_out TEXT);
    INSERT INTO schedules VALUES (1, 'Conflicting schedule');
    INSERT INTO schedule_details VALUES
      (1, 1, 'Monday', '07:30:00', '11:30:00'), (2, 1, 'Mon', '13:00:00', '17:00:00');
  `)
  assert.throws(() => initializeDatabase(db), /multiple periods.*schedule 1, detail 2/)
  assert.deepEqual(tableNames(db), ['schedule_details', 'schedules'])
  db.exec(`
    CREATE TABLE attendances (id INTEGER PRIMARY KEY, attendee_id INTEGER, date_logged TEXT);
    INSERT INTO attendances VALUES (3, 1, '2026-11-30'), (4, 1, '2026-11-30');
  `)
  assert.throws(() => initializeDatabase(db), /Duplicate daily attendance.*IDs 3,4/)
  assert.equal(db.pragma('user_version', { simple: true }), 0)
})
