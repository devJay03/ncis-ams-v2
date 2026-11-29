const assert = require('node:assert/strict')
const { realpathSync, statSync } = require('node:fs')
const { isAbsolute, join, relative, resolve, sep } = require('node:path')
const Database = require('better-sqlite3')
const { AttendanceDatabase } = require('../dist-electron/electron/database')
const { expectedTimes } = require('../dist-electron/electron/schedule')
const { schemaVersion } = require('../dist-electron/electron/schema')
const { shiftDate } = require('../dist-electron/shared/attendance-time')
const { weekDates } = require('../dist-electron/shared/ojt-weekly')

const root = join(realpathSync(join(__dirname, '..')), 'build', 'ojt-attendance-test')
const manifestKey = 'ncis.dev.seed.ojt-oct-nov-2026.v1'
const mondays = Array.from({ length: 8 }, (_, week) => shiftDate('2026-10-05', week * 7))
const dates = mondays.flatMap(monday => weekDates(monday))
const startDate = dates[0]
const endDate = dates.at(-1)
const reportNow = new Date('2026-11-28T12:00:00+08:00')
const localInstant = (date, time) => new Date(`${date}T${time}+08:00`).toISOString()
const rosterStart = localInstant(startDate, '00:00:00')
const attendees = [
  ['Alina', 'Villarin'], ['Bastian', 'Ilustre'], ['Celia', 'Mabini'], ['Dario', 'Natividad'], ['Elara', 'Pascual'],
  ['Flora', 'Abellanosa'], ['Galen', 'Balagtas'], ['Hana', 'Calindas'], ['Ivo', 'Dalisay'],
  ['Jessa', 'Escalante'], ['Kian', 'Florendo'], ['Liora', 'Guevarra'], ['Milo', 'Hilario'],
  ['Nerissa', 'Ignacio'], ['Orin', 'Jalandoni'], ['Pia', 'Lazaro'],
  ['Quinn', 'Manaloto'], ['Rina', 'Ocampo'],
  ['Soren', 'Pagdanganan'], ['Tala', 'Roxas'],
].map(([firstName, lastName], index) => ({
  firstName, lastName, number: `QA-OJT-2026-${String(index + 1).padStart(2, '0')}`,
  uid: `F04E43495326${(index + 1).toString(16).padStart(2, '0').toUpperCase()}`,
}))

// Indices into the 40 Manila weekdays. Each list belongs to one attendee in roster order.
const absences = [[1, 22], [7, 34], [13, 29], [17, 37]]
const late = [[2, 19, 31], [6, 24, 39], [12, 27, 35], [4, 16, 33]]
const undertime = [[0, 21, 36], [8, 18, 30], [14, 26, 38]]
const combined = [[3, 17, 28], [10, 23, 37]]
const overtime = [[5, 20, 32], [11, 25, 39]]
const has = (group, index, day) => group[index]?.includes(day) ?? false
const clockTime = seconds => new Date(seconds * 1000).toISOString().slice(11, 19)

