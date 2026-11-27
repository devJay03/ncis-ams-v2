const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const Database = require('better-sqlite3')
const { AttendanceDatabase } = require('../dist-electron/electron/database')
const { CardReader } = require('../dist-electron/electron/reader')
const { timeInRemark, timeOutRemark } = require('../dist-electron/electron/schedule')
const { scheduleTimeFields } = require('../dist-electron/shared/schedule')
const { attendancePage, attendancePageSize, filterAndSortAttendance } = require('../dist-electron/shared/attendance-table')
const { renderedHours, weekLabel } = require('../dist-electron/shared/ojt-weekly')

const monday = new Date('2026-11-30T09:00:00+08:00')
const mondayTimes = Object.fromEntries(scheduleTimeFields.map(field => [field, null]))
Object.assign(mondayTimes, { monday_in: '08:00:00', monday_out: '17:00:00', tuesday_in: '10:00:00', tuesday_out: '19:00:00' })

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'ncis-attendance-'))
  const filename = join(directory, 'attendance.sqlite3')
  let app = new AttendanceDatabase(filename)
  const sql = new Database(filename)
  t.after(() => {
    sql.close()
    app.close()
    rmSync(directory, { recursive: true, force: true })
  })
  app.saveSchedule({ title: 'Day shift', times: mondayTimes })
  app.saveStudent({ number: '0001', name: 'Casey Sample' })
  app.assignCard(1, '00AF')
  return {
    app, sql,
    reopen() {
      app.close()
      app = new AttendanceDatabase(filename)
      return app
    },
  }
}

test('remarks classify exact boundaries and the first instant beyond the grace period', () => {
  assert.equal(timeInRemark('07:50:00', '08:00:00'), 'On Time')
  assert.equal(timeInRemark('08:15:00', '08:00:00'), 'On Time')
  assert.equal(timeInRemark('08:15:00', '08:00:00', 1), 'Late')
  assert.equal(timeInRemark('08:15:01', '08:00:00'), 'Late')
  assert.equal(timeOutRemark('16:59:59', '17:00:00', 999), 'Undertime')
  assert.equal(timeOutRemark('17:00:00', '17:00:00'), 'On Time')
  assert.equal(timeOutRemark('17:15:00', '17:00:00'), 'On Time')
  assert.equal(timeOutRemark('17:15:00', '17:00:00', 1), 'Overtime')
  assert.equal(timeOutRemark('17:15:01', '17:00:00'), 'Overtime')
  assert.equal(timeOutRemark('23:59:59', '23:55:00'), 'On Time')
})

