import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { attendanceClock } from '../shared/attendance-time'
import { validAttendeeEmail, validAttendeePhone } from '../shared/attendee'
import type { ClassGroup } from '../shared/attendance'
import { dailyTime } from './schedule'
import { isStoredPasswordHash } from './password'
import { approvedTables, attendanceIndex, attendanceTable, attendeeProfileColumns, attendeeStatusUpgrade, calendarUpgrade, issuedReportSchema, issuedReportTriggers, issuedReportUpgrade, issuedReportsTable, schema, schemaVersion,
  timestampTrigger, timestampTriggers, weekdays } from './schema'
import { attendanceContextCleanup, attendanceContextPrefix, saveAttendanceContext, saveSessionState, sessionStateKey, type HistoricalSession } from './session-state'

const desktopTables = ['students', 'classes', 'class_roster', 'cards', 'sessions', 'session_roster', 'attendance']
const obsoleteTables = ['cache', 'cache_locks', 'failed_jobs', 'jobs', 'job_batches', 'migrations',
  'password_reset_tokens', 'personal_access_tokens', 'sessions', 'attendance_breaks', 'schedule_details']
type Row = Record<string, string | number | bigint | Buffer | null>
type ApprovedTable = typeof approvedTables[number]
const quote = (identifier: string) => '"' + identifier.replaceAll('"', '""') + '"'

export function normalizeRfid(value: string) {
  const trimmed = value.trim()
  return /^(?:[0-9a-f]{2})+$/i.test(trimmed) ? trimmed.toUpperCase() : value
}

function timestamp(value: Row[string]) {
  if (typeof value !== 'string') throw new Error('Expected a timestamp.')
  const iso = value.replace(' ', 'T')
  const instant = new Date(/[zZ]$|[+-]\d\d:\d\d$/.test(iso) ? iso : iso + '+08:00')
  if (!Number.isFinite(+instant)) throw new Error('Invalid timestamp.')
  return instant.toISOString()
}

function hasRows(db: Database.Database, table: string) {
  return Boolean(db.prepare(`SELECT 1 FROM ${quote(table)} LIMIT 1`).get())
}

function checkDailyDuplicates(db: Database.Database, table: string) {
  const conflict = db.prepare(`
    SELECT attendee_id, date_logged, group_concat(id) AS ids
    FROM ${quote(table)} GROUP BY attendee_id, date_logged HAVING count(*) > 1 LIMIT 1
  `).get() as { attendee_id: number; date_logged: string; ids: string } | undefined
  if (conflict) {
    throw new Error(`Duplicate daily attendance for attendee ${conflict.attendee_id} on ${conflict.date_logged} (IDs ${conflict.ids}).`)
  }
}

function copyApprovedTables(db: Database.Database, sources: Map<ApprovedTable, string>) {
  for (const [table, source] of sources) {
    if (table === 'attendances') checkDailyDuplicates(db, source)
    const columns = (db.prepare(`PRAGMA table_info(${quote(table)})`).all() as { name: string }[]).map(column => column.name)
    for (const row of db.prepare(`SELECT * FROM ${quote(source)}`).safeIntegers().all() as Row[]) {
      try {
        if (table === 'users' && !isStoredPasswordHash(row.password)) {
          throw new Error('Unrecognized password hash. Local credentials require review before migration.')
        }
        if (table === 'images' && 'is_archive' in row) {
          if ('is_archived' in row && row.is_archived !== row.is_archive) throw new Error('Conflicting archive flags.')
          row.is_archived = row.is_archive
        }
        for (const column of ['created_at', 'updated_at', 'deleted_at']) {
          if (row[column] != null) row[column] = timestamp(row[column])
        }
        if ('created_at' in row || 'updated_at' in row) {
          if (row.created_at == null && row.updated_at != null) row.created_at = row.updated_at
          if (row.updated_at == null && row.created_at != null) row.updated_at = row.created_at
          if (row.created_at === null) delete row.created_at
          if (row.updated_at === null) delete row.updated_at
        }
        if ((table === 'rfids' || table === 'attendees') && typeof row.rfid === 'string') row.rfid = normalizeRfid(row.rfid)
        const included = columns.filter(column => column in row)
        if (!included.includes('id') || row.id == null) throw new Error('Missing primary key.')
        db.prepare(`INSERT INTO ${quote(table)} (${included.map(quote).join(', ')})
          VALUES (${included.map(() => '?').join(', ')})`).run(...included.map(column => row[column]))
      } catch (error) {
        throw new Error(`Cannot migrate ${table} ID ${row.id ?? 'unknown'}. ${(error as Error).message}`)
      }
    }
  }
}

