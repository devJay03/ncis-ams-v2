import type { ScheduleInput, ScheduleRow } from './schedule'
import type { AttendeeInput, AttendeeRow, AttendeeSaveResult, AttendeeStatus, AttendeeType, Registration } from './attendee'
import type { BackupRestoreResult, BackupSelection, ClockInput, ClockState, DatabaseConfirmation, DatabaseManagement, DisplaySettings,
  PasswordChange, ReportGenerationSettings, WindowMode } from './settings'
import type { OjtIssuance, OjtWeek, OjtWeeklyReport } from './ojt-weekly'
import type { CutoffFilter, CutoffIssuance, CutoffPeriod, CutoffReport, ReportVerification } from './cutoff-report'
import type { AttendanceExcuse, CalendarEvent, CalendarEventInput } from './calendar-event'
import type { AuditEntry, AuditPage, AuditQuery } from './audit'

export type TimeInRemark = 'On Time' | 'Late'
export type TimeOutRemark = 'Undertime' | 'On Time' | 'Overtime'
export function isLiveAttendanceHash(hash: string) {
  return hash === '#/attendance' || hash === '#/attendance/live'
}

export type DailyAttendance = {
  id: number
  number: string
  name: string
  attendeeType: AttendeeType | null
  scheduleTitle: string | null
  scheduledIn: string | null
  scheduledOut: string | null
  timeIn: string | null
  timeOut: string | null
  timeInRemark: TimeInRemark | null
  timeOutRemark: TimeOutRemark | null
  excuse?: AttendanceExcuse
  remark?: string
}

export type AttendeeAttendanceRecord = Pick<DailyAttendance, 'id' | 'timeIn' | 'timeOut' | 'timeInRemark' | 'timeOutRemark' | 'excuse' | 'remark'> & {
  dateLogged: string
}
export type AttendeeAttendanceFilters = { attendeeId: number; from: string; to: string }

export type Student = { id: number; number: string; name: string; uid: string | null }
export type ClassGroup = { id: number; subject: string; section: string; studentIds: number[] }
export type RecordRow = {
  id: number
  sessionId: number | null
  subject: string
  section: string
  number: string
  name: string
  dateLogged: string
  timeIn: string | null
  timeOut: string | null
  tappedAt: string | null
}
export type ReportFilters = { from: string; to: string; subject: string; section: string }
export type Report = { rows: RecordRow[]; subjects: string[]; sections: string[] }
export type ReaderStatus =
  | { state: 'checking' | 'missing'; names: string[]; error: null }
  | { state: 'unavailable'; names: string[]; error: string }
  | { state: 'ready'; names: string[]; error: null }
export type ScanResult = {
  kind: 'recorded' | 'unregistered' | 'error' | 'missing-schedule' | 'non-working-day' | 'unavailable'
  message: string
  uid: string | null
  tappedAt: string
  name?: string
  attendanceId?: number
  severity?: 'error'
}
export const latestScanDisplayMs = 60_000
export type DashboardAttendance = {
  activeAttendees: number
  today: number
  week: { date: string; count: number }[]
  todayEvents?: { fullyExcused: number; required: number; absent: number }
}
export type Snapshot = {
  clock: ClockState
  students: Student[]
  attendees: AttendeeRow[]
  classes: ClassGroup[]
  schedules: ScheduleRow[]
  calendarEvents: CalendarEvent[]
  attendanceDate: string
  dailyAttendance: DailyAttendance[]
  dashboard: DashboardAttendance
  latestScan: { attendanceId: number; expiresAt: number } | null
  reader: ReaderStatus
  scan: ScanResult | null
  readerTaps: { uid: string | null; tappedAt: string }[]
  registration: Registration | null
}

export type LoginInput = { username: string; password: string; remember: boolean }
export type SessionStatus = { authenticated: boolean; remembered: boolean }