test('OJT weekly reports use Manila dates, survive reopening, and reflect official scans and corrections', t => {
  const { app, sql, reopen } = fixture(t)
  sql.exec(`
    UPDATE attendees SET schedule_id = 1, attendee_type = 'OJT', created_at = '2026-11-20T00:00:00Z';
    INSERT INTO attendees (school_id, fname, lname, attendee_type, schedule_id, created_at) VALUES
      ('0002', 'Ana', 'Santos', 'OJT', 1, '2026-11-20T00:00:00Z'),
      ('0003', 'Zoe', 'Reyes', 'OJT', 1, '2026-11-20T00:00:00Z'),
      ('0004', 'Bert', 'Cruz', 'OJT', 1, '2026-11-20T00:00:00Z'),
      ('0005', 'Lee', 'Cruz', 'Staff', 1, '2026-11-20T00:00:00Z'),
      ('0006', 'Luz', 'Peña', 'OJT', 1, '2026-12-03T16:00:00Z');
    INSERT INTO holidays (name, start_date, end_date, is_ojts)
      VALUES ('OJT holiday', '2026-12-01', '2026-12-01', 1);
  `)
  const from = '2026-11-30'
  const start = '2026-11-30T00:15:00.001Z'
  const first = app.recordDailyTap('00AF', start)
  app.recordDailyTap('00AF', '2026-11-30T08:59:59.000Z')
  app.recordDailyTap('00AF', '2026-11-30T09:15:00.001Z')
  app.recordDailyTap('00AF', '2026-12-01T02:00:00.000Z', true)
  app.saveDailyAttendance(2, from, '08:15:00', '17:00:00')
  app.saveDailyAttendance(3, from, '08:00:00', null)
  app.saveDailyAttendance(4, from, null, '17:00:00')
  app.saveDailyAttendance(5, from, '07:30:00', '17:00:00')
  app.saveDailyAttendance(2, '2026-12-05', '08:00:00', '17:00:00')
  const during = app.ojtWeeklyReport(from, new Date('2026-12-01T07:00:00Z'))
  assert.equal(during.week.status, 'Ongoing')
  assert.deepEqual(during.rows.filter(row => row.date === from).map(row => [row.number, row.remarks, row.renderedSeconds]), [
    ['0003', 'Missing Time Out', null],
    ['0002', 'On Time', 31500],
    ['0001', 'Late · Overtime', 32400],
    ['0004', 'Missing Time In', null],
  ])
  assert.equal(during.sheets.length, 4)
  assert.equal(during.sheets[0].days[1].remarks, 'Holiday')
  assert.equal(during.sheets[0].days[2].remarks, 'Future date')
  assert.equal(during.sheets[0].days[2].timeIn, null)
  assert.equal(app.ojtReportWeeks(new Date('2026-12-04T15:59:59.999Z'))[0].status, 'Ongoing')
  const saturday = new Date('2026-12-04T16:00:00.000Z')
  assert.equal(app.ojtReportWeeks(saturday)[0].status, 'Completed')
  assert.equal(weekLabel(app.ojtReportWeeks(saturday)[1]), 'November 23–27, 2026')
  assert.equal(app.ojtReportWeeks(new Date('2026-12-06T16:00:00Z'))[0].from, '2026-12-07')
  assert.throws(() => app.ojtWeeklyReport('2026-12-07', saturday), /unavailable/)

  app.saveDailyAttendance(1, from, '08:05:00', '16:30:00')
  sql.prepare('UPDATE attendances SET is_archived = 1 WHERE id = ?').run(first.attendanceId)
  const reopened = reopen()
  const completed = reopened.ojtWeeklyReport(from, saturday)
  const casey = completed.sheets.find(sheet => sheet.number === '0001')
  assert.equal(casey.days[0].remarks, 'Undertime')
  assert.equal(renderedHours(casey.days.reduce((total, day) => total + (day.renderedSeconds ?? 0), 0)), '08:25:00')
  assert.deepEqual(casey.days[1], { date: '2026-12-01', timeIn: null, timeOut: null, renderedSeconds: null, remarks: 'Holiday' })
  assert.equal(casey.days[2].remarks, 'Not scheduled')
  assert.equal(completed.sheets.find(sheet => sheet.number === '0006').days[0].remarks, 'Outside OJT roster')
  const missedWeek = reopened.ojtWeeklyReport('2026-11-23', saturday)
  assert.equal(missedWeek.week.status, 'Completed')
  assert.equal(missedWeek.sheets[0].days[0].remarks, 'Absent')
  assert.equal(sql.prepare('SELECT count(*) FROM attendances').pluck().get(), 7)
  sql.exec("UPDATE attendees SET attendee_type = 'Staff' WHERE id = 2")
  assert.equal(reopened.ojtWeeklyReport(from, saturday).sheets.find(sheet => sheet.number === '0002').days[0].renderedSeconds, 31500)
})

