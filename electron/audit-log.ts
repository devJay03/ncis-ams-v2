import { randomInt } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import { defaultAuditSort, type AuditAction, type AuditEntry, type AuditFields, type AuditPage, type AuditQuery,
  type AuditRow, type AuditSortField } from '../shared/audit'
import { defaultTablePageSize, tablePageRange } from '../shared/table-pagination'

export type AuditActor = { actorId: number | null; username: string | null }
export const unknownActor: AuditActor = { actorId: null, username: null }
export type AuditOperation = {
  summary: string
  details: AuditFields
  result: AuditRow['result']
  actor: AuditActor
  developer: boolean
}
export type RunAudit = <T>(action: AuditAction, summary: string, perform: (entry: AuditOperation) => T) => T

const safeFailureMessages = new Set([
  'The administrator password is incorrect.', 'The developer password is incorrect.',
  'The current password is incorrect.', 'Invalid attendance time.', 'Student was not found.',
  'Unlock Developer Mode first.', 'Enter a valid simulation date and time.',
  'Developer Mode is already disabled.', 'Disable Developer Mode before restoring a backup.',
  'Disable Developer Mode before exporting an official report.', 'Disable Developer Mode before issuing an official report.',
  'Choose a location outside the audit database files.', 'Select a separate SQLite backup file.',
  'That backup is no longer available.', 'Select a backup from the current folder.',
  'The file is unreadable or is not a compatible SQLite backup.',
  'The backup selection expired. Select the SQL backup again.',
  'No selected attendees were eligible. Refresh the table and try again.',
  'Only archived attendees can be permanently deleted. Check your selection and try again.',
  'Attendee was not found.', 'Schedule was not found.',
  'A schedule with that title already exists.', 'That title belongs to a deleted schedule. Choose another title.',
  'This schedule is assigned to attendees and cannot be deleted.',
  'An identical holiday or event already exists.', 'This event is unavailable for editing.',
  'This event is unavailable for deletion.', 'That window size does not fit the current display.',
  'There are no eligible OJTs to export for this reporting week.',
  'This reporting week is unavailable.', 'This attendance cutoff is unavailable.',
  'The SQL backup exceeds the 128 MiB backup limit.', 'The SQL backup is incomplete or its checksum does not match.',
  'Select an NCIS-AMS SQL backup for this database version.', 'Select a backup saved as UTF-8 SQL.',
  'Select a SQLite backup created with the current NCIS-AMS database version.',
  'The backup contains invalid data or unsupported SQL. Select an SQL backup created by NCIS-AMS.',
  'The database changed during backup. Close other database connections and try again.',
  'The backup must contain an active administrator account supported by this app.',
  'The database did not pass its integrity and relationship checks.',
  'The matching records have changed. Preview the date range again.', 'This record is no longer in the archive.',
  'Restore the attendee before adding new attendance.', 'Restore the archived attendance before editing it.',
])

export function auditFailure(error: unknown): string {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (safeFailureMessages.has(cause.message)) return cause.message
    const code = (cause as NodeJS.ErrnoException).code
    switch (code) {
      case 'EACCES': case 'EPERM': case 'SQLITE_READONLY': return 'Access to the destination was denied.'
      case 'ENOSPC': case 'SQLITE_FULL': return 'Storage is full.'
      case 'ENOENT': return 'A required file or folder was unavailable.'
      case 'SQLITE_BUSY': case 'SQLITE_LOCKED': return 'The database was busy.'
    }
    if (cause.name === 'ZodError') return 'Request validation failed.'
    if (cause instanceof AuditWriteError) return 'A related audit write failed.'
    if (cause.name === 'TypeError') return 'The backend could not process the request.'
  }
  return 'The backend could not complete the operation.'
}

export class AuditWriteError extends Error {
  constructor(phase: 'start' | 'finish' | 'reset', cause: unknown) {
    super(phase === 'reset' ? 'System logs could not be reset. Existing logs were preserved.' : phase === 'start'
      ? 'The audit log is unavailable. The operation was stopped.'
      : 'The operation ran, but its audit outcome could not be saved. Check the current state before retrying.', { cause })
  }
}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const generateCode = () => Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('')
const rowFields = 'code, timestamp, username, action, summary, result, developer'
const sortColumns: Record<AuditSortField, string> = {
  code: 'code', timestamp: 'timestamp', summary: 'summary COLLATE NOCASE',
}
type StoredRow = Omit<AuditRow, 'developer'> & { developer: number }
const formatRow = (row: StoredRow): AuditRow => ({ ...row, developer: Boolean(row.developer) })

