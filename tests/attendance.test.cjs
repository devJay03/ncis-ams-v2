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
const { filterAttendance, compareAttendanceIds, liveAttendanceSortKeys } = require('../dist-electron/shared/attendance-table')
const { sortTableRows, timeSortKey, weekdaySortKey } = require('../dist-electron/shared/table-sort')
const { defaultTablePageSize, paginateTableRows, tablePageSizes } = require('../dist-electron/shared/table-pagination')
const { formatAttendanceTime, parseAttendanceTime } = require('../dist-electron/shared/attendance-time')
const { cutoffPeriods, cutoffDates } = require('../dist-electron/shared/cutoff-report')
const { renderedHours, weekLabel, weeklyTotals } = require('../dist-electron/shared/ojt-weekly')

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

test('AM/PM time formatting and entry preserve noon, midnight, Manila timezone, and optional seconds', () => {
  assert.equal(formatAttendanceTime('00:00:42'), '12:00 AM')
  assert.equal(formatAttendanceTime('12:00:00'), '12:00 PM')
  assert.equal(formatAttendanceTime('17:05'), '5:05 PM')
  assert.equal(formatAttendanceTime(new Date('2026-11-29T16:00:42Z'), { seconds: true }), '12:00:42 AM')
  assert.equal(formatAttendanceTime(null), 'N/A')
  assert.equal(formatAttendanceTime(null, { fallback: 'Pending' }), 'Pending')
  assert.equal(parseAttendanceTime('12:00 AM'), '00:00:00')
  assert.equal(parseAttendanceTime('12:00 PM'), '12:00:00')
  assert.equal(parseAttendanceTime('5:05:42 pm'), '17:05:42')
  assert.equal(parseAttendanceTime('17:05 PM'), null)
})

test('dashboard counts unique time-ins in the Manila week and isolates simulated attendance', t => {
  const { app, sql } = fixture(t)
  app.saveStudent({ number: '0002', name: 'Time Out Only' })
  app.saveStudent({ number: '0003', name: 'Second Time In' })
  app.saveStudent({ number: '0004', name: 'Inactive Attendee' })
  app.saveStudent({ number: '0005', name: 'Deleted Attendee' })
  sql.exec(`
    UPDATE attendees SET schedule_id = 1 WHERE id = 1;
    UPDATE attendees SET is_active = 0 WHERE id = 4;
    UPDATE attendees SET deleted_at = '2026-12-01T00:00:00Z' WHERE id = 5;
  `)
  app.recordDailyTap('00AF', '2026-11-30T00:00:00Z')
  app.recordDailyTap('00AF', '2026-11-30T09:00:00Z')
  app.recordDailyTap('00AF', '2026-11-30T09:30:00Z')
  app.saveDailyAttendance(2, '2026-11-30', null, '17:00:00')
  app.saveDailyAttendance(3, '2026-11-30', '09:00:00', null)
  app.saveDailyAttendance(3, '2026-12-02', '09:00:00', null)
  sql.exec("UPDATE attendances SET is_archived = 1 WHERE date_logged = '2026-12-02'")
  app.saveDailyAttendance(1, '2026-12-05', '08:00:00', null)
  app.saveDailyAttendance(1, '2026-12-06', '08:00:00', null)
  app.recordDailyTap('00AF', '2026-12-01T02:00:00Z', true)

  const onMonday = app.snapshot(new Date('2026-11-29T16:00:00Z')).dashboard
  assert.equal(onMonday.activeAttendees, 3)
  assert.equal(onMonday.today, 2)
  assert.deepEqual(onMonday.week.map(day => [day.date, day.count]), [
    ['2026-11-30', 2], ['2026-12-01', 0], ['2026-12-02', 0],
    ['2026-12-03', 0], ['2026-12-04', 0], ['2026-12-05', 1],
  ])
  const onSunday = app.snapshot(new Date('2026-12-06T15:59:59Z')).dashboard
  assert.equal(onSunday.today, 1)
  assert.deepEqual(onSunday.week, onMonday.week)
  const nextWeek = app.snapshot(new Date('2026-12-06T16:00:00Z')).dashboard
  assert.equal(nextWeek.today, 0)
  assert.deepEqual(nextWeek.week[0], { date: '2026-12-07', count: 0 })
  const simulated = app.snapshot(new Date('2026-12-01T02:00:00Z'), true).dashboard
  assert.equal(simulated.today, 1)
  assert.deepEqual(simulated.week.map(day => day.count), [0, 1, 0, 0, 0, 0])
  assert.equal(app.snapshot(new Date('9999-12-31T00:00:00Z')).dashboard.today, 0)
})