test('daily taps follow the Manila weekday and overwrite time out after reopening while preserving time in', t => {
  const fixtureDb = fixture(t)
  let { app } = fixtureDb
  const { sql } = fixtureDb
  assert.equal(app.recordDailyTap('ABCD', monday.toISOString()).kind, 'unregistered')
  assert.equal(app.recordDailyTap('00AF', monday.toISOString()).kind, 'missing-schedule')
  sql.prepare("UPDATE attendees SET schedule_id = 1, attendee_type = 'Staff' WHERE id = 1").run()
  assert.equal(app.recordDailyTap('00AF', '2026-11-29T15:59:59.000Z').kind, 'non-working-day')
  assert.equal(sql.prepare('SELECT count(*) FROM attendances').pluck().get(), 0)

  const first = app.recordDailyTap('00af', '2026-11-30T00:15:00.001Z')
  assert.equal(first.message, 'Time in recorded')
  const [pending] = app.snapshot(monday).dailyAttendance
  assert.deepEqual(pending, {
    id: first.attendanceId, number: '0001', name: 'Casey Sample', attendeeType: 'Staff',
    scheduleTitle: 'Day shift', scheduledIn: '08:00:00', scheduledOut: '17:00:00',
    timeIn: '08:15:00', timeOut: null, timeInRemark: 'Late', timeOutRemark: null,
  })
  app = fixtureDb.reopen()
  assert.deepEqual(app.snapshot(monday).dailyAttendance, [pending])
  app.saveSchedule({ id: 1, title: 'Revised shift', times: { ...mondayTimes, monday_in: null, monday_out: null } })
  const second = app.recordDailyTap('00AF', '2026-11-30T08:59:59.000Z')
  assert.equal(second.message, 'Time out recorded')
  assert.equal(second.attendanceId, first.attendanceId)
  assert.deepEqual(app.snapshot(monday).dailyAttendance, [{ ...pending, timeOut: '16:59:59', timeOutRemark: 'Undertime' }])
  app = fixtureDb.reopen()
  assert.equal(app.recordDailyTap('00AF', '2026-11-30T09:15:00.000Z').message, 'Time out updated')
  assert.deepEqual(app.snapshot(monday).dailyAttendance, [{ ...pending, timeOut: '17:15:00', timeOutRemark: 'On Time' }])
  assert.equal(app.recordDailyTap('00AF', '2026-11-30T09:15:00.001Z').message, 'Time out updated')
  assert.equal(app.recordDailyTap('00AF', '2026-11-30T09:15:00.000Z').kind, 'unavailable')
  assert.deepEqual(app.snapshot(monday).dailyAttendance, [{ ...pending, timeOut: '17:15:00', timeOutRemark: 'Overtime' }])
  const [report] = app.report({ from: '2026-11-30', to: '2026-11-30', subject: '', section: '' }).rows
  assert.equal(report.tappedAt, '2026-11-30T00:15:00.001Z')
  assert.equal(report.timeOut, '17:15:00')
  assert.equal(sql.prepare('SELECT count(*) FROM attendances').pluck().get(), 1)

  const tuesday = new Date('2026-11-30T16:00:00.000Z')
  assert.equal(app.snapshot(tuesday).attendanceDate, '2026-12-01')
  assert.deepEqual(app.snapshot(tuesday).dailyAttendance, [])
  assert.equal(app.recordDailyTap('00AF', tuesday.toISOString()).kind, 'recorded')
  assert.equal(app.snapshot(tuesday).dailyAttendance[0].timeOut, null)
  assert.equal(app.recordDailyTap('00AF', '2026-12-01T11:15:01.000Z').kind, 'recorded')
  assert.equal(app.snapshot(tuesday).dailyAttendance[0].scheduledIn, '10:00:00')
  assert.equal(app.snapshot(tuesday).dailyAttendance[0].timeOutRemark, 'Overtime')
  assert.deepEqual(app.snapshot(monday).dailyAttendance, [{ ...pending, timeOut: '17:15:00', timeOutRemark: 'Overtime' }])
  assert.equal(sql.prepare('SELECT count(*) FROM attendances').pluck().get(), 2)
})

test('failed attendance context write rolls back the time write', t => {
  const { app, sql } = fixture(t)
  sql.exec(`
    UPDATE attendees SET schedule_id = 1 WHERE id = 1;
    CREATE TRIGGER reject_context BEFORE INSERT ON settings
    WHEN NEW.key GLOB 'ncis.desktop.attendance_context.*' BEGIN
      SELECT RAISE(ABORT, 'failed to write context');
    END;
  `)
  assert.throws(() => app.recordDailyTap('00AF', monday.toISOString()), /failed to write context/)
  assert.deepEqual(app.snapshot(monday).dailyAttendance, [])
  sql.exec('DROP TRIGGER reject_context')
  assert.equal(app.recordDailyTap('00AF', monday.toISOString()).message, 'Time in recorded')
  sql.exec(`
    CREATE TRIGGER reject_context_update BEFORE UPDATE ON settings
    WHEN NEW.key GLOB 'ncis.desktop.attendance_context.*' BEGIN
      SELECT RAISE(ABORT, 'failed to update context');
    END;
  `)
  assert.throws(() => app.recordDailyTap('00AF', '2026-11-30T09:00:00.000Z'), /failed to update context/)
  assert.equal(app.snapshot(monday).dailyAttendance[0].timeOut, null)
})