function scheduleAndPlan(sql) {
  const schedules = sql.prepare('SELECT * FROM schedules WHERE deleted_at IS NULL').all().filter(schedule =>
    weekDates(startDate).every(date => {
      const { timeIn, timeOut } = expectedTimes(schedule, date)
      return timeIn === '08:00:00' && timeOut === '17:00:00'
    }) && [5, 6].every(day => !expectedTimes(schedule, shiftDate(startDate, day)).scheduled))
  assert.equal(schedules.length, 1, 'The test database must have exactly one active Monday–Friday 08:00–17:00 schedule with weekends off.')
  const holidays = sql.prepare(`SELECT * FROM holidays WHERE is_test = 0 AND start_time IS NULL
    AND start_date <= ? AND end_date >= ?`).all(endDate, startDate)
  const excluded = dates.filter(date => holidays.some(holiday => holiday.start_date <= date && date <= holiday.end_date))
  const firstWorkingDay = dates.findIndex(date => !excluded.includes(date))
  // Keep the same number of exceptions per person when holidays shift available dates.
  function moveExceptions(group) {
    return group.map(days => {
      const selected = []
      for (const day of days) {
        const candidates = dates.map((date, index) => ({ date, index }))
          .filter(({ date, index }) => !excluded.includes(date) && !selected.includes(index))
          .sort((a, b) => Math.abs(a.index - day) - Math.abs(b.index - day))
        assert.ok(candidates.length, 'Too few scheduled days remain for this fixture.')
        selected.push(candidates[0].index)
      }
      return selected
    })
  }
  const [absentDays, lateDays, undertimeDays, combinedDays, overtimeDays] =
    [absences, late, undertime, combined, overtime].map(moveExceptions)
  const plan = attendees.map((attendee, index) => dates.map((date, day) => {
    const holiday = excluded.includes(date)
    const absent = has(absentDays, index - 5, day)
    if (holiday || absent) return { date, expected: holidays.find(event => event.start_date <= date && date <= event.end_date)?.event_type ?? 'Absent' }

    const variation = day * 613 + index * 137 + day * index * 23
    let timeIn = clockTime(8 * 3600 - 12 * 60 + variation % (24 * 60))
    let timeOut = clockTime(17 * 3600 + variation % (13 * 60))
    const both = has(combinedDays, index - 16, day)
    const lateIn = both || has(lateDays, index - 9, day)
    const earlyOut = both || has(undertimeDays, index - 13, day)
    const lateOut = has(overtimeDays, index - 18, day)
    if (lateIn) timeIn = clockTime(8 * 3600 + 16 * 60 + variation % (29 * 60))
    if (earlyOut) timeOut = clockTime(17 * 3600 - 40 * 60 + variation % (37 * 60))
    if (lateOut) timeOut = clockTime(17 * 3600 + 19 * 60 + variation % (42 * 60))

    // The first working day for these attendees covers the exact boundary or one millisecond past it.
    if (index === 0 && day === firstWorkingDay) {
      timeIn = '08:15:00.000'
      timeOut = '17:15:00.000'
    }
    if (index === 1 && day === firstWorkingDay) timeOut = '17:00:00.000'
    if (index === 9 && day === lateDays[0][0]) timeIn = '08:15:00.001'
    if (index === 13 && day === undertimeDays[0][0]) timeOut = '16:59:59.999'
    if (index === 18 && day === overtimeDays[0][0]) timeOut = '17:15:00.001'
    const expected = both ? 'Late · Undertime' : lateIn ? 'Late' : earlyOut ? 'Undertime' : lateOut ? 'Overtime' : 'On Time'
    return { date, expected, inAt: localInstant(date, timeIn), outAt: localInstant(date, timeOut) }
  }))
  return { schedule: schedules[0], holidays, excluded, plan }
}

function populate(sql, app, scheduleId, plan, test) {
  assert.ok(test === true || sql.memory, 'Persistent fixture scans must use Developer Mode isolation.')
  const findCard = sql.prepare('SELECT id, rfid, created_at FROM rfids WHERE upper(trim(rfid)) = ?')
  const findAttendee = sql.prepare('SELECT id, school_id, rfid, created_at FROM attendees WHERE school_id = ?')
  const setStart = sql.prepare('UPDATE attendees SET created_at = ? WHERE id = ?')
  return attendees.map(({ uid, ...person }, index) => {
    assert.equal(findCard.get(uid), undefined, `RFID already in inventory: ${uid}`)
    const result = app.saveAttendee({
      ...person, scheduleId, attendeeType: 'OJT', middleInitial: '', suffix: '', phoneNumber: '', email: '',
      card: { uid },
    })
    assert.equal(result.ok, true, JSON.stringify(result))
    const attendee = findAttendee.get(person.number)
    setStart.run(rosterStart, attendee.id)
    attendee.created_at = rosterStart
    const scans = plan[index].filter(day => day.inAt).map(({ date, inAt, outAt }) => {
      const timeIn = app.recordDailyTap(uid, inAt, test)
      const timeOut = app.recordDailyTap(uid, outAt, test)
      assert.equal(timeIn.kind, 'recorded', JSON.stringify(timeIn))
      assert.equal(timeOut.kind, 'recorded', JSON.stringify(timeOut))
      assert.equal(timeOut.attendanceId, timeIn.attendanceId)
      return { id: timeIn.attendanceId, date, inAt }
    })
    return { attendee, card: findCard.get(uid), scans }
  })
}