function migrateScheduleDetails(db: Database.Database) {
  const seen = new Set<string>()
  for (const detail of db.prepare('SELECT * FROM schedule_details').safeIntegers().all() as Row[]) {
    const day = String(detail.weekday ?? detail.day_of_week ?? detail.day ?? '').trim().toLowerCase()
    const weekday = weekdays.find(candidate => candidate === day || candidate.slice(0, 3) === day)
    const key = `${detail.schedule_id}/${weekday}`
    const location = `schedule ${detail.schedule_id ?? 'unknown'}, detail ${detail.id ?? 'unknown'}`
    if (!weekday || seen.has(key)) throw new Error(`Ambiguous weekday or multiple periods in ${location}.`)
    seen.add(key)
    const { time_in: timeIn, time_out: timeOut } = detail
    if (!((timeIn === null && timeOut === null) ||
      (typeof timeIn === 'string' && typeof timeOut === 'string' &&
       dailyTime.test(timeIn) && dailyTime.test(timeOut) && timeOut > timeIn))) {
      throw new Error(`Invalid daily time pair in ${location}.`)
    }
    const current = db.prepare(`SELECT ${weekday}_in AS timeIn, ${weekday}_out AS timeOut FROM schedules WHERE id = ?`)
      .get(detail.schedule_id ?? null) as { timeIn: string | null; timeOut: string | null } | undefined
    if (!current || ((current.timeIn !== null || current.timeOut !== null) &&
      (current.timeIn !== timeIn || current.timeOut !== timeOut))) {
      throw new Error(`Missing schedule or conflicting weekly times in ${location}.`)
    }
    db.prepare(`UPDATE schedules SET ${weekday}_in = ?, ${weekday}_out = ? WHERE id = ?`)
      .run(timeIn, timeOut, detail.schedule_id)
  }
}