test('daily scanning can finish a legacy check-in and leaves archived rows intact', t => {
  const fixtureDb = fixture(t)
  const { app, sql } = fixtureDb
  sql.prepare('UPDATE attendees SET schedule_id = 1 WHERE id = 1').run()
  sql.exec(`
    INSERT INTO attendances (attendee_id, date_logged, time_in, is_late) VALUES (1, '2026-11-30', '09:00:00', 1);
    INSERT INTO settings (key, value) VALUES
    ('ncis.desktop.attendance_context.1',
      '{"sessionId":1,"name":"Casey Sample","number":"0001","subject":"Sample subject","section":"Sample section","tappedAt":"2026-11-30T01:00:00.000Z"}');
  `)
  const reopened = fixtureDb.reopen()
  assert.equal(reopened.recordDailyTap('00AF', '2026-11-30T09:00:00.000Z').message, 'Time out recorded')
  const [record] = reopened.report({ from: '', to: '', subject: 'Sample subject', section: 'Sample section' }).rows
  assert.equal(record.sessionId, 1)
  assert.equal(record.timeIn, '09:00:00')
  assert.equal(record.timeOut, '17:00:00')
  sql.prepare('UPDATE attendances SET is_archived = 1').run()
  assert.equal(reopened.recordDailyTap('00AF', '2026-11-30T09:30:00.000Z').kind, 'unavailable')
  assert.deepEqual(reopened.snapshot(monday).dailyAttendance, [])
  assert.equal(sql.prepare('SELECT is_archived FROM attendances').pluck().get(), 1)
})

test('archive preview and restore preserve row IDs, timestamps, image links and remarks', t => {
  const { app, sql } = fixture(t)
  const range = { from: '2024-01-08', to: '2024-01-22' }
  const report = { from: '', to: '', subject: '', section: '' }
  sql.exec('UPDATE attendees SET schedule_id = 1 WHERE id = 1')
  const first = app.recordDailyTap('00AF', '2024-01-08T00:15:00.001Z')
  app.recordDailyTap('00AF', '2024-01-08T09:30:00.000Z')
  sql.prepare("INSERT INTO images (attendance_id, date_logged, time, type) VALUES (?, '2024-01-08', '08:15:00', 'time_in')")
    .run(first.attendanceId)
  const original = sql.prepare('SELECT * FROM attendances WHERE id = ?').get(first.attendanceId)
  const preview = app.previewArchive(range)
  assert.equal(preview.count, 1)
  assert.equal(preview.sample[0].timeInRemark, 'Late')
  app.recordDailyTap('00AF', '2024-01-22T00:00:00.000Z')
  assert.throws(() => app.archiveAttendance(range, preview.token), /changed/)
  assert.equal(app.report(report).rows.length, 2)
  assert.equal(app.archiveAttendance(range, app.previewArchive(range).token), 2)
  assert.equal(app.report(report).rows.length, 0)
  assert.equal(app.snapshot(new Date(first.tappedAt)).dailyAttendance.length, 0)
  assert.equal(app.listArchived({ ...range, search: 'casey', page: 1 }).count, 2)
  const archived = app.listArchived({ from: '2024-01-08', to: '2024-01-08', search: '0001', page: 1 })
  assert.equal(archived.rows[0].id, first.attendanceId)
  assert.equal(archived.rows[0].timeOutRemark, 'Overtime')
  assert.equal(app.recordDailyTap('00AF', '2024-01-08T10:00:00.000Z').kind, 'unavailable')
  app.restoreAttendance(first.attendanceId)
  assert.throws(() => app.restoreAttendance(first.attendanceId), /no longer/)
  assert.deepEqual(sql.prepare('SELECT * FROM attendances WHERE id = ?').get(first.attendanceId), original)
  assert.equal(sql.prepare('SELECT attendance_id FROM images').pluck().get(), first.attendanceId)
  assert.equal(app.report(report).rows.length, 1)
})