test('archived attendees retain history and card assignments while scans are blocked until restore', t => {
  const { app, sql, reopen } = fixture(t)
  app.saveStudent({ number: '0002', name: 'Second attendee' })
  app.saveStudent({ number: '0003', name: 'Deleted attendee' })
  sql.exec(`
    UPDATE attendees SET schedule_id = 1 WHERE id = 1;
    UPDATE attendees SET deleted_at = '2026-11-30T00:00:00Z' WHERE id = 3;
  `)
  const first = app.recordDailyTap('00AF', '2026-11-30T00:00:00Z')
  assert.equal(first.kind, 'recorded')
  assert.equal(app.setAttendeeStatus([1, 3, 99], 'Archived'), 1)
  assert.equal(app.setAttendeeStatus([1, 2, 2], 'Archived'), 1)
  const current = reopen()
  const before = current.snapshot(monday)
  const attendanceRows = sql.prepare('SELECT * FROM attendances')
  const savedRows = attendanceRows.all()
  assert.equal(before.dashboard.activeAttendees, 0)
  assert.equal(before.dashboard.today, 0)
  assert.deepEqual(before.attendees.map(row => [row.status, row.uid]), [['Archived', '00AF'], ['Archived', null]])
  for (const [stamp, testScan] of [['2026-11-30T09:00:00Z', false], ['2026-12-01T02:00:00Z', false], ['2026-12-01T02:00:00Z', true]]) {
    const result = current.recordDailyTap('00AF', stamp, testScan)
    assert.equal(result.kind, 'unavailable')
    assert.equal(result.severity, 'error')
    assert.equal(result.name, 'Casey Sample')
    assert.match(result.message, /attendance for this attendee is disabled/i)
  }
  assert.throws(() => current.saveDailyAttendance(1, '2026-12-01', '10:00:00', null), /restore the attendee/i)
  assert.deepEqual(attendanceRows.all(), savedRows)
  assert.deepEqual(before.dailyAttendance, [])
  const filters = { from: '', to: '', subject: '', section: '' }
  assert.deepEqual(current.report(filters).rows, [])
  assert.equal(current.attendeeAttendance({ attendeeId: 1, from: '', to: '' }, false)[0].id, first.attendanceId)
  sql.prepare('UPDATE attendees SET is_active = 0 WHERE id = 1').run()
  sql.prepare("UPDATE attendees SET status = 'Active' WHERE id = 1").run()
  const disabled = current.recordDailyTap('00AF', '2026-11-30T09:00:00Z')
  assert.equal(disabled.severity, 'error')
  assert.equal(disabled.name, 'Casey Sample')
  assert.deepEqual(attendanceRows.all(), savedRows)
  sql.prepare("UPDATE attendees SET status = 'Archived' WHERE id = 1").run()
  assert.equal(current.setAttendeeStatus([1], 'Active'), 1)
  assert.equal(current.setAttendeeStatus([1, 2], 'Active'), 1)
  assert.equal(current.snapshot(monday).dashboard.activeAttendees, 2)
  assert.equal(current.snapshot(monday).dashboard.today, 1)
  assert.equal(current.report(filters).rows.length, 1)
  const resumed = current.recordDailyTap('00AF', '2026-11-30T09:00:00Z')
  assert.equal(resumed.kind, 'recorded')
  assert.equal(resumed.attendanceId, first.attendanceId)
})