export function auditChanges(previous: AuditFields, next: AuditFields): AuditFields {
  return Object.fromEntries(Object.entries(next).flatMap(([field, value]) =>
    JSON.stringify(previous[field]) === JSON.stringify(value) ? [] : [[field, { Before: previous[field] ?? null, After: value }]]))
}

export class AuditLog {
  private readonly db: Database.Database

  constructor(readonly filename: string, private readonly newCode = generateCode) {
    this.db = new Database(filename)
    try {
      this.db.pragma('journal_mode = WAL')
      this.db.pragma('synchronous = FULL')
      this.db.transaction(() => this.db.exec(`
        CREATE TABLE IF NOT EXISTS audit_entries (
          id INTEGER PRIMARY KEY,
          code TEXT NOT NULL UNIQUE CHECK (length(code) = 6 AND code NOT GLOB '*[^A-Z0-9]*'),
          timestamp TEXT NOT NULL,
          actor_id INTEGER,
          username TEXT,
          action TEXT NOT NULL,
          summary TEXT NOT NULL,
          result TEXT NOT NULL CHECK (result IN ('Succeeded', 'Failed', 'Cancelled', 'Unconfirmed')),
          developer INTEGER NOT NULL CHECK (developer IN (0, 1)),
          details TEXT NOT NULL CHECK (json_valid(details))
        );
        CREATE INDEX IF NOT EXISTS audit_time ON audit_entries (timestamp DESC, id DESC);
        CREATE INDEX IF NOT EXISTS audit_action_time ON audit_entries (action, timestamp DESC, id DESC);
        CREATE TABLE IF NOT EXISTS retired_audit_codes (
          code TEXT PRIMARY KEY CHECK (length(code) = 6 AND code NOT GLOB '*[^A-Z0-9]*')
        ) WITHOUT ROWID;
        CREATE VIRTUAL TABLE IF NOT EXISTS audit_search USING fts5(
          code, username, action, summary, content='audit_entries', content_rowid='id', tokenize='trigram'
        );
        CREATE TRIGGER IF NOT EXISTS audit_search_insert AFTER INSERT ON audit_entries BEGIN
          INSERT INTO audit_search(rowid, code, username, action, summary)
            VALUES (new.id, new.code, new.username, new.action, new.summary);
        END;
        CREATE TRIGGER IF NOT EXISTS audit_search_update AFTER UPDATE OF username, summary ON audit_entries
          WHEN old.username IS NOT new.username OR old.summary IS NOT new.summary BEGIN
          INSERT INTO audit_search(audit_search, rowid, code, username, action, summary)
            VALUES ('delete', old.id, old.code, old.username, old.action, old.summary);
          INSERT INTO audit_search(rowid, code, username, action, summary)
            VALUES (new.id, new.code, new.username, new.action, new.summary);
        END;
        CREATE TRIGGER IF NOT EXISTS audit_search_delete AFTER DELETE ON audit_entries BEGIN
          INSERT INTO audit_search(audit_search, rowid, code, username, action, summary)
            VALUES ('delete', old.id, old.code, old.username, old.action, old.summary);
        END;
      `)).immediate()
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  close() { this.db.close() }

  protectPath(target: string) {
    const resolved = join(realpathSync(dirname(target)), basename(target))
    const candidate = statSync(resolved, { throwIfNoEntry: false })
    const directory = realpathSync(dirname(this.filename))
    const reserved = ['', '-wal', '-shm', '-journal'].map(suffix => join(directory, basename(this.filename) + suffix))
    if (reserved.some(file => {
      if (file.toLowerCase() === resolved.toLowerCase()) return true
      const stat = statSync(file, { throwIfNoEntry: false })
      return candidate && stat && candidate.ino !== 0 && candidate.ino === stat.ino && candidate.dev === stat.dev
    })) throw new Error('Choose a location outside the audit database files.')
  }

  begin(action: AuditAction, operation: AuditOperation) {
    try {
      return this.insert(action, { ...operation, result: 'Unconfirmed' })
    } catch (error) {
      throw new AuditWriteError('start', error)
    }
  }

  private insert(action: AuditAction, operation: AuditOperation) {
    const insert = this.db.prepare(`
      INSERT INTO audit_entries (code, timestamp, actor_id, username, action, summary, result, developer, details)
      SELECT @code, @timestamp, @actorId, @username, @action, @summary, @result, @developer, @details
      WHERE NOT EXISTS (SELECT 1 FROM retired_audit_codes WHERE code = @code)
      ON CONFLICT(code) DO NOTHING
    `)
    const timestamp = new Date().toISOString()
    for (let attempt = 0; attempt < 128; attempt++) {
      const code = this.newCode()
      if (insert.run({ code, timestamp, action, ...operation.actor, summary: operation.summary, result: operation.result,
        developer: Number(operation.developer), details: JSON.stringify(operation.details) }).changes) return code
    }
    throw new Error('Could not allocate a unique audit code.')
  }

  reset(actor: AuditActor, developer: boolean) {
    try {
      return this.db.transaction(() => {
        // Keep only the codes so future entries cannot be mistaken for erased records.
        this.db.exec('INSERT INTO retired_audit_codes (code) SELECT code FROM audit_entries')
        const deleted = this.db.prepare('DELETE FROM audit_entries').run().changes
        this.insert('database', {
          actor, developer, summary: 'Reset System Logs', result: 'Succeeded', details: { 'Deleted records': deleted },
        })
        return deleted
      }).immediate()
    } catch (error) {
      throw new AuditWriteError('reset', error)
    }
  }

  finish(code: string, operation: AuditOperation) {
    try {
      const update = this.db.prepare(`
        UPDATE audit_entries SET timestamp = @timestamp, actor_id = @actorId, username = @username, summary = @summary,
          result = @result, developer = @developer, details = @details WHERE code = @code AND result = 'Unconfirmed'
      `).run({ code, timestamp: new Date().toISOString(), ...operation.actor, summary: operation.summary, result: operation.result,
        developer: Number(operation.developer), details: JSON.stringify(operation.details) })
      // A reset may have erased an asynchronous operation while its dialog or export was in progress.
      if (!update.changes && !this.db.prepare('SELECT 1 FROM retired_audit_codes WHERE code = ?').get(code)) {
        throw new Error('The audit entry could not be finalized.')
      }
    } catch (error) {
      throw new AuditWriteError('finish', error)
    }
  }

  run<T>(action: AuditAction, entry: AuditOperation, perform: (entry: AuditOperation) => T): T {
    const code = this.begin(action, entry)
    const failed = (error: unknown): never => {
      entry.result = 'Failed'
      entry.details['Failure reason'] = auditFailure(error)
      this.finish(code, entry)
      throw error
    }
    let value: T
    try {
      value = perform(entry)
    } catch (error) {
      return failed(error)
    }
    if (value instanceof Promise) {
      return value.then(result => { this.finish(code, entry); return result }, failed) as T
    }
    this.finish(code, entry)
    return value
  }

  list({ search, from, to, action, page, pageSize = defaultTablePageSize, sort = defaultAuditSort }: AuditQuery): AuditPage {
    const escaped = search.replace(/[\\%_]/g, '\\$&')
    const params = { search: `%${escaped}%`, expression: `"${search.replaceAll('"', '""')}"`, action,
      from: from && new Date(`${from}T00:00:00+08:00`).toISOString(),
      to: to && new Date(Date.parse(`${to}T00:00:00+08:00`) + 86_400_000).toISOString() }
    // Trigram search indexes substrings of three or more characters. Short filters use literal LIKE.
    const searchClause = [...search].length >= 3
      ? 'id IN (SELECT rowid FROM audit_search WHERE audit_search MATCH @expression)'
      : `(code LIKE @search ESCAPE '\\' OR username LIKE @search ESCAPE '\\'
        OR summary LIKE @search ESCAPE '\\' OR action LIKE @search ESCAPE '\\')`
    const where = [
      from && 'timestamp >= @from', to && 'timestamp < @to', action && 'action = @action',
      search && searchClause,
    ].filter(Boolean).join(' AND ')
    const clause = where ? `WHERE ${where}` : ''
    const direction = sort.direction === 'ascending' ? 'ASC' : 'DESC'
    return this.db.transaction(() => {
      const total = this.db.prepare(`SELECT count(*) FROM audit_entries ${clause}`).pluck().get(params) as number
      const { page: current, pageCount, limit, offset } = tablePageRange(total, page, pageSize)
      const rows = this.db.prepare(`SELECT ${rowFields} FROM audit_entries ${clause}
        ORDER BY ${sortColumns[sort.field]} ${direction}, id DESC LIMIT @limit OFFSET @offset`)
        .all({ ...params, limit, offset }) as StoredRow[]
      return { rows: rows.map(formatRow), total, page: current, pageCount }
    })()
  }

  get(code: string): AuditEntry | null {
    const row = this.db.prepare(`SELECT ${rowFields}, actor_id AS actorId, details FROM audit_entries WHERE code = ?`)
      .get(code) as (StoredRow & { actorId: number | null; details: string }) | undefined
    if (!row) return null
    const { actorId, details, ...summary } = row
    return { ...formatRow(summary), actorId, details: JSON.parse(details) as AuditFields }
  }
}