test('simulated taps use the same weekday, grace and timeout rules in a separate daily record', t => {
  const { app, sql } = fixture(t)
  sql.exec('UPDATE attendees SET schedule_id = 1 WHERE id = 1')
  const official = app.recordDailyTap('00AF', '2026-11-30T00:00:00.000Z')
  const simulated = app.recordDailyTap('00AF', '2026-11-30T00:15:00.001Z', true)
  assert.notEqual(official.attendanceId, simulated.attendanceId)
  assert.equal(app.recordDailyTap('00AF', '2026-11-30T08:59:59.000Z', true).message, 'Time out recorded')
  assert.equal(app.snapshot(monday, true).dailyAttendance[0].timeOutRemark, 'Undertime')
  assert.equal(app.recordDailyTap('00AF', '2026-11-30T09:15:00.001Z', true).message, 'Time out updated')
  const [testRow] = app.snapshot(monday, true).dailyAttendance
  assert.equal(testRow.timeInRemark, 'Late')
  assert.equal(testRow.timeOutRemark, 'Overtime')
  assert.equal(app.snapshot(monday).dailyAttendance[0].timeOut, null)
  const rows = app.report({ from: '', to: '', subject: '', section: '' }).rows
  assert.deepEqual(rows.map(row => row.id), [official.attendanceId])
  assert.deepEqual(sql.prepare('SELECT created_at, updated_at, is_test FROM attendances WHERE id = ?').get(simulated.attendanceId),
    { created_at: simulated.tappedAt, updated_at: '2026-11-30T09:15:00.001Z', is_test: 1 })
})

test('developer cleanup rolls back together and preserves every genuine row on overlapping dates', t => {
  const { app, sql } = fixture(t)
  sql.exec('UPDATE attendees SET schedule_id = 1 WHERE id = 1')
  const stamp = '2026-11-30T00:00:00.000Z'
  const genuine = app.recordDailyTap('00AF', stamp)
  const testScan = app.recordDailyTap('00AF', stamp, true)
  app.recordDailyTap('00AF', '2026-11-30T09:16:00.000Z', true)
  const otherTest = app.recordDailyTap('00AF', '2026-12-01T02:00:00.000Z', true)
  sql.prepare('UPDATE attendances SET is_archived = 1 WHERE id = ?').run(otherTest.attendanceId)
  const image = sql.prepare("INSERT INTO images (attendance_id, date_logged, time, type) VALUES (?, '2026-11-30', '08:00:00', 'time_in')")
  image.run(genuine.attendanceId)
  image.run(testScan.attendanceId)
  const original = sql.prepare('SELECT * FROM attendances WHERE id = ?').get(genuine.attendanceId)
  const settingsBefore = sql.prepare("SELECT key, value FROM settings WHERE key LIKE 'ncis.desktop.attendance_context.%' ORDER BY key").all()
  sql.exec(`CREATE TRIGGER fail_cleanup BEFORE DELETE ON attendances WHEN OLD.id = ${otherTest.attendanceId}
    BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;`)
  assert.throws(() => app.clearTestAttendance(), /fixture failure/)
  assert.equal(sql.prepare('SELECT count(*) FROM attendances').pluck().get(), 3)
  assert.equal(sql.prepare('SELECT count(*) FROM images').pluck().get(), 2)
  assert.deepEqual(sql.prepare("SELECT key, value FROM settings WHERE key LIKE 'ncis.desktop.attendance_context.%' ORDER BY key").all(), settingsBefore)
  sql.exec('DROP TRIGGER fail_cleanup;')
  assert.equal(app.clearTestAttendance(), 2)
  assert.deepEqual(sql.prepare('SELECT * FROM attendances').all(), [original])
  assert.deepEqual(sql.prepare('SELECT attendance_id FROM images').pluck().all(), [genuine.attendanceId])
  assert.deepEqual(sql.prepare("SELECT key, value FROM settings WHERE key LIKE 'ncis.desktop.attendance_context.%'").all(), [settingsBefore[0]])
})

