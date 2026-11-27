import Database from 'better-sqlite3'
import type { ClassGroup, RecordRow, Report, ReportFilters, ScanResult, Session, Student } from '../shared/attendance'

const schema = `
  CREATE TABLE students (
    id INTEGER PRIMARY KEY,
    number TEXT NOT NULL COLLATE NOCASE UNIQUE,
    name TEXT NOT NULL
  );
  CREATE TABLE classes (
    id INTEGER PRIMARY KEY,
    subject TEXT NOT NULL COLLATE NOCASE,
    section TEXT NOT NULL COLLATE NOCASE,
    UNIQUE (subject, section)
  );
  CREATE TABLE class_roster (
    class_id INTEGER NOT NULL REFERENCES classes(id),
    student_id INTEGER NOT NULL REFERENCES students(id),
    PRIMARY KEY (class_id, student_id)
  );
  CREATE TABLE cards (
    id INTEGER PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES students(id),
    uid TEXT NOT NULL,
    assigned_at TEXT NOT NULL,
    revoked_at TEXT
  );
  CREATE UNIQUE INDEX active_card_uid ON cards(uid) WHERE revoked_at IS NULL;
  CREATE UNIQUE INDEX active_student_card ON cards(student_id) WHERE revoked_at IS NULL;
  CREATE TABLE sessions (
    id INTEGER PRIMARY KEY,
    class_id INTEGER NOT NULL REFERENCES classes(id),
    subject TEXT NOT NULL,
    section TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    closed_at TEXT
  );
  CREATE UNIQUE INDEX active_session ON sessions((1)) WHERE closed_at IS NULL;
  CREATE TABLE session_roster (
    session_id INTEGER NOT NULL REFERENCES sessions(id),
    student_id INTEGER NOT NULL REFERENCES students(id),
    number TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (session_id, student_id)
  );
  CREATE TABLE attendance (
    session_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    tapped_at TEXT NOT NULL,
    PRIMARY KEY (session_id, student_id),
    FOREIGN KEY (session_id, student_id) REFERENCES session_roster(session_id, student_id)
  );
  CREATE INDEX attendance_by_time ON attendance(tapped_at);
`

const attendanceRows = `
  SELECT a.session_id AS sessionId, s.subject, s.section, r.number, r.name, a.tapped_at AS tappedAt
  FROM attendance a
  JOIN sessions s ON s.id = a.session_id
  JOIN session_roster r ON r.session_id = a.session_id AND r.student_id = a.student_id
`

export class AttendanceDatabase {
  private readonly db: Database.Database

  constructor(filename: string) {
    this.db = new Database(filename)
    this.db.pragma('foreign_keys = ON')
    this.db.pragma('journal_mode = WAL')
    const version = this.db.pragma('user_version', { simple: true })
    if (version === 0) {
      this.db.transaction(() => {
        this.db.exec(schema)
        this.db.pragma('user_version = 1')
      })()
    } else if (version !== 1) {
      this.db.close()
      throw new Error('This database was created by a different version of RFID Attendance.')
    }
  }

  close() {
    this.db.close()
  }

  snapshot() {
    const students = this.db.prepare(`
      SELECT s.id, s.number, s.name, c.uid FROM students s
      LEFT JOIN cards c ON c.student_id = s.id AND c.revoked_at IS NULL
      ORDER BY s.name COLLATE NOCASE, s.number
    `).all() as Student[]
    const groups = this.db.prepare('SELECT id, subject, section FROM classes ORDER BY subject, section').all() as Omit<ClassGroup, 'studentIds'>[]
    const memberships = this.db.prepare('SELECT class_id, student_id FROM class_roster ORDER BY student_id').all() as { class_id: number; student_id: number }[]
    const studentIdsByClass = new Map<number, number[]>()
    for (const { class_id, student_id } of memberships) {
      const studentIds = studentIdsByClass.get(class_id) ?? []
      studentIds.push(student_id)
      studentIdsByClass.set(class_id, studentIds)
    }
    const classes = groups.map(group => ({ ...group, studentIds: studentIdsByClass.get(group.id) ?? [] }))
    const session = this.db.prepare(`
      SELECT id, class_id AS classId, subject, section, opened_at AS openedAt,
        (SELECT count(*) FROM session_roster WHERE session_id = sessions.id) AS rosterSize,
        (SELECT count(*) FROM attendance WHERE session_id = sessions.id) AS present
      FROM sessions WHERE closed_at IS NULL
    `).get() as Session | undefined
    const recent = session ? this.db.prepare(`${attendanceRows}
      WHERE a.session_id = ? ORDER BY a.tapped_at DESC, a.student_id DESC LIMIT 12
    `).all(session.id) as RecordRow[] : []
    return { students, classes, session: session ?? null, recent }
  }

  saveStudent({ id, number, name }: { id?: number; number: string; name: string }) {
    const exists = this.db.prepare('SELECT id FROM students WHERE number = ? AND id IS NOT ?').get(number, id ?? null)
    if (exists) throw new Error('That student number is already in use.')
    if (!id) {
      this.db.prepare('INSERT INTO students (number, name) VALUES (?, ?)').run(number, name)
      return
    }
    if (!this.db.prepare('UPDATE students SET number = ?, name = ? WHERE id = ?').run(number, name, id).changes) {
      throw new Error('Student was not found.')
    }
  }