export type AttendanceApi = {
  listAuditLogs(input: AuditQuery): Promise<AuditPage>
  getAuditLog(code: string): Promise<AuditEntry | null>
  resetSystemLogs(input: DatabaseConfirmation): Promise<void>
  onAuditLogsReset(callback: () => void): () => void
  getTheme(): Promise<'dark' | 'light' | undefined>
  setTheme(input: { theme: 'dark' | 'light'; previous: 'dark' | 'light' }): Promise<void>
  checkSession(): Promise<SessionStatus>
  login(input: LoginInput): Promise<SessionStatus>
  logout(): Promise<void>
  changePassword(input: PasswordChange): Promise<void>
  unlockDeveloper(password: string): Promise<void>
  applyClock(input: ClockInput): Promise<void>
  resetClock(password: string): Promise<number>
  downloadSqlBackup(): Promise<string | null>
  selectDatabaseBackup(input: { filename?: string }): Promise<BackupSelection | null>
  discardDatabaseBackup(token: string): Promise<void>
  restoreDatabaseBackup(input: { token: string; password: string }): Promise<BackupRestoreResult>
  getDatabaseManagement(): Promise<DatabaseManagement>
  chooseBackupFolder(): Promise<boolean>
  resetBackupFolder(): Promise<void>
  openBackupFolder(): Promise<void>
  createDatabaseBackup(): Promise<string>
  downloadDatabaseBackup(filename: string): Promise<boolean>
  deleteDatabaseBackup(input: { filename: string; password: string }): Promise<void>
  resetDatabase(input: DatabaseConfirmation & { kind: 'attendance' | 'database' }): Promise<void>
  getDisplaySettings(): Promise<DisplaySettings>
  setDisplaySettings(mode: WindowMode): Promise<DisplaySettings>
  getReportGenerationSettings(): Promise<ReportGenerationSettings>
  setReportGenerationSettings(settings: ReportGenerationSettings): Promise<ReportGenerationSettings>
  snapshot(): Promise<Snapshot>
  saveAttendee(input: AttendeeInput): Promise<AttendeeSaveResult>
  setAttendeeStatus(input: { ids: number[]; status: AttendeeStatus }): Promise<void>
  deleteAttendees(ids: number[]): Promise<void>
  saveSchedule(input: ScheduleInput): Promise<void>
  deleteSchedule(id: number): Promise<void>
  saveCalendarEvent(input: CalendarEventInput): Promise<void>
  deleteCalendarEvent(id: number): Promise<void>
  startRegistration(input: { key: string; attempt: string; attendeeId?: number }): Promise<void>
  cancelRescan(input: { key: string; attempt: string }): Promise<void>
  cancelRegistration(key: string): Promise<void>
  checkReader(): Promise<ReaderStatus>
  reconnectReader(): Promise<ReaderStatus>
  attendeeAttendance(filters: AttendeeAttendanceFilters): Promise<AttendeeAttendanceRecord[]>
  onReaderStatus(callback: (status: ReaderStatus) => void): () => void
  report(filters: ReportFilters): Promise<Report>
  exportReport(filters: ReportFilters): Promise<boolean>
  ojtReportWeeks(): Promise<OjtWeek[]>
  ojtWeeklyReport(from: string): Promise<OjtWeeklyReport>
  downloadOjtWeeklyReport(from: string): Promise<OjtIssuance | null>
  cutoffReportPeriods(): Promise<CutoffPeriod[]>
  cutoffAttendanceReport(input: { filter: CutoffFilter; from: string }): Promise<CutoffReport>
  downloadCutoffAttendanceReport(input: { filter: CutoffFilter; from: string }): Promise<CutoffIssuance | null>
  verifyOjtReport(reference: string): Promise<ReportVerification | null>
  viewIssuedOjtPdf(reference: string): Promise<void>
  downloadIssuedOjtPdf(reference: string): Promise<boolean>
  onChange(callback: () => void): () => void
}