test('search, sorting and page selection handle leading zeros, pending times and resize', () => {
  const rows = [
    { id: 1, number: '00120', name: 'Charlie', timeIn: '10:00:00', timeOut: '16:00:00' },
    { id: 2, number: '00122', name: 'alice', timeIn: '11:00:00', timeOut: null },
    { id: 3, number: '01001', name: 'Bravo', timeIn: '08:00:00', timeOut: '17:00:00' },
  ]
  const select = (query, field, direction) => filterAndSortAttendance(rows, query, { field, direction }).map(row => row.id)
  assert.deepEqual(select(' 0012 ', 'name', 'ascending'), [2, 1])
  assert.deepEqual(select('ALICE', 'name', 'descending'), [2])
  assert.deepEqual(select('', 'name', 'descending'), [1, 3, 2])
  assert.deepEqual(select('', 'timeIn', 'ascending'), [3, 1, 2])
  assert.deepEqual(select('', 'timeOut', 'descending'), [3, 1, 2])
  assert.deepEqual(select('', 'timeOut', 'ascending'), [1, 3, 2])
  assert.equal(attendancePageSize(479, 32), 10)
  assert.equal(attendancePageSize(480, 32), 15)
  assert.equal(attendancePageSize(639, 32), 15)
  assert.equal(attendancePageSize(640, 32), 20)
  const records = Array.from({ length: 31 }, (_, index) => index)
  assert.deepEqual(attendancePage(records, 3, 10), { page: 3, pageCount: 4, start: 30, rows: [30] })
  assert.deepEqual(attendancePage(records, 3, 15), { page: 2, pageCount: 3, start: 30, rows: [30] })
  assert.deepEqual(attendancePage([], 2, 20), { page: 0, pageCount: 1, start: 0, rows: [] })
})

test('reader suppresses repeated presentations, discards in-flight reads on disconnect and resumes after removal', async t => {
  const { app, sql } = fixture(t)
  sql.prepare('UPDATE attendees SET schedule_id = 1 WHERE id = 1').run()
  const statuses = []
  const results = []
  const taps = ['2026-11-30T00:00:00.000Z', '2026-11-30T05:00:00.000Z', '2026-11-30T09:00:00.000Z']
  const reader = new CardReader(status => statuses.push(status.state), () => {
    const tappedAt = taps.shift()
    return uid => results.push(app.recordDailyTap(uid, tappedAt))
  })
  t.after(() => reader.close())
  const empty = 1
  const present = 2
  const context = new EventEmitter()
  const response = Buffer.from('00AF9000', 'hex')
  const connect = () => {
    const device = new EventEmitter()
    device.reader = Object.assign(new EventEmitter(), {
      name: 'ACS ACR122U', SCARD_STATE_EMPTY: empty, SCARD_STATE_PRESENT: present,
      SCARD_STATE_IGNORE: 4, SCARD_STATE_UNKNOWN: 8, SCARD_STATE_UNAVAILABLE: 16, SCARD_STATE_EXCLUSIVE: 32,
    })
    device.transmit = async () => response
    reader.watch(context, device)
    reader.watch(context, device)
    assert.equal(device.listenerCount('card'), 1)
    assert.equal(device.reader.listenerCount('status'), 1)
    return device
  }
  const report = (device, state) => device.reader.emit('status', { state })
  const flush = () => new Promise(resolve => setImmediate(resolve))
  const device = connect()
  report(device, empty)
  device.emit('card')
  device.emit('card')
  await flush()
  assert.deepEqual(results.map(result => result.message), ['Time in recorded'])

  let completeRead
  device.transmit = () => new Promise(resolve => { completeRead = resolve })
  report(device, empty)
  device.emit('card')
  device.emit('end')
  assert.equal(device.listenerCount('card'), 0)
  assert.equal(device.reader.listenerCount('status'), 0)
  completeRead(response)

  const reconnected = connect()
  report(reconnected, present)
  reconnected.emit('card')
  await flush()
  assert.equal(results.length, 1)
  assert.equal(app.snapshot(monday).dailyAttendance[0].timeOut, null)
  report(reconnected, empty)
  reconnected.emit('card')
  reconnected.emit('card')
  await flush()
  assert.deepEqual(statuses, ['ready', 'missing', 'ready'])
  assert.deepEqual(results.map(result => result.message), ['Time in recorded', 'Time out recorded'])
  assert.equal(app.snapshot(monday).dailyAttendance[0].timeOut, '17:00:00')
})
