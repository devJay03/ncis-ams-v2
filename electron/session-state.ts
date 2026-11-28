import type Database from 'better-sqlite3'
import type { ClassGroup, DailyAttendance } from '../shared/attendance'

export const sessionStateKey = 'ncis.desktop.session_state'
export const attendanceContextPrefix = 'ncis.desktop.attendance_context.'
export const attendanceContextCleanup = `
  CREATE TRIGGER ncis_delete_attendance_context AFTER DELETE ON attendances
  BEGIN
    DELETE FROM settings WHERE key = '${attendanceContextPrefix}' || OLD.id;
  END;
`

// Retained as historical metadata when importing the earlier desktop schema.
export type HistoricalSession = {
  id: number; classId: number; subject: string; section: string; openedAt: string
  roster: { id: number; number: string; name: string }[]
}
export type SessionState = {
  classes: ClassGroup[]
  active?: HistoricalSession | null
  lastSessionId?: number
  daily?: { id: number; openedAt: string } | null
}
export type DailyAttendanceContext = Pick<DailyAttendance,
  'attendeeType' | 'scheduleTitle' | 'scheduledIn' | 'scheduledOut' | 'timeInRemark' | 'timeOutRemark'> & { lastScanAt: string }
export type AttendanceContext = {
  sessionId?: number; subject?: string; section?: string; number: string; name: string; tappedAt: string
} & Partial<DailyAttendanceContext>

export function readSessionState(db: Database.Database): SessionState {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(sessionStateKey) as { value: string } | undefined
  return row ? JSON.parse(row.value) as SessionState : { classes: [] }
}

export function saveSessionState(db: Database.Database, state: SessionState) {
  db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value
  `).run(sessionStateKey, JSON.stringify(state))
}

export function saveAttendanceContext(db: Database.Database, id: number | bigint, context: AttendanceContext) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING')
    .run(attendanceContextPrefix + id, JSON.stringify(context))
}

export function saveDailyAttendanceContext(db: Database.Database, id: number,
  identity: Pick<AttendanceContext, 'number' | 'name' | 'tappedAt'>, context: DailyAttendanceContext) {
  db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT (key) DO UPDATE SET value = json_patch(settings.value, ?)
  `).run(attendanceContextPrefix + id, JSON.stringify({ ...identity, ...context }), JSON.stringify(context))
}
