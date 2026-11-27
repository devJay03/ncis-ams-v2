export type Student = { id: number; number: string; name: string; uid: string | null }
export type ClassGroup = { id: number; subject: string; section: string; studentIds: number[] }
export type Session = { id: number; classId: number; subject: string; section: string; openedAt: string; rosterSize: number; present: number }
export type RecordRow = { sessionId: number; subject: string; section: string; number: string; name: string; tappedAt: string }
export type ReportFilters = { from: string; to: string; subject: string; section: string }
export type Report = { rows: RecordRow[]; subjects: string[]; sections: string[] }
export type ReaderStatus = { names: string[]; error: string | null }
export type ScanResult = {
  kind: 'recorded' | 'duplicate' | 'unregistered' | 'outside' | 'inactive' | 'registration' | 'error'
  message: string
  uid: string | null
  tappedAt: string
  name?: string
}
export type Registration = { studentId: number; uid: string | null }
export type Snapshot = {
  students: Student[]
  classes: ClassGroup[]
  session: Session | null
  recent: RecordRow[]
  reader: ReaderStatus
  scan: ScanResult | null
  readerTaps: { uid: string | null; tappedAt: string }[]
  registration: Registration | null
}

export type AttendanceApi = {
  snapshot(): Promise<Snapshot>
  saveStudent(input: { id?: number; number: string; name: string }): Promise<void>
  saveClass(input: { id?: number; subject: string; section: string; studentIds: number[] }): Promise<void>
  openSession(classId: number): Promise<void>
  closeSession(sessionId: number): Promise<void>
  startRegistration(studentId: number): Promise<void>
  cancelRegistration(): Promise<void>
  confirmRegistration(input: { studentId: number; uid: string }): Promise<void>
  revokeCard(studentId: number): Promise<void>
  reconnectReader(): Promise<void>
  report(filters: ReportFilters): Promise<Report>
  exportReport(filters: ReportFilters): Promise<boolean>
  onChange(callback: () => void): () => void
}
