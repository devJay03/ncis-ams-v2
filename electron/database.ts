import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { attendanceClock, mondayOf, shiftDate } from '../shared/attendance-time'
import { eventError, type CalendarEvent, type CalendarEventInput } from '../shared/calendar-event'
import { cutoffAttendeeTypes, cutoffPeriods, type CutoffAttendeeType, type CutoffFilter } from '../shared/cutoff-report'
import type { OjtReportSnapshot, OjtWeek, OjtWeeklyReport } from '../shared/ojt-weekly'
import { duplicateAttendeeCard, duplicateAttendeeNumber, invalidAttendeeSchedule, missingAttendeeCard, validCardUid,
  validateAttendeeFields, type AttendeeInput, type AttendeeRow, type AttendeeSaveResult, type AttendeeStatus } from '../shared/attendee'
import type { AttendeeAttendanceFilters, AttendeeAttendanceRecord, ClassGroup, DailyAttendance, DashboardAttendance, RecordRow, Report, ReportFilters, ScanResult, Student } from '../shared/attendance'
import { passwordChangeError, type ArchivedAttendance, type ArchivePage, type ArchivePreview, type ArchiveQuery,
  type DateRange, type PasswordChange, type ReportGenerationSettings } from '../shared/settings'
import { dailyRangeError, dayLabel, scheduleDays, scheduleTimeFields, type ScheduleInput, type ScheduleRow, type ScheduleTimes } from '../shared/schedule'
import { initializeDatabase, normalizeRfid } from './migration'
import type { RunAudit } from './audit-log'
import { dailyTime, expectedTimes, timeInRemark, timeOutRemark } from './schedule'
import { adjustedRemarks, attendanceExcuse, excusedRemark, missingAttendance, scanMilliseconds } from './attendance-excuse'
import { buildCutoffReport, buildCutoffSnapshot, buildOjtReport, ojtWeeks, type OjtRosterEntry, type OjtScan } from './ojt-weekly'
import { IssuedOjtReports } from './issued-ojt-reports'
import { hashLocalPassword, matchesLocalPassword } from './password'
import { clearIssuedReports, exportSqlBackup, IssuanceConflict, replaceBackupData, restoreSqlBackup, validateDatabase } from './sql-backup'
import { approvedTables } from './schema'
import { attendanceContextPrefix, readSessionState, saveDailyAttendanceContext, saveSessionState, sessionStateKey,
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
const officialAttendanceByType = `t.is_test = 0 AND t.deleted_at IS NULL AND a.status = 'Active'
  AND coalesce(json_extract(c.value, '$.attendeeType'), a.attendee_type) IN (SELECT value FROM json_each(@types))`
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
const attendanceRemarks = `
  coalesce(json_extract(c.value, '$.timeInRemark'), CASE WHEN t.time_in IS NOT NULL AND t.is_late = 1 THEN 'Late' END) AS timeInRemark,
  coalesce(json_extract(c.value, '$.timeOutRemark'), CASE WHEN t.time_out IS NOT NULL AND t.is_undertime = 1 THEN 'Undertime' END) AS timeOutRemark
`
const dailyAttendanceFields = `
  t.id, t.time_in AS timeIn, t.time_out AS timeOut,
  coalesce(json_extract(c.value, '$.number'), a.school_id) AS number,
  coalesce(json_extract(c.value, '$.name'), ${historicalAttendeeName}) AS name,
  coalesce(json_extract(c.value, '$.attendeeType'), a.attendee_type) AS attendeeType,
  json_extract(c.value, '$.scheduleTitle') AS scheduleTitle,
  json_extract(c.value, '$.scheduledIn') AS scheduledIn,
  json_extract(c.value, '$.scheduledOut') AS scheduledOut,
  ${attendanceRemarks}
`
const archiveFields = `${dailyAttendanceFields}, t.date_logged AS dateLogged, t.is_test AS isTest`
const archivePageSize = 15
const eventFields = `id, name, event_type AS type, start_date AS startDate, end_date AS endDate,
  start_time AS startTime, end_time AS endTime, is_test AS isTest`
const scanContextFields = `json_extract(c.value, '$.tappedAt') AS tappedAt,
  json_extract(c.value, '$.lastScanAt') AS lastScanAt`
type Roster = Pick<DailyAttendance, 'name' | 'number' | 'attendeeType'> &
  { attendeeId: number; schedule: ScheduleRow | undefined; startDate: string; endDate: string | null }
type ScanDay = DailyAttendance & { attendeeId: number; date: string; tappedAt: string | null; lastScanAt: string | null; hidden: number }
type ArchiveRow = Omit<ArchivedAttendance, 'isTest'> & { isTest: 0 | 1 }
const asArchivedAttendance = (row: ArchiveRow): ArchivedAttendance => ({ ...row, isTest: Boolean(row.isTest) })

export const rememberedSessionKey = 'ncis.desktop.remembered_session'

export { hashLocalPassword } from './password'

type StoredAttendance = { timeIn: string | null; timeOut: string | null; archived: number; deletedAt: string | null }

function applyReportStart(periods: OjtWeek[], start: string) {
  return periods.flatMap(period => period.to < start ? [] :
    [period.from < start ? { ...period, coverageFrom: start } : period])
}

export class AttendanceDatabase {
  private readonly db: Database.Database
  readonly issuedOjtReports: IssuedOjtReports

  constructor(source: string | Database.Database, private readonly audit?: RunAudit,
    private readonly reportGeneration?: () => ReportGenerationSettings) {
    this.db = typeof source === 'string' ? new Database(source) : source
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

  auditActor(userId: number) {
    return this.db.prepare("SELECT id AS actorId, username FROM users WHERE id = ? AND role = 'admin' AND is_active = 1")
      .get(userId) as { actorId: number; username: string } | undefined
  }

  auditKnownUsername(username: string) {
    return this.db.prepare('SELECT username FROM users WHERE username = ?').pluck()
      .get(username) as string | undefined
  }

  auditAttendees(ids: number[]) {
    return this.db.prepare(`SELECT id AS ID, ${attendeeName} AS Name, status AS Status,
      schedule_id AS Schedule, attendee_type AS Type FROM attendees a
      WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?)) ORDER BY id`)
      .all(JSON.stringify(ids)) as { ID: number; Name: string; Status: string; Schedule: number | null; Type: string | null }[]
  }

  auditAttendeeId(number: string) {
    return this.db.prepare('SELECT id FROM attendees WHERE school_id = ?').pluck().get(number.trim()) as number | undefined
  }

  auditPrivateAttendeeChanges(input: AttendeeInput) {
    if (input.id === undefined) return []
    const result = this.db.prepare(`SELECT school_id IS NOT @number AS "School ID",
      phone_number IS NOT @phone AS "Phone number", email_address IS NOT @email AS Email,
      @uid IS NOT NULL AND rfid IS NOT @uid AS "RFID assignment" FROM attendees WHERE id = @id`)
      .get({ id: input.id, number: input.number.trim(), phone: input.phoneNumber.trim() || null,
        email: input.email.trim() || null, uid: input.card?.uid.trim().toUpperCase() ?? null }) as Record<string, number> | undefined
    return Object.keys(result ?? {}).filter(field => result?.[field])
  }

  auditSchedule(id: number) {
    return this.db.prepare(`SELECT id AS ID, title AS Title, ${scheduleTimeFields.join(', ')}
      FROM schedules WHERE id = ? AND deleted_at IS NULL`).get(id) as Record<string, string | number | null> | undefined
  }

  auditCalendarEvent(id: number, test: boolean) {
    const row = this.db.prepare(`SELECT ${eventFields} FROM holidays WHERE id = ? AND is_test = ?`)
      .get(id, Number(test)) as CalendarEvent | undefined
    if (!row) return undefined
    return { ID: row.id, Name: row.name, Type: row.type, 'Start date': row.startDate, 'End date': row.endDate,
      'Start time': row.startTime, 'End time': row.endTime }
  }

  clearTestAttendance(backup?: () => void) {
    const clear = () => {
      this.db.prepare('DELETE FROM holidays WHERE is_test = 1').run()
      return this.db.prepare('DELETE FROM attendances WHERE is_test = 1').run().changes
    }
    return backup ? this.afterBackup(backup, clear) : this.db.transaction(clear).immediate()
  }

  calendarEvents(test = false, from = '0000-01-01', to = '9999-12-31'): CalendarEvent[] {
    const rows = this.db.prepare(`
      SELECT ${eventFields} FROM holidays
      WHERE is_test <= ? AND start_date <= ? AND end_date >= ?
      ORDER BY start_date DESC, end_date DESC, name COLLATE NOCASE, id
    `).all(Number(test), to || '9999-12-31', from || '0000-01-01') as CalendarEvent[]
    return rows.map(row => ({ ...row, isTest: Boolean(row.isTest) }))
  }

  saveCalendarEvent(input: CalendarEventInput, test = false) {
    const error = eventError(input)
    if (error) throw new Error(error)
    const event = { ...input, name: input.name.trim(), test: Number(test) }
    return this.db.transaction(() => {
      const duplicate = this.calendarEvents(test, event.startDate, event.endDate).some(row =>
        row.id !== event.id && row.type === event.type && row.startDate === event.startDate && row.endDate === event.endDate &&
        row.startTime === event.startTime && row.endTime === event.endTime &&
        row.name.trim().normalize('NFC').toLowerCase() === event.name.normalize('NFC').toLowerCase())
      if (duplicate) throw new Error('An identical holiday or event already exists.')
      if (event.id === undefined) {
        return Number(this.db.prepare(`INSERT INTO holidays (name, event_type, start_date, end_date, start_time, end_time, is_test)
          VALUES (@name, @type, @startDate, @endDate, @startTime, @endTime, @test)`).run(event).lastInsertRowid)
      } else if (!this.db.prepare(`UPDATE holidays SET name = @name, event_type = @type, start_date = @startDate,
        end_date = @endDate, start_time = @startTime, end_time = @endTime WHERE id = @id AND is_test = @test`).run(event).changes) {
        throw new Error('This event is unavailable for editing.')
      }
      return event.id
    }).immediate()
  }

  deleteCalendarEvent(id: number, test = false) {
    if (!this.db.prepare('DELETE FROM holidays WHERE id = ? AND is_test = ?').run(id, Number(test)).changes) {
      throw new Error('This event is unavailable for deletion.')
    }
  }

  exportSqlBackup() {
    return this.db.transaction(() => exportSqlBackup(this.db))()
  }

  restoreSqlBackup(stage: Database.Database, recoveryFile: string) {
    restoreSqlBackup(this.db, stage, recoveryFile)
  }

  managementCounts() {
    return this.db.prepare(`
      SELECT (SELECT count(*) FROM attendees WHERE deleted_at IS NULL) AS attendees,
        (SELECT count(*) FROM attendances) AS attendance
    `).get() as { attendees: number; attendance: number }
  }

  backupTo(filename: string) {
    this.db.prepare('VACUUM INTO ?').run(filename)
  }

  private afterBackup<T>(backup: () => void, mutate: () => T, removeLegacy = false): T {
    const version = this.db.pragma('data_version', { simple: true })
    backup()
    // The legacy migration retains source tables with their original constraints.
    // During a full reset they are dropped together and the result is checked.
    if (removeLegacy) this.db.pragma('foreign_keys = OFF')
    try {
      return this.db.transaction(() => {
        if (this.db.pragma('data_version', { simple: true }) !== version) {
          throw new Error('The database changed during backup. Close other database connections and try again.')
        }
        const result = mutate()
        validateDatabase(this.db)
        return result
      }).immediate()
    } finally {
      if (removeLegacy) this.db.pragma('foreign_keys = ON')
    }
  }

  resetAttendance(backup: () => void) {
    this.afterBackup(backup, () => {
      clearIssuedReports(this.db)
      this.db.exec('DELETE FROM images; DELETE FROM attendances;')
      const remove = this.db.prepare('DELETE FROM settings WHERE key GLOB ?')
      remove.run(attendanceContextPrefix + '*')
      if (this.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(sessionStateKey)) {
        saveSessionState(this.db, { classes: readSessionState(this.db).classes })
      }
      const hasTable = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
      for (const table of ['attendance_breaks', 'ncis_source_images', 'ncis_source_issued_reports',
        'ncis_source_attendances', 'attendance']) {
        if (hasTable.get(table)) this.db.exec(`DELETE FROM ${table}`)
      }
    })
  }

  resetDatabase(userId: number, backup: () => void) {
    this.afterBackup(backup, () => {
      const legacy = this.db.prepare(`
        SELECT type, name FROM sqlite_schema WHERE type IN ('view', 'table') AND name NOT GLOB 'sqlite_*'
        ORDER BY type DESC
      `).all() as { type: 'view' | 'table'; name: string }[]
      for (const { type, name } of legacy) {
        if (!approvedTables.some(table => table === name)) this.db.exec(`DROP ${type} IF EXISTS "${name.replaceAll('"', '""')}"`)
      }
      clearIssuedReports(this.db)
      for (const table of [...approvedTables].reverse()) {
        if (table !== 'users' && table !== 'issued_reports') this.db.exec(`DELETE FROM ${table}`)
      }
      this.db.prepare('DELETE FROM users WHERE id <> ?').run(userId)
    }, true)
  }

  applyBackup(stage: Database.Database, backup: () => string, complete: boolean) {
    let recovery: string | undefined
    try {
      this.afterBackup(() => { recovery = backup() }, () => {
        replaceBackupData(this.db, stage, complete)
        this.writeRememberedSession(null)
      })
    } catch (error) {
      if (!recovery) throw error
      const detail = error instanceof IssuanceConflict ? error.message + ' ' : ''
      throw new Error(`Restore failed and rolled back. ${detail}Recovery backup saved as ${recovery}.`, { cause: error })
    }
  }

  private seedDefaultAdmin() {
    const username = 'admin'
    if (this.db.prepare("SELECT 1 FROM users WHERE username = ? OR (role = 'admin' AND is_active = 1)").get(username)) return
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

  confirmAdminPassword(userId: number, password: string) {
    const hash = this.db.prepare("SELECT password FROM users WHERE id = ? AND role = 'admin' AND is_active = 1")
      .pluck().get(userId) as string | undefined
    if (!matchesLocalPassword(password, hash)) throw new Error('The administrator password is incorrect.')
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

  snapshot(now = new Date(), test = false, calendarTest = test) {
    const attendees = this.db.prepare(`
      SELECT a.id, a.school_id AS number, a.fname AS firstName, coalesce(a.middle_initial, '') AS middleInitial,
        a.lname AS lastName, coalesce(a.name_suffix, '') AS suffix, a.attendee_type AS attendeeType,
        coalesce(a.phone_number, '') AS phoneNumber, coalesce(a.email_address, '') AS email,
        ${attendeeName} AS name, a.rfid AS uid, a.schedule_id AS scheduleId, a.status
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
    const calendarEvents = this.calendarEvents(calendarTest)
    const events = calendarEvents.filter(event => (test || !event.isTest) &&
      event.startDate <= attendanceDate && attendanceDate <= event.endDate)
    const clock = attendanceClock(now)
    const scans = this.dailyScans(attendanceDate, attendanceDate, test)
    const roster = events.length ? this.attendanceRoster() : []
    const dailyAttendance = this.attendanceDay(scans, roster, events, attendanceDate, clock)
    const dashboard = this.dashboardAttendance(attendanceDate, test)
    if (events.length) {
      const scansByAttendee = new Map(scans.map(scan => [scan.attendeeId, scan]))
      const rowsById = new Map(dailyAttendance.map(row => [row.id, row]))
      let fullyExcused = 0
      let required = 0
      let absent = 0
      for (const entry of roster) {
        const scan = scansByAttendee.get(entry.attendeeId)
        if (scan?.hidden) continue
        const expected = expectedTimes(entry.schedule, attendanceDate)
        if (!this.onRoster(entry, attendanceDate) || (!expected.scheduled && !scan?.scheduledIn)) continue
        const row = rowsById.get(scan?.id ?? -entry.attendeeId)
        if (row?.excuse?.requiredSeconds === 0) fullyExcused++
        else required++
        if (row?.remark === 'Absent' || (!scan && !row && expected.scheduled && clock.time >= expected.timeOut)) absent++
      }
      dashboard.todayEvents = { fullyExcused, required, absent }
    }
    return { students, attendees, classes, schedules, calendarEvents, attendanceDate, dailyAttendance, dashboard }
  }

  private dashboardAttendance(date: string, test: boolean): DashboardAttendance {
    const from = mondayOf(date)
    const sunday = shiftDate(from, 6)
    // SQLite stores four-digit years. Cap the query if the final week of 9999 spans the limit.
    const to = sunday.startsWith('+') ? '9999-12-31' : sunday
    const rows = this.db.prepare(`
      SELECT t.date_logged AS date, count(DISTINCT t.attendee_id) AS count
      FROM attendances t JOIN attendees a ON a.id = t.attendee_id
      WHERE ${visibleAttendance} AND a.status = 'Active' AND t.is_test = ? AND t.time_in IS NOT NULL
        AND t.date_logged BETWEEN ? AND ?
      GROUP BY t.date_logged
    `).all(Number(test), from, to) as DashboardAttendance['week']
    const counts = new Map(rows.map(row => [row.date, row.count]))
    const week = Array.from({ length: 6 }, (_, index) => {
      const day = shiftDate(from, index)
      return { date: day, count: counts.get(day) ?? 0 }
    })
    const activeAttendees = this.db.prepare(`SELECT count(*) FROM attendees
      WHERE is_active = 1 AND status = 'Active' AND deleted_at IS NULL`).pluck().get() as number
    return { activeAttendees, today: counts.get(date) ?? 0, week }
  }

  private dailyScans(from: string, to: string, test: boolean, attendeeId: number | null = null) {
    return this.db.prepare(`
      SELECT ${dailyAttendanceFields}, ${scanContextFields}, t.attendee_id AS attendeeId, t.date_logged AS date,
        NOT (${visibleAttendance}) AS hidden
      ${attendanceSource} WHERE t.is_test = @test AND ${dateRangeFilter}
        AND ((@attendeeId IS NULL AND a.status = 'Active') OR (a.deleted_at IS NULL AND t.attendee_id = @attendeeId))
      ORDER BY t.date_logged DESC, coalesce(t.time_out, t.time_in) DESC,
        coalesce(json_extract(c.value, '$.lastScanAt'), json_extract(c.value, '$.tappedAt')) DESC, t.id DESC
    `).all({ from, to, test: Number(test), attendeeId }) as ScanDay[]
  }

  private attendanceRoster(id: number | null = null): Roster[] {
    const roster = this.db.prepare(`
      SELECT a.id AS attendeeId, a.school_id AS number, ${attendeeName} AS name, a.attendee_type AS attendeeType,
        a.schedule_id AS scheduleId, date(a.created_at, '+8 hours') AS startDate,
        date(a.deleted_at, '+8 hours') AS endDate
      FROM attendees a WHERE a.is_active = 1 AND a.status = 'Active'
        AND (? IS NULL OR (a.id = ? AND a.deleted_at IS NULL))
    `).all(id, id) as (Omit<Roster, 'schedule'> & { scheduleId: number | null })[]
    const schedules = new Map((this.db.prepare('SELECT * FROM schedules WHERE deleted_at IS NULL').all() as ScheduleRow[])
      .map(schedule => [schedule.id, schedule]))
    return roster.map(({ scheduleId, ...entry }) => ({ ...entry, schedule: schedules.get(scheduleId ?? -1) }))
  }

  private onRoster(entry: Roster, date: string) {
    return date >= entry.startDate && (!entry.endDate || date <= entry.endDate)
  }

  private attendanceDay(scans: ScanDay[], roster: Roster[], events: CalendarEvent[], date: string,
    clock: ReturnType<typeof attendanceClock>): DailyAttendance[] {
    // Derive event effects at read time so an edit or deletion restores the original scan classification.
    const schedules = new Map(roster.map(entry => [entry.attendeeId, entry.schedule]))
    const visible = scans.flatMap(({ attendeeId, date: _date, tappedAt, lastScanAt, hidden, ...row }) => {
      if (hidden) return []
      if (!events.length) return [row]
      const expected = expectedTimes(schedules.get(attendeeId), date)
      const adjustment = attendanceExcuse(events, date, row.scheduledIn ?? (expected.scheduled ? expected.timeIn : null),
        row.scheduledOut ?? (expected.scheduled ? expected.timeOut : null))
      if (!adjustment) return [row]
      return [{ ...row, excuse: adjustment.excuse, ...adjustedRemarks(adjustment, row.timeIn, row.timeOut,
        scanMilliseconds(row.timeIn, tappedAt), scanMilliseconds(row.timeOut, lastScanAt)),
      remark: !row.timeIn && !row.timeOut ? missingAttendance(adjustment, date, clock) :
        adjustment.excuse.requiredSeconds === 0 ? excusedRemark(adjustment) : undefined }]
    })
    const recorded = new Set(scans.map(row => row.attendeeId))
    for (const entry of roster) {
      if (recorded.has(entry.attendeeId) || !this.onRoster(entry, date)) continue
      const expected = expectedTimes(entry.schedule, date)
      if (!expected.scheduled) continue
      const adjustment = attendanceExcuse(events, date, expected.timeIn, expected.timeOut)
      if (!adjustment) continue
      visible.push({ id: -entry.attendeeId, name: entry.name, number: entry.number, attendeeType: entry.attendeeType,
        scheduleTitle: entry.schedule?.title ?? null, scheduledIn: expected.timeIn, scheduledOut: expected.timeOut,
        timeIn: null, timeOut: null, timeInRemark: null, timeOutRemark: null, excuse: adjustment.excuse,
        remark: missingAttendance(adjustment, date, clock) })
    }
    return visible
  }

  attendeeAttendance(filters: AttendeeAttendanceFilters, test: boolean, now = new Date()): AttendeeAttendanceRecord[] {
    const { from, to, attendeeId } = filters
    const clock = attendanceClock(now)
    const events = this.calendarEvents(test, from, to)
    const scans = this.dailyScans(from, to, test, attendeeId)
    const byDate = new Map(scans.map(scan => [scan.date, [scan]]))
    const roster = events.length ? this.attendanceRoster(attendeeId) : []
    if (roster.length) for (const event of events) {
      const start = [event.startDate, from, roster[0].startDate].sort().at(-1)!
      const end = [event.endDate, to || clock.date, clock.date].sort()[0]
      for (let day = start; day <= end; day = shiftDate(day, 1)) {
        if (!byDate.has(day)) byDate.set(day, [])
        if (day === end) break
      }
    }
    return [...byDate.keys()].sort().reverse().flatMap(date => this.attendanceDay(byDate.get(date)!, roster, events, date, clock)
      .map(({ id, timeIn, timeOut, timeInRemark, timeOutRemark, excuse, remark }) => ({
        id, dateLogged: date, timeIn, timeOut, timeInRemark, timeOutRemark, ...(excuse ? { excuse, remark } : {}),
      })))
  }

  saveSchedule({ id, title, times }: ScheduleInput) {
    if (!title.trim()) throw new Error('Enter a schedule title.')
    for (const day of scheduleDays) {
      const error = dailyRangeError(times[`${day}_in`], times[`${day}_out`])
      if (error) throw new Error(`${dayLabel(day)}. ${error}`)
    }

    return this.db.transaction(() => {
      const duplicate = this.db.prepare('SELECT deleted_at FROM schedules WHERE title = ? AND id IS NOT ?')
        .get(title, id ?? null) as { deleted_at: string | null } | undefined
      if (duplicate) {
        throw new Error(duplicate.deleted_at === null
          ? 'A schedule with that title already exists.' : 'That title belongs to a deleted schedule. Choose another title.')
      }
      const values = scheduleTimeFields.map(field => times[field])
      if (id === undefined) {
        return Number(this.db.prepare(`
          INSERT INTO schedules (title, ${scheduleTimeFields.join(', ')})
          VALUES (?, ${scheduleTimeFields.map(() => '?').join(', ')})
        `).run(title, ...values).lastInsertRowid)
      }
      const result = this.db.prepare(`
        UPDATE schedules SET title = ?, ${scheduleTimeFields.map(field => `${field} = ?`).join(', ')}
        WHERE id = ? AND deleted_at IS NULL
      `).run(title, ...values, id)
      if (!result.changes) throw new Error('Schedule was not found.')
      return id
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

  setAttendeeStatus(ids: number[], status: AttendeeStatus) {
    return this.db.prepare(`
      UPDATE attendees SET status = ?, is_active = CASE WHEN ? = 'Active' THEN 1 ELSE is_active END
      WHERE id IN (SELECT value FROM json_each(?)) AND status <> ? AND deleted_at IS NULL
    `).run(status, status, JSON.stringify(ids), status).changes
  }

  deleteAttendees(ids: number[]) {
    const selected = new Set(ids)
    this.db.transaction(() => {
      // Foreign keys remove attendance and image rows, and the attendance delete trigger removes scan metadata.
      const { changes } = this.db.prepare(`
        DELETE FROM attendees
        WHERE id IN (SELECT value FROM json_each(?)) AND status = 'Archived' AND deleted_at IS NULL
      `).run(JSON.stringify(ids))
      if (!changes || changes !== selected.size) {
        throw new Error('Only archived attendees can be permanently deleted. Check your selection and try again.')
      }
      const state = readSessionState(this.db)
      for (const group of state.classes) group.studentIds = group.studentIds.filter(id => !selected.has(id))
      if (state.active) state.active.roster = state.active.roster.filter(({ id }) => !selected.has(id))
      saveSessionState(this.db, state)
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
    const save = () => this.writeDailyAttendance(attendeeId, date, timeIn, timeOut)
    return this.audit ? this.audit('attendance', 'Manually saved attendance', entry => {
      const previous = this.auditDailyAttendance(attendeeId, date)
      entry.details['Affected record'] = { 'Attendee ID': attendeeId, Date: date }
      entry.details.Before = previous ?? null
      const result = save()
      entry.details.After = this.auditDailyAttendance(attendeeId, date) ?? null
      return result
    }) : save()
  }

  private auditDailyAttendance(attendeeId: number, date: string) {
    return this.db.prepare(`SELECT t.id AS ID, t.time_in AS "Time in", t.time_out AS "Time out",
      a.id AS "Attendee ID", ${attendeeName} AS Name
      FROM attendances t JOIN attendees a ON a.id = t.attendee_id
      WHERE t.attendee_id = ? AND t.date_logged = ? AND t.is_test = 0 AND t.deleted_at IS NULL`)
      .get(attendeeId, date) as Record<string, string | number | null> | undefined
  }

  private writeDailyAttendance(attendeeId: number, date: string, timeIn: string | null, timeOut: string | null) {
    if ([timeIn, timeOut].some(time => time !== null && !dailyTime.test(time))) throw new Error('Invalid attendance time.')
    return this.db.transaction(() => {
      const attendee = this.db.prepare(`
        SELECT s.*, a.school_id AS number, ${historicalAttendeeName} AS name, a.attendee_type AS attendeeType, a.status
        FROM attendees a LEFT JOIN schedules s ON s.id = a.schedule_id AND s.deleted_at IS NULL
        WHERE a.id = ? AND a.deleted_at IS NULL
      `).get(attendeeId) as (ScheduleTimes & { title: string | null; status: AttendeeStatus } &
        Pick<DailyAttendance, 'name' | 'number' | 'attendeeType'>) | undefined
      if (!attendee) throw new Error('Student was not found.')
      const expected = expectedTimes(attendee, date)
      const previous = this.db.prepare(`SELECT ${dailyAttendanceFields}, t.deleted_at AS deletedAt
        ${attendanceSource} WHERE t.attendee_id = ? AND t.date_logged = ? AND t.is_test = 0
      `).get(attendeeId, date) as (DailyAttendance & { deletedAt: string | null }) | undefined
      if (attendee.status === 'Archived' && (!previous || previous.deletedAt !== null)) {
        throw new Error('Restore the attendee before adding new attendance.')
      }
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
        SELECT a.id, a.school_id AS number, ${historicalAttendeeName} AS name, ${attendeeName} AS profileName,
          a.attendee_type AS attendeeType, a.schedule_id AS scheduleId, a.status, a.is_active AS enabled
        FROM attendees a JOIN rfids r ON r.rfid = a.rfid
        WHERE a.rfid = ? AND a.deleted_at IS NULL
      `).get(rfid) as (Pick<AttendeeRow, 'id' | 'number' | 'name' | 'attendeeType' | 'scheduleId' | 'status'> &
        { enabled: number; profileName: string }) | undefined
      if (!attendee) return { ...base, kind: 'unregistered', message: 'Unregistered card' }
      if (attendee.status === 'Archived' || !attendee.enabled) {
        return { ...base, kind: 'unavailable', severity: 'error', name: attendee.profileName,
          message: 'Attendance for this attendee is disabled. Please contact the administrator.' }
      }

      const known = { ...base, name: attendee.name }
      const instant = new Date(tappedAt)
      const { date, time } = attendanceClock(instant)
      const previous = this.db.prepare(`SELECT ${dailyAttendanceFields},
        t.is_archived AS archived, t.deleted_at AS deletedAt,
        json_extract(c.value, '$.lastScanAt') AS lastScanAt
        ${attendanceSource} WHERE t.attendee_id = ? AND t.date_logged = ? AND t.is_test = ?
      `).get(attendee.id, date, Number(test)) as (DailyAttendance & StoredAttendance & { lastScanAt: string | null }) | undefined
      if (previous?.archived || previous?.deletedAt) {
        return { ...known, kind: 'unavailable', severity: 'error', message: 'Today’s attendance record is archived or deleted' }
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
    const archive = () => this.db.transaction(() => {
      const selection = this.archiveSelection(range)
      if (selection.token !== token || !selection.count) throw new Error('The matching records have changed. Preview the date range again.')
      return this.db.prepare(`
        UPDATE attendances AS t SET is_archived = 1 WHERE ${visibleAttendance} AND t.date_logged BETWEEN @from AND @to
      `).run(range).changes
    }).immediate()
    return this.audit ? this.audit('attendance', 'Archived attendance records', entry => {
      entry.details['Date range'] = { From: range.from, To: range.to }
      const count = archive()
      entry.details['Records archived'] = count
      return count
    }) : archive()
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
    const restore = () => this.db.transaction(() => {
      // Flip the flag on the original row. The daily unique key remains reserved while archived.
      if (!this.db.prepare(`UPDATE attendances AS t SET is_archived = 0 WHERE t.id = ? AND ${archivedAttendance}`).run(id).changes) {
        throw new Error('This record is no longer in the archive.')
      }
    }).immediate()
    return this.audit ? this.audit('attendance', 'Restored an attendance record', entry => {
      const record = this.db.prepare(`
        SELECT t.id AS ID, t.attendee_id AS "Attendee ID", t.date_logged AS Date, t.is_test AS "Test record"
        FROM attendances t WHERE t.id = ?`).get(id) as Record<string, string | number> | undefined
      entry.developer ||= record?.['Test record'] === 1
      entry.details['Affected record'] = record ?? { ID: id }
      return restore()
    }) : restore()
  }

  report(filters: ReportFilters): Report {
    const rows = this.db.prepare(`${attendanceRows} WHERE ${visibleAttendance} AND a.status = 'Active' AND t.is_test = 0
      AND ${dateRangeFilter}
      AND (@subject = '' OR json_extract(c.value, '$.subject') = @subject COLLATE NOCASE)
      AND (@section = '' OR json_extract(c.value, '$.section') = @section COLLATE NOCASE)
      ${attendanceOrder}
    `).all(filters) as RecordRow[]
    const labels = this.db.prepare(`
      SELECT DISTINCT json_extract(c.value, '$.subject') AS subject, json_extract(c.value, '$.section') AS section
      ${attendanceSource} WHERE ${visibleAttendance} AND a.status = 'Active' AND t.is_test = 0 AND c.id IS NOT NULL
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
    const start = this.reportGeneration?.().ojtStartDate
    if (start) return start > date ? [] : applyReportStart(ojtWeeks(start, date), start)
    const first = this.db.prepare(`
      SELECT min(firstDate) FROM (
        SELECT min(t.date_logged) AS firstDate ${attendanceSource}
        WHERE ${officialAttendanceByType} AND strftime('%w', t.date_logged) BETWEEN '1' AND '5' AND t.date_logged <= @date
        UNION ALL
        SELECT min(date(created_at, '+8 hours')) FROM attendees WHERE attendee_type = 'OJT' AND status = 'Active'
      )
    `).pluck().get({ date, types: JSON.stringify(['OJT']) }) as string | null
    return ojtWeeks(first, date)
  }

  ojtWeeklyReport(from: string, now = new Date()): OjtWeeklyReport {
    return this.weeklyReport(from, now)
  }

  ojtReportSnapshot(from: string, now = new Date()): OjtReportSnapshot {
    const { week, sheets } = this.weeklyReport(from, now, true)
    return { week, sheets }
  }

  private weeklyReport(from: string, now: Date, issue = false): OjtWeeklyReport {
    const clock = attendanceClock(now)
    return this.db.transaction(() => {
      const week = this.ojtReportWeeks(now).find(candidate => candidate.from === from)
      if (!week) throw new Error('This reporting week is unavailable.')
      const { roster, scans, events } = this.reportAttendance(week, clock.date, ['OJT'])
      return buildOjtReport(week, roster, scans, events, clock, issue)
    })()
  }

  cutoffReportPeriods(now = new Date()) {
    const { date } = attendanceClock(now)
    const start = this.reportGeneration?.().cutoffStartDate
    if (start) return start > date ? [] : applyReportStart(cutoffPeriods(start, date), start)
    const first = this.db.prepare(`
      SELECT min(t.date_logged) ${attendanceSource}
      WHERE ${officialAttendanceByType} AND t.date_logged <= @date
    `).pluck().get({ date, types: JSON.stringify(cutoffAttendeeTypes) }) as string | null
    return cutoffPeriods(first, date)
  }

  cutoffAttendanceReport(from: string, filter: CutoffFilter, now = new Date()) {
    return this.db.transaction(() => buildCutoffReport(...this.cutoffAttendanceData(from, now), filter))()
  }

  cutoffReportSnapshot(from: string, filter: CutoffFilter, now = new Date()) {
    return this.db.transaction(() => buildCutoffSnapshot(...this.cutoffAttendanceData(from, now), filter))()
  }

  private cutoffAttendanceData(from: string, now: Date) {
    const clock = attendanceClock(now)
    const period = this.cutoffReportPeriods(now).find(candidate => candidate.from === from)
    if (!period) throw new Error('This attendance cutoff is unavailable.')
    const { roster, scans, events } = this.reportAttendance(period, clock.date, cutoffAttendeeTypes)
    return [period, roster, scans, events, clock] as const
  }

  private reportAttendance<Type extends 'OJT' | CutoffAttendeeType>({ from, to, coverageFrom }: OjtWeek,
    today: string, types: readonly Type[]) {
    const range = { from: coverageFrom ?? from, to, today, types: JSON.stringify(types) }
    const roster = this.db.prepare(`
        SELECT a.id AS attendeeId, a.school_id AS number, ${attendeeName} AS name, a.schedule_id AS scheduleId, a.attendee_type AS attendeeType,
          date(a.created_at, '+8 hours') AS startDate, date(a.deleted_at, '+8 hours') AS endDate
        FROM attendees a
        WHERE a.attendee_type IN (SELECT value FROM json_each(@types)) AND a.is_active = 1 AND a.status = 'Active'
          AND date(a.created_at, '+8 hours') <= min(@to, @today)
          AND (a.deleted_at IS NULL OR date(a.deleted_at, '+8 hours') >= @from)
    `).all(range) as (Omit<OjtRosterEntry, 'schedule'> & { scheduleId: number | null; attendeeType: Type })[]
    const schedules = this.db.prepare('SELECT * FROM schedules').all() as ScheduleRow[]
    const schedulesById = new Map(schedules.map(schedule => [schedule.id, schedule]))
    const scans = this.db.prepare(`
        SELECT ${dailyAttendanceFields}, ${scanContextFields}, t.attendee_id AS attendeeId, t.date_logged AS date
        ${attendanceSource} WHERE ${officialAttendanceByType} AND t.date_logged BETWEEN @from AND min(@to, @today)
        ORDER BY t.date_logged
    `).all(range) as (OjtScan & { attendeeType: Type })[]
    return {
      roster: roster.map(({ scheduleId, ...entry }) => ({
        ...entry, schedule: scheduleId === null ? undefined : schedulesById.get(scheduleId),
      })),
      scans,
      events: this.calendarEvents(false, from, to),
    }
  }
}
