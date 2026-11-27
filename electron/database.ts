import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { attendanceClock } from '../shared/attendance-time'
import type { OjtReportSnapshot, OjtWeeklyReport } from '../shared/ojt-weekly'
import { duplicateAttendeeCard, duplicateAttendeeNumber, invalidAttendeeSchedule, missingAttendeeCard, validCardUid,
  validateAttendeeFields, type AttendeeInput, type AttendeeRow, type AttendeeSaveResult, type AttendeeType } from '../shared/attendee'
import type { ClassGroup, DailyAttendance, RecordRow, Report, ReportFilters, ScanResult, Student } from '../shared/attendance'
import { passwordChangeError, type ArchivedAttendance, type ArchivePage, type ArchivePreview, type ArchiveQuery,
  type DateRange, type PasswordChange } from '../shared/settings'
import { dailyRangeError, dayLabel, scheduleDays, scheduleTimeFields, type ScheduleInput, type ScheduleRow, type ScheduleTimes } from '../shared/schedule'
import { initializeDatabase, normalizeRfid } from './migration'
import { dailyTime, expectedTimes, timeInRemark, timeOutRemark } from './schedule'
import { buildOjtReport, ojtWeek, ojtWeeks, type OjtRosterEntry, type OjtScan } from './ojt-weekly'
import { IssuedOjtReports } from './issued-ojt-reports'
import { hashLocalPassword, matchesLocalPassword } from './password'
import { exportSqlBackup, restoreSqlBackup } from './sql-backup'
import { attendanceContextPrefix, readSessionState, saveDailyAttendanceContext, saveSessionState,
  type DailyAttendanceContext } from './session-state'

const attendeeName = "trim(a.fname || ' ' || coalesce(a.middle_initial || '. ', '') || a.lname || coalesce(' ' || a.name_suffix, ''))"
const historicalAttendeeName = "CASE WHEN a.mname IS NULL THEN " + attendeeName +
  " ELSE trim(a.fname || ' ' || a.mname || ' ' || a.lname) END"
const sessionId = "json_extract(c.value, '$.sessionId')"
const attendanceSource = `
  FROM attendances t
  JOIN attendees a ON a.id = t.attendee_id
  LEFT JOIN settings c ON c.key = '${attendanceContextPrefix}' || t.id
`
const visibleAttendance = 't.is_archived = 0 AND t.deleted_at IS NULL'
const archivedAttendance = 't.is_archived = 1 AND t.deleted_at IS NULL'
const officialOjtAttendance = "t.is_test = 0 AND t.deleted_at IS NULL AND coalesce(json_extract(c.value, '$.attendeeType'), a.attendee_type) = 'OJT'"
const dateRangeFilter = "(@from = '' OR t.date_logged >= @from) AND (@to = '' OR t.date_logged <= @to)"
const attendanceRows = `
  SELECT t.id, ${sessionId} AS sessionId, coalesce(json_extract(c.value, '$.subject'), '') AS subject,
    coalesce(json_extract(c.value, '$.section'), '') AS section, t.date_logged AS dateLogged,
    t.time_in AS timeIn, t.time_out AS timeOut, json_extract(c.value, '$.tappedAt') AS tappedAt,
    coalesce(json_extract(c.value, '$.number'), a.school_id) AS number,
    coalesce(json_extract(c.value, '$.name'), ${historicalAttendeeName}) AS name
  ${attendanceSource}
`
const attendanceOrder = "ORDER BY t.date_logged DESC, coalesce(t.time_in, t.time_out) DESC, t.id DESC"
const dailyAttendanceFields = `
  t.id, t.time_in AS timeIn, t.time_out AS timeOut,
  coalesce(json_extract(c.value, '$.number'), a.school_id) AS number,
  coalesce(json_extract(c.value, '$.name'), ${historicalAttendeeName}) AS name,
  coalesce(json_extract(c.value, '$.attendeeType'), a.attendee_type) AS attendeeType,
  json_extract(c.value, '$.scheduleTitle') AS scheduleTitle,
  json_extract(c.value, '$.scheduledIn') AS scheduledIn,
  json_extract(c.value, '$.scheduledOut') AS scheduledOut,
  coalesce(json_extract(c.value, '$.timeInRemark'), CASE WHEN t.time_in IS NOT NULL AND t.is_late = 1 THEN 'Late' END) AS timeInRemark,
  coalesce(json_extract(c.value, '$.timeOutRemark'), CASE WHEN t.time_out IS NOT NULL AND t.is_undertime = 1 THEN 'Undertime' END) AS timeOutRemark
`
const archiveFields = `${dailyAttendanceFields}, t.date_logged AS dateLogged, t.is_test AS isTest`
const archivePageSize = 15
type ArchiveRow = Omit<ArchivedAttendance, 'isTest'> & { isTest: 0 | 1 }
const asArchivedAttendance = (row: ArchiveRow): ArchivedAttendance => ({ ...row, isTest: Boolean(row.isTest) })