test('weekly and cutoff previews and totals exclude archived attendees', t => {
  const { app, sql } = fixture(t)
  const from = '2026-11-30'
  const now = new Date('2026-12-01T20:00:00+08:00')
  const report = type => type === 'OJT' ? app.ojtWeeklyReport(from, now) : app.cutoffAttendanceReport('2026-11-26', type, now)
  const insert = sql.prepare(`INSERT INTO attendees (school_id, fname, lname, attendee_type, schedule_id, created_at)
    VALUES (?, ?, 'Sample', ?, 1, '2026-11-30T00:00:00Z') RETURNING id`).pluck()
  const ids = []
  for (const type of ['OJT', 'Faculty', 'Staff']) {
    const scanned = insert.get(type + '-1', 'Present', type)
    const absent = insert.get(type + '-2', 'Absent', type)
    app.saveDailyAttendance(scanned, from, '08:00:00', '17:00:00')
    ids.push(scanned, absent)
    const before = report(type)
    assert.equal(before.sheets.length, 2)
    assert(weeklyTotals(before.rows).absences > 0)
    app.setAttendeeStatus([scanned, absent], 'Archived')
    const after = report(type)
    assert.deepEqual(after.sheets, [])
    assert.equal(weeklyTotals(after.rows).absences, 0)
    assert.equal(weeklyTotals(after.rows).workedSeconds, 0)
  }
  app.saveCalendarEvent({ name: 'Orientation', type: 'Special Event', startDate: from, endDate: from,
    startTime: '08:00:00', endTime: '09:00:00' })
  const eventDay = new Date('2026-11-30T20:00:00+08:00')
  assert.deepEqual(app.snapshot(eventDay).dashboard.todayEvents, { fullyExcused: 0, required: 0, absent: 0 })
  app.setAttendeeStatus(ids, 'Active')
  assert.equal(app.snapshot(eventDay).dashboard.today, 3)
  assert.equal(app.snapshot(eventDay).dashboard.todayEvents.absent, 3)
  for (const type of ['OJT', 'Faculty', 'Staff']) assert.equal(report(type).sheets.length, 2)
})

test('cutoff periods are inclusive, continuous, and sortable across month and year transitions', () => {
  assert.deepEqual(cutoffPeriods(null, '2026-01-01'), [{ from: '2025-12-26', to: '2026-01-10', status: 'Ongoing' }])
  assert.deepEqual(cutoffPeriods('2024-02-29', '2024-03-25'), [
    { from: '2024-03-11', to: '2024-03-25', status: 'Ongoing' },
    { from: '2024-02-26', to: '2024-03-10', status: 'Completed' },
  ])
  assert.equal(cutoffDates(cutoffPeriods(null, '2024-03-10')[0]).length, 14)
  assert.equal(cutoffDates(cutoffPeriods(null, '2025-03-10')[0]).length, 13)
  const periods = cutoffPeriods('2025-12-25', '2026-01-11')
  assert.deepEqual(periods, [
    { from: '2026-01-11', to: '2026-01-25', status: 'Ongoing' },
    { from: '2025-12-26', to: '2026-01-10', status: 'Completed' },
    { from: '2025-12-11', to: '2025-12-25', status: 'Completed' },
  ])
  assert.deepEqual(sortTableRows(periods, period => period.to, 'ascending'), [...periods].reverse())
  assert.deepEqual(sortTableRows([...periods].reverse(), period => period.from, 'descending'), periods)
  assert.equal(cutoffPeriods('2026-01-11', '2026-01-10').length, 1)
})

test('cutoff reports and export include both endpoints and filter the recorded attendee type', t => {
  const { app, sql } = fixture(t)
  const { lastInsertRowid: staff } = sql.prepare(`
    INSERT INTO attendees (school_id, fname, lname, attendee_type, schedule_id, created_at)
    VALUES ('ST-2', 'Staff', 'Example', 'Staff', 1, '2025-11-20T00:00:00Z')
  `).run()
  sql.exec("UPDATE attendees SET schedule_id = 1, attendee_type = 'Faculty', created_at = '2025-11-20T00:00:00Z' WHERE id = 1")
  const from = '2025-12-26'
  const to = '2026-01-10'
  const lastDay = new Date('2026-01-10T15:59:59Z')
  const nextDay = new Date('2026-01-10T16:00:00Z')
  assert.deepEqual(app.cutoffReportPeriods(lastDay), [{ from, to, status: 'Ongoing' }])
  app.saveDailyAttendance(1, '2025-12-25', '08:00:00', '17:00:00')
  app.saveDailyAttendance(1, from, '08:00:00', '17:00:00')
  app.saveDailyAttendance(staff, to, '09:00:00', '12:00:00')
  app.saveDailyAttendance(staff, '2026-01-11', '08:00:00', '17:00:00')
  app.saveCalendarEvent({ name: 'Cutoff holiday', type: 'Holiday', startDate: '2025-12-29', endDate: '2025-12-29',
    startTime: null, endTime: null })
  assert.equal(app.cutoffReportPeriods(lastDay)[0].status, 'Ongoing')
  assert.equal(app.cutoffReportPeriods(nextDay)[1].status, 'Completed')
  assert.throws(() => app.cutoffAttendanceReport('2026-01-11', 'All', lastDay), /unavailable/)
  assert.throws(() => app.cutoffAttendanceReport('2025-12-29', 'All', nextDay), /unavailable/)
  sql.exec("UPDATE attendees SET attendee_type = 'Staff' WHERE id = 1")
  const all = app.cutoffAttendanceReport(from, 'All', nextDay)
  assert.equal(all.rows.length, 32)
  assert.deepEqual(all.rows.filter(row => row.timeIn).map(row => [row.date, row.attendeeType, row.renderedSeconds]),
    [[from, 'Faculty', 9 * 3600], [to, 'Staff', 3 * 3600]])
  assert.equal(all.rows.find(row => row.date === '2025-12-29' && row.attendeeId === 1).remarks, 'Holiday')
  const faculty = app.cutoffAttendanceReport(from, 'Faculty', nextDay)
  assert.equal(faculty.rows.length, 1)
  assert.equal(faculty.rows[0].date, from)
  assert.equal(app.cutoffAttendanceReport(from, 'Staff', nextDay).rows.some(row => row.attendeeType === 'Faculty'), false)
  const snapshot = app.cutoffReportSnapshot(from, 'Faculty', nextDay)
  assert.deepEqual(snapshot.period, { from, to, status: 'Completed' })
  assert.deepEqual(snapshot.sheets.map(sheet => [sheet.name, sheet.days.map(day => day.attendeeType)]),
    [['Casey Sample', ['Faculty']]])
  assert.equal(snapshot.sheets[0].absences, 0)
})

