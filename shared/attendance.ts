import type { ScheduleInput, ScheduleRow } from './schedule'
import type { AttendeeInput, AttendeeRow, AttendeeSaveResult, AttendeeType, Registration } from './attendee'
import type { BackupRestoreResult, BackupSelection, ClockInput, ClockState, PasswordChange } from './settings'
import type { OjtIssuance, OjtVerification, OjtWeek, OjtWeeklyReport } from './ojt-weekly'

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
}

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
}
export type Snapshot = {
  clock: ClockState
  students: Student[]
  attendees: AttendeeRow[]
  classes: ClassGroup[]
  schedules: ScheduleRow[]
  attendanceDate: string
  dailyAttendance: DailyAttendance[]
  latestAttendanceId: number | null
  reader: ReaderStatus
  scan: ScanResult | null
  readerTaps: { uid: string | null; tappedAt: string }[]
  registration: Registration | null
}

export type LoginInput = { username: string; password: string; remember: boolean }
export type SessionStatus = { authenticated: boolean; remembered: boolean }

export type AttendanceApi = {
  checkSession(): Promise<SessionStatus>
  login(input: LoginInput): Promise<SessionStatus>
  logout(): Promise<void>
  changePassword(input: PasswordChange): Promise<void>
  unlockDeveloper(password: string): Promise<void>
  applyClock(input: ClockInput): Promise<void>
  resetClock(): Promise<number>
  downloadSqlBackup(): Promise<string | null>
  selectSqlBackup(): Promise<BackupSelection | null>
  restoreSqlBackup(token: string): Promise<BackupRestoreResult>
  snapshot(): Promise<Snapshot>
  saveAttendee(input: AttendeeInput): Promise<AttendeeSaveResult>
  deleteAttendee(id: number): Promise<void>
  saveSchedule(input: ScheduleInput): Promise<void>
  deleteSchedule(id: number): Promise<void>
  startRegistration(input: { key: string; attempt: string; attendeeId?: number }): Promise<void>
  cancelRescan(input: { key: string; attempt: string }): Promise<void>
  cancelRegistration(key: string): Promise<void>
  checkReader(): Promise<ReaderStatus>
  reconnectReader(): Promise<ReaderStatus>
  onReaderStatus(callback: (status: ReaderStatus) => void): () => void
  report(filters: ReportFilters): Promise<Report>
  exportReport(filters: ReportFilters): Promise<boolean>
  ojtReportWeeks(): Promise<OjtWeek[]>
  ojtWeeklyReport(from: string): Promise<OjtWeeklyReport>
  downloadOjtWeeklyReport(from: string): Promise<OjtIssuance | null>
  verifyOjtReport(reference: string): Promise<OjtVerification | null>
  viewIssuedOjtPdf(reference: string): Promise<void>
  downloadIssuedOjtPdf(reference: string): Promise<boolean>
  onChange(callback: () => void): () => void
}