function migrateDesktop(db: Database.Database) {
  type Tap = { sessionId: number; studentId: number; tappedAt: string; subject: string; section: string; number: string; name: string }
  const taps = db.prepare(`
    SELECT a.session_id AS sessionId, a.student_id AS studentId, a.tapped_at AS tappedAt,
      s.subject, s.section, r.number, r.name
    FROM attendance a
    JOIN sessions s ON s.id = a.session_id
    JOIN session_roster r ON r.session_id = a.session_id AND r.student_id = a.student_id
  `).all() as Tap[]
  const days = new Map<string, number>()
  for (const tap of taps) {
    const { date } = attendanceClock(new Date(timestamp(tap.tappedAt)))
    const key = `${tap.studentId}/${date}`
    const previous = days.get(key)
    if (previous !== undefined) throw new Error(`Duplicate daily attendance for student ${tap.studentId} on ${date} (sessions ${previous}, ${tap.sessionId}).`)
    days.set(key, tap.sessionId)
  }

  db.exec(`
    INSERT INTO attendees (id, school_id, fname, lname) SELECT id, number, name, '' FROM students;
  `)
  const inventory = db.prepare('INSERT INTO rfids (rfid, created_at, updated_at) VALUES (?, ?, ?) ON CONFLICT (rfid) DO NOTHING')
  const assign = db.prepare('UPDATE attendees SET rfid = ? WHERE id = ?')
  for (const card of db.prepare('SELECT * FROM cards ORDER BY assigned_at, id').all() as {
    student_id: number; uid: string; assigned_at: string; revoked_at: string | null
  }[]) {
    const uid = normalizeRfid(card.uid)
    const at = timestamp(card.assigned_at)
    inventory.run(uid, at, at)
    if (card.revoked_at === null) assign.run(uid, card.student_id)
  }

  const insert = db.prepare(`
    INSERT INTO attendances (attendee_id, date_logged, time_in, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
  `)
  for (const { studentId, ...tap } of taps) {
    tap.tappedAt = timestamp(tap.tappedAt)
    const { date, time } = attendanceClock(new Date(tap.tappedAt))
    const { lastInsertRowid } = insert.run(studentId, date, time, tap.tappedAt, tap.tappedAt)
    saveAttendanceContext(db, lastInsertRowid, tap)
  }

  const classes = db.prepare('SELECT id, subject, section FROM classes ORDER BY id').all() as ClassGroup[]
  const members = db.prepare('SELECT student_id FROM class_roster WHERE class_id = ? ORDER BY student_id').pluck()
  for (const group of classes) group.studentIds = members.all(group.id) as number[]
  const session = db.prepare(`
    SELECT id, class_id AS classId, subject, section, opened_at AS openedAt FROM sessions WHERE closed_at IS NULL
  `).get() as Omit<HistoricalSession, 'roster'> | undefined
  const active = session ? {
    ...session,
    openedAt: timestamp(session.openedAt),
    roster: db.prepare('SELECT student_id AS id, number, name FROM session_roster WHERE session_id = ? ORDER BY student_id')
      .all(session.id) as HistoricalSession['roster'],
  } : null
  const lastSessionId = db.prepare('SELECT coalesce(max(id), 0) FROM sessions').pluck().get() as number
  saveSessionState(db, { classes, active, lastSessionId })
}

function fillLegacyAttendeeProfile(db: Database.Database) {
  const update = db.prepare(`UPDATE attendees SET middle_initial = coalesce(middle_initial, ?),
    phone_number = coalesce(phone_number, ?), email_address = coalesce(email_address, ?) WHERE id = ?`)
  const legacy = db.prepare('SELECT id, mname, contact FROM attendees WHERE mname IS NOT NULL OR contact IS NOT NULL')
  for (const row of legacy.safeIntegers().all() as { id: bigint; mname: unknown; contact: unknown }[]) {
    const middleName = typeof row.mname === 'string' ? row.mname.trim() : ''
    const initial = /^\p{L}\p{M}*/u.exec(middleName)?.[0] ?? null
    const contact = typeof row.contact === 'string' ? row.contact.trim() : ''
    const phone = validAttendeePhone(contact) ? contact : null
    const email = validAttendeeEmail(contact) ? contact : null
    if (initial || phone || email) update.run(initial, phone, email, row.id)
  }
}

function upgradeAttendance(db: Database.Database) {
  const columns = 'id, attendee_id, time_in, time_out, date_logged, is_late, is_undertime, is_archived, created_at, updated_at, deleted_at'
  db.exec(`
    ${attendanceTable('ncis_new_attendances')}
    INSERT INTO ncis_new_attendances (${columns}) SELECT ${columns} FROM attendances;
    DROP TABLE attendances;
    ALTER TABLE ncis_new_attendances RENAME TO attendances;
    ${attendanceIndex}
    ${attendanceContextCleanup}
  `)
  if ((db.pragma('foreign_key_check') as unknown[]).length) {
    throw new Error('The attendance upgrade detected a broken foreign key.')
  }
}