export const rememberedSessionKey = 'ncis.desktop.remembered_session'

export { hashLocalPassword } from './password'

type StoredAttendance = { timeIn: string | null; timeOut: string | null; archived: number; deletedAt: string | null }

export class AttendanceDatabase {
  private readonly db: Database.Database
  readonly issuedOjtReports: IssuedOjtReports

  constructor(filename: string) {
    this.db = new Database(filename)
    this.issuedOjtReports = new IssuedOjtReports(this.db)
    try {
      initializeDatabase(this.db)
      this.seedDefaultAdmin()
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  close() {
    this.db.close()
  }

  clearTestAttendance() {
    return this.db.transaction(() => this.db.prepare('DELETE FROM attendances WHERE is_test = 1').run().changes).immediate()
  }

  exportSqlBackup() {
    return this.db.transaction(() => exportSqlBackup(this.db))()
  }

  restoreSqlBackup(stage: Database.Database, recoveryFile: string) {
    restoreSqlBackup(this.db, stage, recoveryFile)
  }

  private seedDefaultAdmin() {
    const username = 'admin'
    if (this.db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) return
    this.db.prepare(`
      INSERT INTO users (name, username, password, role)
      VALUES (?, ?, ?, 'admin') ON CONFLICT (username) DO NOTHING
    `).run('Administrator', username, hashLocalPassword('admin'))
  }

  verifyLocalUser(username: string, password: string) {
    const user = this.db.prepare('SELECT id, name, username, role, password FROM users WHERE username = ? AND is_active = 1')
      .get(username.trim()) as { id: number; name: string; username: string; role: 'admin' | 'operator'; password: string } | undefined
    if (!matchesLocalPassword(password, user?.password) || !user) return null
    const { id, name, role } = user
    return { id, name, username: user.username, role }
  }

  adminCredentialVersion(userId: number) {
    const hash = this.db.prepare("SELECT password FROM users WHERE id = ? AND role = 'admin' AND is_active = 1")
      .pluck().get(userId) as string | undefined
    return hash === undefined ? null : createHash('sha256').update(hash).digest('hex')
  }

  changeAdminPassword(userId: number, input: PasswordChange) {
    const error = passwordChangeError(input)
    if (error) throw new Error(error)
    return this.db.transaction(() => {
      const previous = this.db.prepare("SELECT password FROM users WHERE id = ? AND role = 'admin' AND is_active = 1")
        .pluck().get(userId) as string | undefined
      if (!matchesLocalPassword(input.currentPassword, previous)) throw new Error('The current password is incorrect.')
      const hash = hashLocalPassword(input.newPassword)
      this.db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hash, userId)
      this.writeRememberedSession(null)
      return createHash('sha256').update(hash).digest('hex')
    }).immediate()
  }

  readRememberedSession() {
    return this.db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(rememberedSessionKey) as string | undefined
  }

  writeRememberedSession(value: string | null) {
    if (value === null) {
      this.db.prepare('DELETE FROM settings WHERE key = ?').run(rememberedSessionKey)
    } else {
      this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
        .run(rememberedSessionKey, value)
    }
  }

  snapshot(now = new Date(), test = false) {
    const attendees = this.db.prepare(`
      SELECT a.id, a.school_id AS number, a.fname AS firstName, coalesce(a.middle_initial, '') AS middleInitial,
        a.lname AS lastName, coalesce(a.name_suffix, '') AS suffix, a.attendee_type AS attendeeType,
        coalesce(a.phone_number, '') AS phoneNumber, coalesce(a.email_address, '') AS email,
        ${attendeeName} AS name, a.rfid AS uid, a.schedule_id AS scheduleId
      FROM attendees a WHERE a.deleted_at IS NULL ORDER BY name COLLATE NOCASE, number
    `).all() as AttendeeRow[]
    const students: Student[] = attendees.map(({ id, number, name, uid }) => ({ id, number, name, uid }))
    const state = readSessionState(this.db)
    const classes = state.classes.sort((a, b) => a.subject.localeCompare(b.subject) || a.section.localeCompare(b.section))
    const schedules = this.db.prepare(`
      SELECT id, title, ${scheduleTimeFields.join(', ')} FROM schedules
      WHERE deleted_at IS NULL ORDER BY title COLLATE NOCASE, id
    `).all() as ScheduleRow[]
    const { date: attendanceDate } = attendanceClock(now)
    const dailyAttendance = this.db.prepare(`SELECT ${dailyAttendanceFields}
      ${attendanceSource} WHERE ${visibleAttendance} AND t.date_logged = ? AND t.is_test = ?
      ORDER BY coalesce(t.time_out, t.time_in) DESC,
        coalesce(json_extract(c.value, '$.lastScanAt'), json_extract(c.value, '$.tappedAt')) DESC, t.id DESC
    `).all(attendanceDate, Number(test)) as DailyAttendance[]
    const latest = dailyAttendance.find(row => row.timeIn || row.timeOut)
    return { students, attendees, classes, schedules, attendanceDate, dailyAttendance, latestAttendanceId: latest?.id ?? null }
  }

  saveSchedule({ id, title, times }: ScheduleInput) {
    if (!title.trim()) throw new Error('Enter a schedule title.')
    for (const day of scheduleDays) {
      const error = dailyRangeError(times[`${day}_in`], times[`${day}_out`])
      if (error) throw new Error(`${dayLabel(day)}. ${error}`)
    }

    this.db.transaction(() => {
      const duplicate = this.db.prepare('SELECT deleted_at FROM schedules WHERE title = ? AND id IS NOT ?')
        .get(title, id ?? null) as { deleted_at: string | null } | undefined
      if (duplicate) {
        throw new Error(duplicate.deleted_at === null
          ? 'A schedule with that title already exists.' : 'That title belongs to a deleted schedule. Choose another title.')
      }
      const values = scheduleTimeFields.map(field => times[field])
      if (id === undefined) {
        this.db.prepare(`
          INSERT INTO schedules (title, ${scheduleTimeFields.join(', ')})
          VALUES (?, ${scheduleTimeFields.map(() => '?').join(', ')})
        `).run(title, ...values)
        return
      }
      const result = this.db.prepare(`
        UPDATE schedules SET title = ?, ${scheduleTimeFields.map(field => `${field} = ?`).join(', ')}
        WHERE id = ? AND deleted_at IS NULL
      `).run(title, ...values, id)
      if (!result.changes) throw new Error('Schedule was not found.')
    }).immediate()
  }

  deleteSchedule(id: number) {
    this.db.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM attendees WHERE schedule_id = ? LIMIT 1').get(id)) {
        throw new Error('This schedule is assigned to attendees and cannot be deleted.')
      }
      const result = this.db.prepare(`
        UPDATE schedules SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND deleted_at IS NULL
      `).run(id)
      if (!result.changes) throw new Error('Schedule was not found.')
    }).immediate()
  }

  registrationUid(uid: string | null, attendeeId?: number): { uid: string; error: null } | { uid: null; error: string } {
    const normalized = normalizeRfid(uid ?? '')
    if (!validCardUid.test(normalized)) {
      return { uid: null, error: 'Card UID could not be read. Remove the card and tap again.' }
    }
    const owner = this.db.prepare('SELECT 1 FROM attendees WHERE upper(trim(rfid)) = ? AND id IS NOT ?')
      .get(normalized, attendeeId ?? null)
    return owner ? { uid: null, error: duplicateAttendeeCard } : { uid: normalized, error: null }
  }

  saveAttendee(input: AttendeeInput): AttendeeSaveResult {
    const { id, card, scheduleId } = input
    const errors = validateAttendeeFields(input)
    if (id === undefined && !card) errors.uid = missingAttendeeCard
    if (Object.keys(errors).length) return { ok: false, errors }

    const number = input.number.trim()
    const values = {
      number, firstName: input.firstName.trim(), middleInitial: input.middleInitial.trim().replace(/\.$/, '') || null,
      lastName: input.lastName.trim(), suffix: input.suffix.trim() || null, scheduleId, attendeeType: input.attendeeType,
      phoneNumber: input.phoneNumber.trim() || null, email: input.email.trim() || null,
    }
    try {
      return this.db.transaction((): AttendeeSaveResult => {
        const current = id === undefined ? undefined : this.db.prepare('SELECT rfid FROM attendees WHERE id = ? AND deleted_at IS NULL')
          .get(id) as { rfid: string | null } | undefined
        if (id !== undefined && !current) throw new Error('Attendee was not found.')
        if (!this.db.prepare('SELECT 1 FROM schedules WHERE id = ? AND deleted_at IS NULL').get(scheduleId)) {
          errors.scheduleId = invalidAttendeeSchedule
        }
        if (this.db.prepare('SELECT 1 FROM attendees WHERE school_id = ? AND id IS NOT ?').get(number, id ?? null)) {
          errors.number = duplicateAttendeeNumber
        }
        const capture = card && this.registrationUid(card.uid, id)
        if (capture?.error) errors.uid = capture.error
        if (Object.keys(errors).length) return { ok: false, errors }

        const rfid = capture?.uid ?? current?.rfid ?? null
        if (capture?.uid) {
          this.db.prepare('INSERT INTO rfids (rfid) VALUES (?) ON CONFLICT (rfid) DO NOTHING').run(capture.uid)
        }
        if (id === undefined) {
          this.db.prepare(`
            INSERT INTO attendees (school_id, fname, middle_initial, lname, name_suffix, schedule_id, attendee_type, phone_number, email_address, rfid)
            VALUES (@number, @firstName, @middleInitial, @lastName, @suffix, @scheduleId, @attendeeType, @phoneNumber, @email, @rfid)
          `).run({ ...values, rfid })
        } else {
          this.db.prepare(`
            UPDATE attendees SET school_id = @number, fname = @firstName, middle_initial = @middleInitial,
              lname = @lastName, name_suffix = @suffix, schedule_id = @scheduleId, attendee_type = @attendeeType,
              phone_number = @phoneNumber, email_address = @email, rfid = @rfid WHERE id = @id
          `).run({ ...values, rfid, id })
        }
        return { ok: true }
      }).immediate()
    } catch (error) {
      if (error instanceof Database.SqliteError && error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        if (error.message.includes('attendees.school_id')) return { ok: false, errors: { number: duplicateAttendeeNumber } }
        if (error.message.includes('attendees.rfid')) return { ok: false, errors: { uid: duplicateAttendeeCard } }
      }
      throw error
    }
  }

  deleteAttendee(id: number) {
    this.db.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM attendances WHERE attendee_id = ? LIMIT 1').get(id)) {
        throw new Error('This attendee has attendance history and cannot be deleted.')
      }
      const { classes } = readSessionState(this.db)
      if (classes.some(group => group.studentIds.includes(id))) {
        throw new Error('This attendee is on a class roster and cannot be deleted.')
      }
      if (!this.db.prepare('DELETE FROM attendees WHERE id = ? AND deleted_at IS NULL').run(id).changes) {
        throw new Error('Attendee was not found.')
      }
    }).immediate()
  }

  saveStudent({ id, number, name }: { id?: number; number: string; name: string }) {
    this.db.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM attendees WHERE school_id = ? AND id IS NOT ?').get(number, id ?? null)) {
        throw new Error('That student number is already in use.')
      }
      if (id === undefined) {
        this.db.prepare("INSERT INTO attendees (school_id, fname, lname) VALUES (?, ?, '')").run(number, name)
        return
      }
      const current = this.db.prepare(`SELECT ${attendeeName} AS name FROM attendees a WHERE id = ? AND deleted_at IS NULL`)
        .get(id) as { name: string } | undefined
      if (!current) throw new Error('Student was not found.')
      if (current.name === name) this.db.prepare('UPDATE attendees SET school_id = ? WHERE id = ?').run(number, id)
      else this.db.prepare("UPDATE attendees SET school_id = ?, fname = ?, mname = NULL, middle_initial = NULL, name_suffix = NULL, lname = '' WHERE id = ?").run(number, name, id)
    }).immediate()
  }

  saveClass({ id, subject, section, studentIds }: { id?: number; subject: string; section: string; studentIds: number[] }) {
    this.db.transaction(() => {
      const state = readSessionState(this.db)
      const sameLabel = this.db.prepare('SELECT ? = ? COLLATE NOCASE AND ? = ? COLLATE NOCASE').pluck()
      if (state.classes.some(group => group.id !== id && sameLabel.get(group.subject, subject, group.section, section))) {
        throw new Error('A class with that subject and section already exists.')
      }
      const roster = [...new Set(studentIds)].sort((left, right) => left - right)
      for (const studentId of roster) this.assertStudent(studentId)
      if (id === undefined) {
        const nextId = state.classes.reduce((highest, group) => Math.max(highest, group.id), 0) + 1
        state.classes.push({ id: nextId, subject, section, studentIds: roster })
      } else {
        const group = state.classes.find(group => group.id === id)
        if (!group) throw new Error('Class was not found.')
        Object.assign(group, { subject, section, studentIds: roster })
      }
      saveSessionState(this.db, state)
    }).immediate()
  }

  assertStudent(id: number) {
    if (!this.db.prepare('SELECT 1 FROM attendees WHERE id = ? AND deleted_at IS NULL').get(id)) {
      throw new Error('Student was not found.')
    }
  }

  revokeCard(studentId: number) {
    this.db.prepare('UPDATE attendees SET rfid = NULL WHERE id = ? AND deleted_at IS NULL AND rfid IS NOT NULL').run(studentId)
  }

  assignCard(studentId: number, uid: string) {
    const rfid = normalizeRfid(uid)
    if (!/^(?:[0-9A-F]{2})+$/.test(rfid)) throw new Error('The card UID is invalid.')
    this.db.transaction(() => {
      this.assertStudent(studentId)
      const owner = this.db.prepare(`SELECT id, ${attendeeName} AS name FROM attendees a WHERE rfid = ?`)
        .get(rfid) as { id: number; name: string } | undefined
      if (owner && owner.id !== studentId) throw new Error(`That card is already assigned to ${owner.name}.`)
      // Confirming a reader capture enrolls the UID before the assignment is written.
      this.db.prepare('INSERT INTO rfids (rfid) VALUES (?) ON CONFLICT (rfid) DO NOTHING').run(rfid)
      if (owner) return
      this.db.prepare('UPDATE attendees SET rfid = (SELECT rfid FROM rfids WHERE rfid = ?) WHERE id = ?').run(rfid, studentId)
    }).immediate()
  }

  saveDailyAttendance(attendeeId: number, date: string, timeIn: string | null, timeOut: string | null) {
    if ([timeIn, timeOut].some(time => time !== null && !dailyTime.test(time))) throw new Error('Invalid attendance time.')
    return this.db.transaction(() => {
      const attendee = this.db.prepare(`
        SELECT s.*, a.school_id AS number, ${historicalAttendeeName} AS name, a.attendee_type AS attendeeType
        FROM attendees a LEFT JOIN schedules s ON s.id = a.schedule_id AND s.deleted_at IS NULL
        WHERE a.id = ? AND a.deleted_at IS NULL
      `).get(attendeeId) as (ScheduleTimes & { title: string | null } & Pick<DailyAttendance, 'name' | 'number' | 'attendeeType'>) | undefined
      if (!attendee) throw new Error('Student was not found.')
      const expected = expectedTimes(attendee, date)
      const previous = this.db.prepare(`SELECT ${dailyAttendanceFields}
        ${attendanceSource} WHERE t.attendee_id = ? AND t.date_logged = ? AND t.is_test = 0
      `).get(attendeeId, date) as DailyAttendance | undefined
      const late = Number(expected.scheduled && timeIn !== null && timeIn > expected.timeIn)
      const undertime = Number(expected.scheduled && timeOut !== null && timeOut < expected.timeOut)
      const saved = this.db.prepare(`
        INSERT INTO attendances (attendee_id, date_logged, time_in, time_out, is_late, is_undertime)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (attendee_id, date_logged, is_test) DO UPDATE SET
          time_in = excluded.time_in, time_out = excluded.time_out, is_late = excluded.is_late,
          is_undertime = excluded.is_undertime, is_archived = 0, deleted_at = NULL, updated_at = excluded.updated_at
        WHERE attendances.is_archived = 0 OR attendances.deleted_at IS NOT NULL
        RETURNING id
      `).pluck().get(attendeeId, date, timeIn, timeOut, late, undertime) as number | undefined
      if (saved === undefined) throw new Error('Restore the archived attendance before editing it.')
      const scheduledIn = previous?.scheduledIn ?? (expected.scheduled ? expected.timeIn : null)
      const scheduledOut = previous?.scheduledOut ?? (expected.scheduled ? expected.timeOut : null)
      const context = {
        number: previous?.number ?? attendee.number,
        name: previous?.name ?? attendee.name,
        attendeeType: previous?.attendeeType ?? attendee.attendeeType,
        scheduleTitle: previous?.scheduleTitle ?? attendee.title,
        scheduledIn,
        scheduledOut,
        timeInRemark: timeIn && scheduledIn
          ? (previous?.timeIn === timeIn && previous.scheduledIn === scheduledIn ? previous.timeInRemark : null) ??
            timeInRemark(timeIn, scheduledIn) : null,
        timeOutRemark: timeOut && scheduledOut
          ? (previous?.timeOut === timeOut && previous.scheduledOut === scheduledOut ? previous.timeOutRemark : null) ??
            timeOutRemark(timeOut, scheduledOut) : null,
      }
      this.db.prepare(`
        INSERT INTO settings (key, value) VALUES (?, ?)
        ON CONFLICT (key) DO UPDATE SET value = json_patch(settings.value, excluded.value)
      `).run(attendanceContextPrefix + saved, JSON.stringify(context))
      return saved
    }).immediate()
  }

  recordDailyTap(uid: string, tappedAt: string, test = false): ScanResult {
    const rfid = normalizeRfid(uid)
    const base = { uid: rfid, tappedAt }
    return this.db.transaction((): ScanResult => {
      const attendee = this.db.prepare(`
        SELECT a.id, a.school_id AS number, ${historicalAttendeeName} AS name,
          a.attendee_type AS attendeeType, a.schedule_id AS scheduleId
        FROM attendees a JOIN rfids r ON r.rfid = a.rfid
        WHERE a.rfid = ? AND a.deleted_at IS NULL AND a.is_active = 1
      `).get(rfid) as { id: number; number: string; name: string; attendeeType: AttendeeType | null; scheduleId: number | null } | undefined
      if (!attendee) return { ...base, kind: 'unregistered', message: 'Unregistered card' }

      const known = { ...base, name: attendee.name }
      const instant = new Date(tappedAt)
      const { date, time } = attendanceClock(instant)
      const previous = this.db.prepare(`SELECT ${dailyAttendanceFields},
        t.is_archived AS archived, t.deleted_at AS deletedAt,
        json_extract(c.value, '$.lastScanAt') AS lastScanAt
        ${attendanceSource} WHERE t.attendee_id = ? AND t.date_logged = ? AND t.is_test = ?
      `).get(attendee.id, date, Number(test)) as (DailyAttendance & StoredAttendance & { lastScanAt: string | null }) | undefined
      if (previous?.archived || previous?.deletedAt) {
        return { ...known, kind: 'unavailable', message: 'Today’s attendance record is archived or deleted' }
      }
      let scheduledIn = previous?.scheduledIn
      let scheduledOut = previous?.scheduledOut
      let scheduleTitle = previous?.scheduleTitle
      if (!scheduledIn || !scheduledOut) {
        const schedule = this.db.prepare('SELECT * FROM schedules WHERE id = ? AND deleted_at IS NULL')
          .get(attendee.scheduleId) as ScheduleRow | undefined
        if (!schedule) return { ...known, kind: 'missing-schedule', message: 'No assigned schedule' }
        const expected = expectedTimes(schedule, date)
        if (!expected.scheduled) return { ...known, kind: 'non-working-day', message: 'Today is a non-working day on the assigned schedule' }
        scheduledIn = expected.timeIn
        scheduledOut = expected.timeOut
        scheduleTitle = schedule.title
      }

      const checkingOut = Boolean(previous?.timeIn)
      const recordedTime = checkingOut ? previous?.timeOut ?? previous?.timeIn : null
      if (recordedTime && (time < recordedTime || (previous?.lastScanAt && +instant < Date.parse(previous.lastScanAt)))) {
        return { ...known, kind: 'unavailable', message: 'Scan is earlier than the latest saved attendance time' }
      }
      if (!checkingOut && previous?.timeOut && time > previous.timeOut) {
        return { ...known, kind: 'unavailable', message: 'Scan time is after the recorded time out' }
      }
      const timeIn = previous?.timeIn ?? time
      const timeOut = checkingOut ? time : previous?.timeOut ?? null
      const milliseconds = instant.getUTCMilliseconds()
      const context: DailyAttendanceContext = {
        attendeeType: previous?.attendeeType ?? attendee.attendeeType,
        scheduleTitle: scheduleTitle ?? null,
        scheduledIn,
        scheduledOut,
        timeInRemark: previous?.timeIn ? previous.timeInRemark : timeInRemark(time, scheduledIn, milliseconds),
        timeOutRemark: checkingOut ? timeOutRemark(time, scheduledOut, milliseconds) : previous?.timeOutRemark ?? null,
        lastScanAt: tappedAt,
      }
      const late = Number(context.timeInRemark === 'Late')
      const undertime = Number(context.timeOutRemark === 'Undertime')
      let attendanceId: number
      if (previous) {
        attendanceId = previous.id
        if (checkingOut) {
          this.db.prepare('UPDATE attendances SET time_out = ?, is_undertime = ?, updated_at = ? WHERE id = ?')
            .run(timeOut, undertime, tappedAt, attendanceId)
        } else {
          this.db.prepare('UPDATE attendances SET time_in = ?, is_late = ?, updated_at = ? WHERE id = ?')
            .run(timeIn, late, tappedAt, attendanceId)
        }
      } else {
        attendanceId = this.db.prepare(`
          INSERT INTO attendances (attendee_id, date_logged, time_in, is_late, is_test, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id
        `).pluck().get(attendee.id, date, timeIn, late, Number(test), tappedAt, tappedAt) as number
      }
      saveDailyAttendanceContext(this.db, attendanceId, { number: attendee.number, name: attendee.name, tappedAt }, context)
      const message = !checkingOut ? 'Time in recorded' : previous?.timeOut ? 'Time out updated' : 'Time out recorded'
      return { ...known, kind: 'recorded', attendanceId, message }
    }).immediate()
  }

  previewArchive(range: DateRange): ArchivePreview {
    return this.db.transaction(() => this.archiveSelection(range))()
  }

  private archiveSelection(range: DateRange): ArchivePreview {
    expectedTimes(undefined, range.from)
    expectedTimes(undefined, range.to)
    if (range.from > range.to) throw new Error('The end date must be on or after the start date.')
    if (range.to >= attendanceClock(new Date()).date) throw new Error('Choose a date range ending before today in Manila.')
    const hash = createHash('sha256').update(JSON.stringify([range.from, range.to]))
    let count = 0
    const records = this.db.prepare(`
      SELECT cast(t.id AS TEXT) AS id, t.updated_at AS updatedAt FROM attendances t
      WHERE ${visibleAttendance} AND t.date_logged BETWEEN @from AND @to ORDER BY t.id
    `)
    for (const row of records.iterate(range)) {
      hash.update(JSON.stringify(row))
      count++
    }
    const sample = this.db.prepare(`SELECT ${archiveFields} ${attendanceSource}
      WHERE ${visibleAttendance} AND t.date_logged BETWEEN @from AND @to ${attendanceOrder} LIMIT 5
    `).all(range) as ArchiveRow[]
    return { count, token: hash.digest('hex'), sample: sample.map(asArchivedAttendance) }
  }

  archiveAttendance(range: DateRange, token: string) {
    return this.db.transaction(() => {
      const selection = this.archiveSelection(range)
      if (selection.token !== token || !selection.count) throw new Error('The matching records have changed. Preview the date range again.')
      return this.db.prepare(`
        UPDATE attendances AS t SET is_archived = 1 WHERE ${visibleAttendance} AND t.date_logged BETWEEN @from AND @to
      `).run(range).changes
    }).immediate()
  }

  listArchived({ from, to, search, page }: ArchiveQuery): ArchivePage {
    return this.db.transaction(() => {
      const clause = `WHERE ${archivedAttendance} AND ${dateRangeFilter}
        AND (@search = '' OR instr(lower(coalesce(json_extract(c.value, '$.name'), ${historicalAttendeeName})), lower(@search)) > 0
          OR instr(lower(coalesce(json_extract(c.value, '$.number'), a.school_id)), lower(@search)) > 0
          OR cast(t.id AS TEXT) = @search)`
      const params = { from, to, search }
      const count = this.db.prepare(`SELECT count(*) ${attendanceSource} ${clause}`).pluck().get(params) as number
      const pages = Math.max(1, Math.ceil(count / archivePageSize))
      const current = Math.min(page, pages)
      const rows = this.db.prepare(`SELECT ${archiveFields} ${attendanceSource} ${clause}
        ${attendanceOrder} LIMIT @limit OFFSET @offset
      `).all({ ...params, limit: archivePageSize, offset: (current - 1) * archivePageSize }) as ArchiveRow[]
      return { count, page: current, pages, rows: rows.map(asArchivedAttendance) }
    })()
  }

  restoreAttendance(id: number) {
    return this.db.transaction(() => {
      // Flip the flag on the original row. The daily unique key remains reserved while archived.
      if (!this.db.prepare(`UPDATE attendances AS t SET is_archived = 0 WHERE t.id = ? AND ${archivedAttendance}`).run(id).changes) {
        throw new Error('This record is no longer in the archive.')
      }
    }).immediate()
  }

  report(filters: ReportFilters): Report {
    const rows = this.db.prepare(`${attendanceRows} WHERE ${visibleAttendance} AND t.is_test = 0
      AND ${dateRangeFilter}
      AND (@subject = '' OR json_extract(c.value, '$.subject') = @subject COLLATE NOCASE)
      AND (@section = '' OR json_extract(c.value, '$.section') = @section COLLATE NOCASE)
      ${attendanceOrder}
    `).all(filters) as RecordRow[]
    const labels = this.db.prepare(`
      SELECT DISTINCT json_extract(c.value, '$.subject') AS subject, json_extract(c.value, '$.section') AS section
      ${attendanceSource} WHERE ${visibleAttendance} AND t.is_test = 0 AND c.id IS NOT NULL
    `).all() as Pick<ClassGroup, 'subject' | 'section'>[]
    const { classes } = readSessionState(this.db)
    const groups = [...classes, ...labels]
    const distinct = (field: 'subject' | 'section') => [...new Map(groups.filter(group => group[field])
      .map(group => [group[field].toLowerCase(), group[field]])).values()]
      .sort((left, right) => left.localeCompare(right))
    return { rows, subjects: distinct('subject'), sections: distinct('section') }
  }

  ojtReportWeeks(now = new Date()) {
    const { date } = attendanceClock(now)
    const first = this.db.prepare(`
      SELECT min(firstDate) FROM (
        SELECT min(t.date_logged) AS firstDate ${attendanceSource}
        WHERE ${officialOjtAttendance} AND strftime('%w', t.date_logged) BETWEEN '1' AND '5' AND t.date_logged <= ?
        UNION ALL
        SELECT min(date(created_at, '+8 hours')) FROM attendees WHERE attendee_type = 'OJT'
      )
    `).pluck().get(date) as string | null
    return ojtWeeks(first, date)
  }

  ojtWeeklyReport(from: string, now = new Date()): OjtWeeklyReport {
    return this.weeklyReport(from, now, false)
  }

  ojtReportSnapshot(from: string, now = new Date()): OjtReportSnapshot {
    const { week, sheets } = this.weeklyReport(from, now, true)
    return { week, sheets }
  }

  private weeklyReport(from: string, now: Date, actualOnly: boolean): OjtWeeklyReport {
    const clock = attendanceClock(now)
    return this.db.transaction(() => {
      if (!this.ojtReportWeeks(now).some(week => week.from === from)) throw new Error('This reporting week is unavailable.')
      const week = ojtWeek(from, clock.date)
      const range = { from, to: week.to, today: clock.date }
      const roster = this.db.prepare(`
        SELECT a.id AS attendeeId, a.school_id AS number, ${attendeeName} AS name, a.schedule_id AS scheduleId,
          date(a.created_at, '+8 hours') AS startDate, date(a.deleted_at, '+8 hours') AS endDate
        FROM attendees a
        WHERE a.attendee_type = 'OJT' AND a.is_active = 1 AND date(a.created_at, '+8 hours') <= min(@to, @today)
          AND (a.deleted_at IS NULL OR date(a.deleted_at, '+8 hours') >= @from)
      `).all(range) as (Omit<OjtRosterEntry, 'schedule'> & { scheduleId: number | null })[]
      const schedules = this.db.prepare('SELECT * FROM schedules').all() as ScheduleRow[]
      const schedulesById = new Map(schedules.map(schedule => [schedule.id, schedule]))
      const scans = this.db.prepare(`
        SELECT ${dailyAttendanceFields}, t.attendee_id AS attendeeId, t.date_logged AS date
        ${attendanceSource} WHERE ${officialOjtAttendance} AND t.date_logged BETWEEN @from AND min(@to, @today)
        ORDER BY t.date_logged
      `).all(range) as OjtScan[]
      const holidays = this.db.prepare(`
        SELECT start_date AS "from", end_date AS "to" FROM holidays
        WHERE is_ojts = 1 AND start_date <= @to AND end_date >= @from
      `).all({ from, to: week.to }) as { from: string; to: string }[]
      return buildOjtReport(week, roster.map(({ scheduleId, ...entry }) => ({
        ...entry, schedule: scheduleId === null ? undefined : schedulesById.get(scheduleId),
      })), scans, holidays, clock, actualOnly)
    })()
  }
}