test('attendee history is read-only, uses inclusive dates, and isolates simulated rows', t => {
  const { app, sql } = fixture(t)
  sql.exec("UPDATE attendees SET schedule_id = 1, attendee_type = 'Staff' WHERE id = 1")
  app.saveStudent({ number: '0002', name: 'Another Attendee' })
  app.saveDailyAttendance(2, '2026-11-30', '08:00:00', null)
  const first = app.recordDailyTap('00AF', '2026-11-30T00:30:00Z')
  app.recordDailyTap('00AF', '2026-12-01T02:00:00Z')
  const simulated = app.recordDailyTap('00AF', '2026-11-30T01:00:00Z', true)
  app.recordDailyTap('00AF', '2026-12-07T00:00:00Z')
  sql.prepare("UPDATE attendances SET is_archived = 1 WHERE date_logged = '2026-12-07'").run()
  const all = { attendeeId: 1, from: '', to: '' }
  const range = { ...all, from: '2026-11-30', to: '2026-12-01' }
  assert.deepEqual(app.attendeeAttendance(range, false).map(row => [row.dateLogged, row.timeOut]), [
    ['2026-12-01', null], ['2026-11-30', null],
  ])
  assert.deepEqual(app.attendeeAttendance({ ...range, to: range.from }, false), [{
    id: first.attendanceId, dateLogged: range.from, timeIn: '08:30:00', timeOut: null, timeInRemark: 'Late', timeOutRemark: null,
  }])
  assert.deepEqual(app.attendeeAttendance(all, true).map(row => row.id), [simulated.attendanceId])
  assert.equal(app.attendeeAttendance(all, false).length, 2)
  assert.deepEqual(app.attendeeAttendance({ ...all, attendeeId: 999 }, false), [])
  assert.equal(sql.prepare('SELECT count(*) FROM attendances').pluck().get(), 5)
})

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
  assert.deepEqual([casey.days[1].timeIn, casey.days[1].timeOut, casey.days[1].renderedSeconds,
    casey.days[1].remarks, casey.days[1].requiredSeconds, casey.days[1].excuse.excusedSeconds],
  [null, null, null, 'Holiday', 0, 32400])
  assert.equal(casey.days[2].remarks, 'Not scheduled')
  assert.equal(completed.sheets.find(sheet => sheet.number === '0006').days[0].remarks, 'Outside OJT roster')
  const missedWeek = reopened.ojtWeeklyReport('2026-11-23', saturday)
  assert.equal(missedWeek.week.status, 'Completed')
  assert.equal(missedWeek.sheets[0].days[0].remarks, 'Absent')
  assert.equal(sql.prepare('SELECT count(*) FROM attendances').pluck().get(), 7)
  sql.exec("UPDATE attendees SET attendee_type = 'Staff' WHERE id = 2")
  assert.equal(reopened.ojtWeeklyReport(from, saturday).sheets.find(sheet => sheet.number === '0002').days[0].renderedSeconds, 31500)
})