export function initializeDatabase(db: Database.Database) {
  db.pragma('foreign_keys = ON')
  const previousData = db.pragma('data_version', { simple: true })
  const version = db.pragma('user_version', { simple: true })
  const tables = (db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*'").pluck().all() as string[])
  if (version === schemaVersion) {
    if (approvedTables.some(table => !tables.includes(table))) throw new Error('The database is missing approved tables.')
    db.pragma('journal_mode = WAL')
    return
  }
  if (typeof version !== 'number' || version < 0 || version > schemaVersion) {
    throw new Error('This database was created by a different version of RFID Attendance.')
  }

  const backup = tables.some(table => hasRows(db, table)) && db.name !== ':memory:'
    ? `${db.name}.pre-v${schemaVersion}-${randomUUID()}.bak` : null
  if (backup) db.prepare('VACUUM INTO ?').run(backup)

  // Retain child rows while replacing the old daily unique constraint. Verify
  // all relationships before committing, then restore foreign-key enforcement.
  if (version === 2 || version === 3) db.pragma('foreign_keys = OFF')
  try {
    db.transaction(() => {
      if (db.pragma('data_version', { simple: true }) !== previousData) throw new Error('The source changed during backup. Close other database connections and retry.')
      if (version >= 2) {
        if (approvedTables.some(table => (table !== issuedReportsTable || version >= 5) && !tables.includes(table))) {
          throw new Error('The database is missing approved tables.')
        }
        if (version === 2) {
          for (const column of attendeeProfileColumns) db.exec(`ALTER TABLE attendees ADD COLUMN ${column}`)
          db.exec('DROP TRIGGER IF EXISTS ncis_touch_attendees')
          fillLegacyAttendeeProfile(db)
          db.exec(timestampTrigger('attendees'))
        }
        if (version === 2 || version === 3) upgradeAttendance(db)
        if (version < 5) db.exec(issuedReportSchema + issuedReportTriggers)
        if (version < 6) db.exec(attendeeStatusUpgrade)
        if (version < 7) db.exec(calendarUpgrade + timestampTrigger('holidays'))
        if (version >= 5) db.exec(issuedReportUpgrade)
        db.pragma(`user_version = ${schemaVersion}`)
        return
      }
      const isDesktop = desktopTables.every(table => tables.includes(table))
      const hasDesktopTables = desktopTables.some(table => table !== 'sessions' && tables.includes(table))
      const existing = approvedTables.filter(table => tables.includes(table))
      if (hasDesktopTables && !isDesktop) throw new Error('The existing desktop schema is incomplete.')
      if (isDesktop && existing.length) throw new Error('Both desktop and approved tables exist. Review the source before combining their records.')
      if (tables.length && !isDesktop && !existing.length && !tables.every(table => obsoleteTables.includes(table))) {
        throw new Error('The existing database schema is unrecognized.')
      }
      const violations = db.pragma('foreign_key_check') as { table: string; rowid: number }[]
      if (violations.length) throw new Error(`Broken existing foreign key in ${violations[0].table}, row ${violations[0].rowid}.`)
      const sources = new Map<ApprovedTable, string>()
      for (const table of existing) {
        const source = `ncis_source_${table}`
        db.exec(`ALTER TABLE ${quote(table)} RENAME TO ${quote(source)}`)
        sources.set(table, source)
      }
      db.exec(schema)
      if (isDesktop) migrateDesktop(db)
      copyApprovedTables(db, sources)
      fillLegacyAttendeeProfile(db)
      const reserved = db.prepare('SELECT 1 FROM settings WHERE key = ? OR key GLOB ? LIMIT 1')
      if (!isDesktop && reserved.get(sessionStateKey, attendanceContextPrefix + '*')) {
        throw new Error('Existing settings use reserved desktop compatibility keys.')
      }
      if (tables.includes('schedule_details')) migrateScheduleDetails(db)
      db.exec(timestampTriggers)
      db.exec(attendanceContextCleanup)
      db.exec(issuedReportTriggers)
      db.pragma(`user_version = ${schemaVersion}`)
    }).immediate()
  } catch (error) {
    const recovery = backup ? ` Backup: ${backup}` : ''
    throw new Error(`Database migration stopped. ${(error as Error).message} The source data was preserved.${recovery}`, { cause: error })
  } finally {
    db.pragma('foreign_keys = ON')
  }
  db.pragma('journal_mode = WAL')
}