function removeSeed(sql, app, manifest) {
  const removeScan = sql.prepare(`DELETE FROM attendances
    WHERE id = ? AND attendee_id = ? AND date_logged = ? AND created_at = ? AND is_test = 1
    AND NOT EXISTS (SELECT 1 FROM images WHERE attendance_id = attendances.id)`)
  const findAttendee = sql.prepare('SELECT id, school_id, rfid, created_at FROM attendees WHERE id = ?')
  const removeCard = sql.prepare(`DELETE FROM rfids WHERE id = @id AND rfid = @rfid AND created_at = @created_at
    AND NOT EXISTS (SELECT 1 FROM attendees WHERE upper(trim(rfid)) = @rfid)`)
  const counts = { attendees: 0, rfids: 0, testAttendance: 0 }
  for (const { attendee, card, scans } of manifest) {
    const currentAttendee = findAttendee.get(attendee.id)
    if (currentAttendee) {
      assert.deepEqual(currentAttendee, attendee, 'Tracked attendee identity has changed; cleanup was rolled back.')
      for (const { id, date, inAt } of scans) counts.testAttendance += removeScan.run(id, attendee.id, date, inAt).changes
      // The app blocks deletion if any attendance or roster references remain.
      app.deleteAttendee(attendee.id)
      counts.attendees++
    }
    counts.rfids += removeCard.run(card).changes
  }
  sql.prepare('DELETE FROM settings WHERE key = ?').run(manifestKey)
  return counts
}

function openTestDatabase(filename) {
  assert.notEqual(process.env.NODE_ENV, 'production', 'This command is for development only.')
  const path = realpathSync(resolve(filename ?? join(root, 'attendance.sqlite3')))
  const relativePath = relative(root, path)
  assert.ok(relativePath && !isAbsolute(relativePath) && !relativePath.split(sep).includes('..') &&
    statSync(path).isFile() && statSync(path).nlink === 1, `Use an existing test database under ${root}.`)
  const sql = new Database(path, { fileMustExist: true, readonly: false })
  if (sql.pragma('user_version', { simple: true }) !== schemaVersion) {
    sql.close()
    throw new Error('Initialize the test database with the current desktop schema first.')
  }
  return sql
}

function run(command, filename) {
  assert.ok(['seed', 'cleanup'].includes(command), 'Usage: node scripts/seed-ojt-attendance.cjs seed|cleanup [test-database]')
  const sql = openTestDatabase(filename)
  const app = new AttendanceDatabase(sql)
  try {
    return sql.transaction(() => {
      const saved = sql.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(manifestKey)
      if (command === 'cleanup') return saved ? removeSeed(sql, app, JSON.parse(saved)) : { message: 'No tracked seed records.' }
      if (saved) return { message: 'Seed already tracked. Use cleanup before reseeding, including after a Dev Mode reset.' }
      const { schedule, excluded, plan } = scheduleAndPlan(sql)
      const manifest = populate(sql, app, schedule.id, plan, true)
      sql.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(manifestKey, JSON.stringify(manifest))
      return { schedule: schedule.title, attendees: manifest.length, rfids: manifest.length, excluded,
        testAttendance: manifest.reduce((total, { scans }) => total + scans.length, 0) }
    }).immediate()
  } finally {
    app.close()
  }
}

if (require.main === module) {
  try {
    console.log(JSON.stringify(run(process.argv[2], process.argv[3]), null, 2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = { openTestDatabase, scheduleAndPlan, populate, mondays, reportNow }
