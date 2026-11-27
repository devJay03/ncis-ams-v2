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