test('calendar edits recalculate historical attendance across attendee types without changing saved scans', t => {
  const { app, sql } = fixture(t)
  sql.exec(`
    UPDATE attendees SET schedule_id = 1, attendee_type = 'OJT', created_at = '2026-11-20T00:00:00Z';
    INSERT INTO attendees (school_id, fname, lname, attendee_type, schedule_id, created_at) VALUES
      ('0002', 'Faculty', 'Sample', 'Faculty', 1, '2026-11-20T00:00:00Z'),
      ('0003', 'Staff', 'Sample', 'Staff', 1, '2026-11-20T00:00:00Z'),
      ('0004', 'Officer', 'Sample', 'Officer', 1, '2026-11-20T00:00:00Z');
  `)
  const from = '2026-11-30'
  const to = '2026-12-01'
  const now = new Date('2026-12-05T12:00:00+08:00')
  const cutoff = new Date('2026-11-30T17:00:00+08:00')
  const history = () => app.attendeeAttendance({ attendeeId: 1, from, to }, false, now)
  const report = type => (type === 'OJT' ? app.ojtWeeklyReport(from, now) :
    app.cutoffAttendanceReport('2026-11-26', type, now)).sheets[0]
  app.recordDailyTap('00AF', '2026-11-30T02:15:00.001Z')
  app.recordDailyTap('00AF', '2026-11-30T07:30:00.000Z')
  const before = sql.prepare('SELECT * FROM attendances').all()
  const start = { name: 'Morning assembly', type: 'Special Event', startDate: from, endDate: to,
    startTime: '07:00:00', endTime: '10:00:00' }
  assert.throws(() => app.saveCalendarEvent({ ...start, name: ' ' }), /event name/)
  assert.throws(() => app.saveCalendarEvent({ ...start, endDate: '2026-11-29' }), /end date/)
  assert.throws(() => app.saveCalendarEvent({ ...start, startDate: '2026-11-31' }), /valid/)
  assert.throws(() => app.saveCalendarEvent({ ...start, endTime: null }), /both times/)
  assert.throws(() => app.saveCalendarEvent({ ...start, endTime: '07:00:00' }), /after/)
  app.saveCalendarEvent(start)
  assert.throws(() => app.saveCalendarEvent({ ...start, name: '  MORNING ASSEMBLY  ' }), /identical/)
  const original = app.calendarEvents()[0]
  assert.equal(history()[0].timeInRemark, 'Late', 'one millisecond beyond the adjusted grace period')
  app.saveCalendarEvent({ name: 'Orientation', type: 'Special Event', startDate: from, endDate: to,
    startTime: '09:00:00', endTime: '11:00:00' })
  app.saveCalendarEvent({ name: 'Early closure', type: 'Special Event', startDate: from, endDate: to,
    startTime: '15:30:00', endTime: '23:59:59' })
  const [tuesday, monday] = history()
  assert.equal(monday.timeInRemark, 'On Time')
  assert.equal(monday.timeOutRemark, 'On Time')
  assert.equal(monday.excuse.excusedSeconds, 4.5 * 3600)
  assert.deepEqual(monday.excuse.periods, [{ from: '08:00:00', to: '11:00:00' }, { from: '15:30:00', to: '17:00:00' }])
  assert.equal(tuesday.excuse.requiredSeconds, 4.5 * 3600)
  assert.equal(tuesday.remark, 'Absent')
  assert.equal(tuesday.timeIn, null)
  assert.equal(report('OJT').days[0].renderedSeconds, 18900, 'worked hours use the recorded times')
  assert.equal(report('Faculty').days.find(day => day.date === from).remarks, 'Absent')
  assert.equal(app.snapshot(new Date('2026-11-30T15:29:59+08:00')).dailyAttendance.find(row => row.id === -2).remark,
    'Awaiting attendance')
  assert.equal(app.snapshot(new Date('2026-11-30T15:30:00+08:00')).dailyAttendance.find(row => row.id === -2).remark, 'Absent')
  app.saveCalendarEvent({ ...original, endDate: '2026-12-02', startTime: null, endTime: null, type: 'Holiday' })
  const today = app.snapshot(cutoff)
  assert.equal(today.dashboard.today, 1)
  assert.deepEqual(today.dashboard.todayEvents, { fullyExcused: 4, required: 0, absent: 0 })
  assert.equal(today.dailyAttendance[0].timeInRemark, null)
  assert.equal(today.dailyAttendance[0].timeOutRemark, null)
  assert.match(today.dailyAttendance[0].remark, /Holiday/)
  assert.equal(today.dailyAttendance.find(row => row.id === -4).timeIn, null)
  for (const type of ['OJT', 'Faculty', 'Staff']) {
    assert.equal(report(type).days.find(day => day.date === '2026-12-02').remarks, 'Not scheduled')
    assert.equal(weeklyTotals(report(type).days).requiredDays, 0)
    assert.equal(weeklyTotals(report(type).days).absences, 0)
  }
  assert.equal(app.recordDailyTap('00AF', '2026-12-02T00:00:00Z').kind, 'non-working-day')
  app.deleteCalendarEvent(original.id)
  assert.equal(report('Faculty').days.find(day => day.date === from).remarks, 'Absent')
  for (const event of app.calendarEvents()) app.deleteCalendarEvent(event.id)
  assert.equal(history()[0].timeInRemark, 'Late')
  assert.equal(history()[0].timeOutRemark, 'Undertime')
  assert.equal(weeklyTotals(report('Staff').days).requiredDays, 2)
  assert.equal(weeklyTotals(report('Staff').days).absences, 2)
  assert.deepEqual(sql.prepare('SELECT * FROM attendances').all(), before)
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

test('search and sorting handle leading zeros and pending times', () => {
  const rows = [
    { id: 1, number: '00120', name: 'Charlie', timeIn: '10:00:00', timeOut: '16:00:00' },
    { id: 2, number: '00122', name: 'alice', timeIn: '11:00:00', timeOut: null },
    { id: 3, number: '01001', name: 'Bravo', timeIn: '08:00:00', timeOut: '17:00:00' },
  ]
  const select = (query, field, direction) =>
    sortTableRows(filterAttendance(rows, query), liveAttendanceSortKeys[field], direction, compareAttendanceIds).map(row => row.id)
  assert.deepEqual(select(' 0012 ', 'name', 'ascending'), [2, 1])
  assert.deepEqual(select('ALICE', 'name', 'descending'), [2])
  assert.deepEqual(select('', 'name', 'descending'), [1, 3, 2])
  assert.deepEqual(select('', 'timeIn', 'ascending'), [3, 1, 2])
  assert.deepEqual(select('', 'timeOut', 'descending'), [3, 1, 2])
  assert.deepEqual(select('', 'timeOut', 'ascending'), [1, 3, 2])
})

test('table sort keys handle numeric IDs, calendar weekdays, actual time, and missing values', () => {
  const ids = ['00019', '3', '2', '']
  assert.deepEqual(sortTableRows(ids, value => value, 'ascending'), ['2', '3', '00019', ''])
  assert.deepEqual(sortTableRows(ids, value => value, 'descending'), ['00019', '3', '2', ''])
  assert.deepEqual(ids, ['00019', '3', '2', ''])

  const dates = ['2026-11-28', '2026-11-22', '2026-11-30', '2026-11-26']
  assert.deepEqual(sortTableRows(dates, weekdaySortKey, 'ascending'),
    ['2026-11-30', '2026-11-26', '2026-11-28', '2026-11-22'])
  const times = ['13:00:00', '08:30', null, '08:30:01', '00:00:00']
  assert.deepEqual(sortTableRows(times, timeSortKey, 'ascending'), ['00:00:00', '08:30', '08:30:01', '13:00:00', null])
  assert.deepEqual(sortTableRows(times, timeSortKey, 'descending'), ['13:00:00', '08:30:01', '08:30', '00:00:00', null])
})

test('table pagination supports every size, clamps the last page, and handles no matches', () => {
  const records = Array.from({ length: 61 }, (_, index) => index)
  assert.equal(defaultTablePageSize, '10')
  assert.deepEqual(tablePageSizes, ['10', '20', '50', 'all'])
  for (const size of tablePageSizes) {
    const limit = size === 'all' ? records.length : Number(size)
    const pageCount = Math.ceil(records.length / limit)
    assert.deepEqual(paginateTableRows(records, 1, size), {
      page: 1, pageCount, total: records.length, rows: records.slice(0, limit),
    })
    assert.deepEqual(paginateTableRows(records, 99, size), {
      page: pageCount, pageCount, total: records.length, rows: records.slice((pageCount - 1) * limit),
    })
    assert.deepEqual(paginateTableRows([], 2, size), { page: 1, pageCount: 1, total: 0, rows: [] })
  }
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