  saveClass({ id, subject, section, studentIds }: { id?: number; subject: string; section: string; studentIds: number[] }) {
    this.db.transaction(() => {
      if (this.db.prepare('SELECT id FROM classes WHERE subject = ? AND section = ? AND id IS NOT ?').get(subject, section, id ?? null)) {
        throw new Error('A class with that subject and section already exists.')
      }
      let classId = id
      if (classId) {
        if (!this.db.prepare('UPDATE classes SET subject = ?, section = ? WHERE id = ?').run(subject, section, classId).changes) {
          throw new Error('Class was not found.')
        }
        this.db.prepare('DELETE FROM class_roster WHERE class_id = ?').run(classId)
      } else {
        classId = Number(this.db.prepare('INSERT INTO classes (subject, section) VALUES (?, ?)').run(subject, section).lastInsertRowid)
      }
      const add = this.db.prepare('INSERT INTO class_roster (class_id, student_id) VALUES (?, ?)')
      for (const studentId of new Set(studentIds)) add.run(classId, studentId)
    })()
  }

  hasActiveSession() {
    return Boolean(this.db.prepare('SELECT 1 FROM sessions WHERE closed_at IS NULL').get())
  }

  openSession(classId: number) {
    this.db.transaction(() => {
      if (this.hasActiveSession()) throw new Error('End the active session before opening another.')
      if (!this.db.prepare('SELECT 1 FROM class_roster WHERE class_id = ? LIMIT 1').get(classId)) {
        throw new Error('Add at least one student to the class roster first.')
      }
      const sessionId = this.db.prepare(`
        INSERT INTO sessions (class_id, subject, section, opened_at)
        SELECT id, subject, section, ? FROM classes WHERE id = ?
      `).run(new Date().toISOString(), classId).lastInsertRowid
      this.db.prepare(`
        INSERT INTO session_roster (session_id, student_id, number, name)
        SELECT ?, s.id, s.number, s.name FROM class_roster r JOIN students s ON s.id = r.student_id
        WHERE r.class_id = ?
      `).run(sessionId, classId)
    })()
  }

  closeSession(sessionId: number) {
    if (!this.db.prepare('UPDATE sessions SET closed_at = ? WHERE id = ? AND closed_at IS NULL')
      .run(new Date().toISOString(), sessionId).changes) throw new Error('This session has already ended.')
  }

  assertStudent(studentId: number) {
    if (!this.db.prepare('SELECT 1 FROM students WHERE id = ?').get(studentId)) throw new Error('Student was not found.')
  }

  revokeCard(studentId: number, at = new Date().toISOString()) {
    this.db.prepare('UPDATE cards SET revoked_at = ? WHERE student_id = ? AND revoked_at IS NULL').run(at, studentId)
  }

  assignCard(studentId: number, uid: string) {
    this.db.transaction(() => {
      const owner = this.db.prepare(`
        SELECT s.id, s.name FROM cards c JOIN students s ON s.id = c.student_id
        WHERE c.uid = ? AND c.revoked_at IS NULL
      `).get(uid) as { id: number; name: string } | undefined
      if (owner?.id === studentId) return
      if (owner) throw new Error(`That card is already assigned to ${owner.name}.`)
      const at = new Date().toISOString()
      this.revokeCard(studentId, at)
      this.db.prepare('INSERT INTO cards (student_id, uid, assigned_at) VALUES (?, ?, ?)').run(studentId, uid, at)
    })()
  }

  recordTap(uid: string, tappedAt: string): ScanResult {
    const base = { uid, tappedAt }
    return this.db.transaction((): ScanResult => {
      const session = this.db.prepare('SELECT id FROM sessions WHERE closed_at IS NULL').get() as { id: number } | undefined
      if (!session) return { ...base, kind: 'inactive', message: 'No active session' }
      const student = this.db.prepare(`
        SELECT s.id, s.name FROM cards c JOIN students s ON s.id = c.student_id
        WHERE c.uid = ? AND c.revoked_at IS NULL
      `).get(uid) as { id: number; name: string } | undefined
      if (!student) return { ...base, kind: 'unregistered', message: 'Unregistered card' }
      const roster = this.db.prepare('SELECT name FROM session_roster WHERE session_id = ? AND student_id = ?')
        .get(session.id, student.id) as { name: string } | undefined
      if (!roster) return { ...base, kind: 'outside', message: 'Student is outside this class roster', name: student.name }
      const row = this.db.prepare(`
        INSERT INTO attendance (session_id, student_id, tapped_at) VALUES (?, ?, ?)
        ON CONFLICT (session_id, student_id) DO NOTHING
      `).run(session.id, student.id, tappedAt)
      return row.changes
        ? { ...base, kind: 'recorded', message: 'Attendance recorded', name: roster.name }
        : { ...base, kind: 'duplicate', message: 'Already recorded', name: roster.name }
    })()
  }

  report(filters: ReportFilters): Report {
    const beginning = (date: string, offset: number) => {
      const local = new Date(`${date}T00:00:00`)
      if (offset) local.setDate(local.getDate() + offset)
      return local.toISOString()
    }
    const rows = this.db.prepare(`${attendanceRows}
      WHERE (@from IS NULL OR a.tapped_at >= @from) AND (@to IS NULL OR a.tapped_at < @to)
        AND (@subject = '' OR s.subject = @subject COLLATE NOCASE)
        AND (@section = '' OR s.section = @section COLLATE NOCASE)
      ORDER BY a.tapped_at DESC, a.session_id DESC, a.student_id DESC
    `).all({
      ...filters,
      from: filters.from ? beginning(filters.from, 0) : null,
      to: filters.to ? beginning(filters.to, 1) : null,
    }) as RecordRow[]
    const subjects = (this.db.prepare('SELECT DISTINCT subject COLLATE NOCASE AS value FROM sessions ORDER BY value').all() as { value: string }[]).map(row => row.value)
    const sections = (this.db.prepare('SELECT DISTINCT section COLLATE NOCASE AS value FROM sessions ORDER BY value').all() as { value: string }[]).map(row => row.value)
    return { rows, subjects, sections }
  }
}
