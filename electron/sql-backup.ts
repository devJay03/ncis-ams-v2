import Database from 'better-sqlite3'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import { attendanceClock } from '../shared/attendance-time'
import { isStoredPasswordHash, localPasswordHash } from './password'
import { approvedTables, issuedReportsTable, issuedReportTriggers, schema, schemaV4, schemaV5, schemaV6, schemaV7, schemaVersion, timestampTriggers } from './schema'
import { attendanceContextCleanup, attendanceContextPrefix, sessionStateKey } from './session-state'
import { validateIssuedReportSnapshot } from './issued-ojt-reports'

type Table = typeof approvedTables[number]
type Value = string | bigint | Buffer | null
type Column = { name: string; type: 'INTEGER' | 'TEXT' | 'BLOB' }
type BackupRow = Value[]

const versionHeader = (version: number) => `-- NCIS-AMS SQLite backup, schema version ${version}\n`
const backupHeader = (version: number, definition: string) =>
  versionHeader(version) + 'PRAGMA foreign_keys = ON;\nBEGIN IMMEDIATE;\n' + definition.trim() + '\n'
const backupFooter = (version: number, extraTriggers = '') =>
  `${timestampTriggers.trim()}\n${attendanceContextCleanup.trim()}\n${extraTriggers}PRAGMA user_version = ${version};\nCOMMIT;\n`
const header = backupHeader(schemaVersion, schema)
const footer = backupFooter(schemaVersion, issuedReportTriggers.trim() + '\n')
const legacyFormats = [
  { version: 4, header: backupHeader(4, schemaV4), footer: backupFooter(4) },
  { version: 5, header: backupHeader(5, schemaV5), footer: backupFooter(5, issuedReportTriggers.trim() + '\n') },
  { version: 6, header: backupHeader(6, schemaV6), footer: backupFooter(6, issuedReportTriggers.trim() + '\n') },
  { version: 7, header: backupHeader(7, schemaV7), footer: backupFooter(7, issuedReportTriggers.trim() + '\n') },
]
const checksumLabel = '-- SHA256 '
const maxBytes = 128 * 1024 * 1024
const fileDecoder = new TextDecoder('utf-8', { fatal: true })
const valueDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const restoreError = 'The backup contains invalid data or unsupported SQL. Select an SQL backup created by NCIS-AMS.'
const checksum = (value: string) => createHash('sha256').update(value).digest('hex')
let windowsUserSid: string | undefined

// Only app-owned, portable settings are exported. In particular, remembered
// sign-in tokens and opaque keys retained from legacy databases are excluded.
const identifier = z.number().int()
const historicalRoster = z.strictObject({ id: identifier, number: z.string(), name: z.string() })
const sessionSetting = z.strictObject({
  classes: z.array(z.strictObject({
    id: identifier, subject: z.string(), section: z.string(), studentIds: z.array(identifier),
  })),
  active: z.strictObject({
    id: identifier, classId: identifier, subject: z.string(), section: z.string(), openedAt: z.string(),
    roster: z.array(historicalRoster),
  }).nullish(),
  lastSessionId: identifier.optional(),
  // Older desktop databases can retain the last daily session marker.
  daily: z.strictObject({ id: identifier, openedAt: z.string() }).nullish(),
})
const contextSetting = z.strictObject({
  sessionId: identifier.nullish(),
  subject: z.string().nullish(), section: z.string().nullish(), number: z.string().nullish(),
  name: z.string().nullish(), tappedAt: z.string().nullish(), lastScanAt: z.string().nullish(),
  attendeeType: z.string().nullish(), scheduleTitle: z.string().nullish(),
  scheduledIn: z.string().nullish(), scheduledOut: z.string().nullish(),
  timeInRemark: z.string().nullish(), timeOutRemark: z.string().nullish(),
})

const productionFilters: Partial<Record<Table, string>> = {
  attendances: 'WHERE is_test = 0',
  holidays: 'WHERE is_test = 0',
  images: 'WHERE attendance_id IN (SELECT id FROM attendances WHERE is_test = 0)',
  settings: `WHERE key = '${sessionStateKey}' OR key IN (
    SELECT '${attendanceContextPrefix}' || id FROM attendances WHERE is_test = 0
  )`,
}

function createStagingDatabase() {
  const stage = new Database(':memory:')
  try {
    stage.pragma('foreign_keys = ON')
    stage.exec(schema)
    return stage
  } catch (error) {
    stage.close()
    throw error
  }
}

// The template supplies the canonical column order, including for installations
// upgraded from a version that appended columns in a different order.
function insertLayout(table: Table, columns: Column[]) {
  const prefix = `INSERT INTO ${table} (${columns.map(({ name }) => name).join(', ')}) VALUES (`
  return { columns, prefix, insert: prefix + columns.map(() => '?').join(', ') + ')' }
}

const layouts = (() => {
  const template = createStagingDatabase()
  try {
    return new Map(approvedTables.map(table => {
      const columns = template.pragma(`table_info(${table})`) as Column[]
      return [table, insertLayout(table, columns)]
    }))
  } finally {
    template.close()
  }
})()
const legacyAttendeeLayout = insertLayout('attendees', layouts.get('attendees')!.columns.filter(column => column.name !== 'status'))
const legacyHolidayLayout = insertLayout('holidays', layouts.get('holidays')!.columns.slice(0, 9))

function rows(db: Database.Database, table: Table, productionOnly = false) {
  const { columns } = layouts.get(table)!
  return db.prepare(`
    SELECT ${columns.map(({ name }) => name).join(', ')} FROM ${table}
    ${productionOnly ? productionFilters[table] ?? '' : ''} ORDER BY id
  `).raw().safeIntegers().iterate() as Iterable<BackupRow>
}

function encode(value: Value, column: Column) {
  if (value === null) return 'NULL'
  if (column.type === 'INTEGER' && typeof value === 'bigint') return value.toString()
  if (column.type === 'TEXT' && typeof value === 'string') return `CAST(X'${Buffer.from(value, 'utf8').toString('hex')}' AS TEXT)`
  if (column.type === 'BLOB' && Buffer.isBuffer(value)) return `X'${value.toString('hex')}'`
  throw new Error('An unsupported database value prevented the SQL backup.')
}

function decode(value: string, column: Column): Value {
  if (value === 'NULL') return null
  if (column.type === 'INTEGER' && /^-?(?:0|[1-9]\d{0,18})$/.test(value)) return BigInt(value)
  const match = /^CAST\(X'([\da-f]*)' AS TEXT\)$/.exec(value)
  if (column.type === 'TEXT' && match && match[1].length % 2 === 0) return valueDecoder.decode(Buffer.from(match[1], 'hex'))
  if (column.type === 'BLOB') {
    const blob = /^X'([\da-f]*)'$/.exec(value)
    if (blob && blob[1].length % 2 === 0) return Buffer.from(blob[1], 'hex')
  }
  throw new Error(restoreError)
}

function validateSetting(key: unknown, value: unknown) {
  if (typeof key !== 'string' || typeof value !== 'string') throw new Error(restoreError)
  const format = key === sessionStateKey ? sessionSetting : contextSetting
  const result = format.safeParse(JSON.parse(value))
  if (!result.success) throw new Error(restoreError, { cause: result.error })
}

export function backupFilename(now = new Date()) {
  const { date, time } = attendanceClock(now)
  return `ncis-ams_backup_${date}_${time.replaceAll(':', '')}.sql`
}

export function exportSqlBackup(db: Database.Database) {
  const chunks = [header]
  let bytes = Buffer.byteLength(header + footer) + checksumLabel.length + 65
  for (const [table, { columns, prefix }] of layouts) {
    const keyIndex = columns.findIndex(({ name }) => name === 'key')
    const valueIndex = columns.findIndex(({ name }) => name === 'value')
    const passwordIndex = columns.findIndex(({ name }) => name === 'password')
    for (const row of rows(db, table, true)) {
      if (table === 'users' && !isStoredPasswordHash(row[passwordIndex])) {
        throw new Error('An unrecognized password hash prevented the SQL backup.')
      }
      if (table === 'settings') {
        try {
          validateSetting(row[keyIndex], row[valueIndex])
        } catch (error) {
          const setting = row[keyIndex] === sessionStateKey ? 'session state' : 'attendance context'
          throw new Error(`Invalid ${setting} settings prevented the SQL backup.`, { cause: error })
        }
      }
      const line = prefix + columns.map((column, index) => encode(row[index], column)).join(', ') + ');\n'
      bytes += Buffer.byteLength(line)
      if (bytes > maxBytes) throw new Error('The SQL backup exceeds the 128 MiB backup limit.')
      chunks.push(line)
    }
  }
  const sql = chunks.join('') + footer
  return sql + checksumLabel + checksum(sql) + '\n'
}

export function validateDatabase(db: Database.Database) {
  if (db.pragma('integrity_check', { simple: true }) !== 'ok' || (db.pragma('foreign_key_check') as unknown[]).length) {
    throw new Error('The database did not pass its integrity and relationship checks.')
  }
}

export function validateSnapshot(stage: Database.Database, complete = false) {
  validateDatabase(stage)
  const users = stage.prepare('SELECT id, username, password, role, is_active AS active FROM users').safeIntegers()
  let canSignIn = false
  for (const user of users.iterate() as Iterable<{ id: bigint; username: string; password: string; role: string; active: bigint }>) {
    if (!isStoredPasswordHash(user.password)) throw new Error(restoreError)
    if (user.role === 'admin' && user.active === 1n && user.id > 0n && user.id <= BigInt(Number.MAX_SAFE_INTEGER) &&
        localPasswordHash.test(user.password) && user.username === user.username.trim() &&
        user.username.length > 0 && user.username.length <= 160) canSignIn = true
  }
  if (!canSignIn) throw new Error('The backup must contain an active administrator account supported by this app.')
  if (!complete && (stage.prepare('SELECT 1 FROM attendances WHERE is_test <> 0 LIMIT 1').get() ||
      stage.prepare('SELECT 1 FROM holidays WHERE is_test <> 0 LIMIT 1').get())) throw new Error(restoreError)
  for (const issue of stage.prepare(`
    SELECT snapshot, period_from AS "from", period_to AS "to", ojt_count AS count FROM issued_reports
  `).iterate() as Iterable<{ snapshot: string; from: string; to: string; count: number }>) {
    try {
      validateIssuedReportSnapshot(issue.snapshot, issue.from, issue.to, issue.count)
    } catch {
      throw new Error('The backup contains an invalid issued report snapshot.')
    }
  }
  const allowedContext = stage.prepare('SELECT 1 FROM attendances WHERE id = ? AND ? || id = ?')
  for (const { key, value } of stage.prepare('SELECT key, value FROM settings').iterate() as Iterable<{ key: string; value: string }>) {
    if (complete && key !== sessionStateKey && !key.startsWith(attendanceContextPrefix)) continue
    if (key !== sessionStateKey) {
      const id = key.startsWith(attendanceContextPrefix) ? key.slice(attendanceContextPrefix.length) : ''
      if (!/^-?(?:0|[1-9]\d{0,18})$/.test(id) || !allowedContext.get(BigInt(id), attendanceContextPrefix, key)) {
        throw new Error(restoreError)
      }
    }
    validateSetting(key, value)
  }
}

export function stageSqlBackup(source: string): Database.Database {
  const content = source.replaceAll('\r\n', '\n')
  if (Buffer.byteLength(content) > maxBytes) throw new Error('The SQL backup exceeds the 128 MiB backup limit.')
  const legacy = legacyFormats.find(format => content.startsWith(versionHeader(format.version)))
  if (!legacy && !content.startsWith(versionHeader(schemaVersion))) {
    throw new Error('Select an NCIS-AMS SQL backup for this database version.')
  }
  const expectedHeader = legacy?.header ?? header
  const expectedFooter = legacy?.footer ?? footer
  const checksumAt = content.lastIndexOf('\n' + checksumLabel) + 1
  const payload = content.slice(0, checksumAt)
  if (!checksumAt || content.slice(checksumAt).trimEnd() !== checksumLabel + checksum(payload)) {
    throw new Error('The SQL backup is incomplete or its checksum does not match.')
  }
  if (!payload.startsWith(expectedHeader) || !payload.endsWith(expectedFooter)) throw new Error(restoreError)

  const stage = createStagingDatabase()
  try {
    stage.transaction(() => {
      const importLayouts = new Map(layouts)
      if (legacy && legacy.version < 7) importLayouts.set('holidays', legacyHolidayLayout)
      if (legacy && legacy.version < 6) importLayouts.set('attendees', legacyAttendeeLayout)
      if (legacy?.version === 4) importLayouts.delete(issuedReportsTable)
      const statements = new Map([...importLayouts].map(([table, layout]) => [table, stage.prepare(layout.insert)]))
      const end = payload.length - expectedFooter.length
      let start = expectedHeader.length
      while (start < end) {
        const newline = payload.indexOf('\n', start)
        if (newline < 0 || newline >= end) throw new Error(restoreError)
        const line = payload.slice(start, newline)
        start = newline + 1
        const table = /^INSERT INTO ([a-z_]+) /.exec(line)?.[1] as Table
        const layout = importLayouts.get(table)
        if (!layout || !line.startsWith(layout.prefix) || !line.endsWith(');')) {
          throw new Error(restoreError)
        }
        const values = line.slice(layout.prefix.length, -2).split(', ')
        if (values.length !== layout.columns.length) throw new Error(restoreError)
        // Imported text is parsed into values. The app only executes its own
        // fixed schema and parameterized statements, even with a valid checksum.
        statements.get(table)!.run(...layout.columns.map((column, index) => decode(values[index], column)))
      }
      validateSnapshot(stage)
    })()
    return stage
  } catch (error) {
    stage.close()
    if (error instanceof Error && error.constructor === Error) throw error
    throw new Error(restoreError, { cause: error })
  }
}

export async function readSqlBackup(filename: string) {
  const input = await open(filename, 'r')
  try {
    const stat = await input.stat()
    if (!stat.isFile()) throw new Error('Select a regular SQL backup file.')
    if (stat.size > maxBytes) throw new Error('The SQL backup exceeds the 128 MiB backup limit.')
    const buffer = Buffer.allocUnsafe(stat.size + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await input.read(buffer, length, buffer.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length !== stat.size) throw new Error('The backup file changed while reading it. Select it again.')
    let sql: string
    try {
      sql = fileDecoder.decode(buffer.subarray(0, length))
    } catch {
      throw new Error('Select a backup saved as UTF-8 SQL.')
    }
    return stageSqlBackup(sql)
  } finally {
    await input.close()
  }
}

export function protectWindowsBackup(filename: string) {
  if (process.platform !== 'win32') return
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
  try {
    if (!windowsUserSid) {
      const user = execFileSync(join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
        encoding: 'utf8', windowsHide: true, timeout: 10_000,
      })
      windowsUserSid = /"(S-\d+(?:-\d+)+)"\s*$/.exec(user)?.[1]
    }
    if (!windowsUserSid) throw new Error('The current Windows account SID is unavailable.')
    // The handle still refers to an empty file. Strip inherited permissions
    // before writing data, then keep the file's ACL when renaming it.
    execFileSync(join(system, 'icacls.exe'), [filename, '/grant:r', `*${windowsUserSid}:(F)`, '/inheritance:r'], {
      windowsHide: true, timeout: 10_000,
    })
  } catch (error) {
    throw new Error('Windows could not protect the backup at this location. Choose a private folder on an NTFS drive.', { cause: error })
  }
}

export function writeSqlBackup(filename: string, sql: string) {
  const temporary = join(dirname(filename), `.${basename(filename)}.${randomUUID()}.tmp`)
  const descriptor = openSync(temporary, 'wx', 0o600)
  try {
    try {
      protectWindowsBackup(temporary)
      writeFileSync(descriptor, sql, 'utf8')
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
    renameSync(temporary, filename)
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch (cleanupError) {
      console.error('Could not remove the temporary SQL backup', temporary, cleanupError)
    }
    throw error
  }
}

export function restoreSqlBackup(db: Database.Database, stage: Database.Database, recoveryFile: string) {
  let recoverySaved = false
  try {
    mkdirSync(dirname(recoveryFile), { recursive: true, mode: 0o700 })
    db.transaction(() => {
      // Hold the write lock while taking the recovery snapshot and applying the replacement.
      // Reading through this connection includes committed changes in the WAL.
      const recovery = exportSqlBackup(db)
      stageSqlBackup(recovery).close()
      writeSqlBackup(recoveryFile, recovery)
      recoverySaved = true
      replaceBackupData(db, stage, false)
    }).immediate()
  } catch (error) {
    throw new Error(recoverySaved
      ? `Restore failed and rolled back. ${error instanceof IssuanceConflict ? error.message + ' ' : ''}The recovery file is ${basename(recoveryFile)}.`
      : 'The recovery backup could not be created. Restore was canceled.', { cause: error })
  }
}

export function validateBackupSchema(db: Database.Database) {
  const tables = db.pragma('table_list') as { schema: string; name: string; type: string }[]
  const version = db.pragma('user_version', { simple: true })
  if (version !== schemaVersion && version !== 7) {
    throw new Error('Select a SQLite backup created with the current NCIS-AMS database version.')
  }
  for (const [table, { columns }] of layouts) {
    const actual = db.pragma(`table_xinfo(${table})`) as (Column & { hidden: number })[]
    if (!tables.some(entry => entry.schema === 'main' && entry.name === table && entry.type === 'table') ||
        actual.length !== columns.length || !columns.every(column =>
          actual.some(other => other.name === column.name && other.type.toUpperCase() === column.type && other.hidden === 0))) {
      throw new Error(`The SQLite backup has an incompatible ${table} table.`)
    }
  }
}

export function replaceBackupData(db: Database.Database, stage: Database.Database, complete: boolean) {
  if (complete) clearIssuedReports(db)
  for (const table of [...approvedTables].reverse()) {
    if (table !== issuedReportsTable) db.prepare(`DELETE FROM ${table}`).run()
  }
  for (const [table, { insert }] of layouts) {
    if (!complete && table === issuedReportsTable) continue
    const save = db.prepare(insert)
    for (const row of rows(stage, table)) save.run(...row)
  }
  if (!complete) mergeIssuedReports(db, stage)
  validateDatabase(db)
}

export function clearIssuedReports(db: Database.Database) {
  // The delete guard remains installed for application writes. DDL and deletes
  // here run in the same transaction and roll back together.
  db.exec('DROP TRIGGER IF EXISTS ncis_issued_reports_no_delete; DELETE FROM issued_reports;')
  db.exec(issuedReportTriggers.replaceAll('CREATE TRIGGER ', 'CREATE TRIGGER IF NOT EXISTS '))
}

export class IssuanceConflict extends Error {}

function mergeIssuedReports(db: Database.Database, stage: Database.Database) {
  // Local IDs are storage keys. The reference is the immutable identity across backups.
  const columns = layouts.get(issuedReportsTable)!.columns.filter(column => column.name !== 'id')
  const names = columns.map(column => column.name).join(', ')
  const referenceIndex = columns.findIndex(column => column.name === 'reference_code')
  const find = db.prepare(`SELECT ${names} FROM issued_reports WHERE reference_code = ?`).raw().safeIntegers()
  const insert = db.prepare(`INSERT INTO issued_reports (${names}) VALUES (${columns.map(() => '?').join(', ')})`)
  for (const backupRow of rows(stage, issuedReportsTable)) {
    const values = backupRow.slice(1)
    const existing = find.get(values[referenceIndex]) as BackupRow | undefined
    if (!existing) insert.run(...values)
    else if (!values.every((value, index) => Buffer.isBuffer(value)
      ? Buffer.isBuffer(existing[index]) && value.equals(existing[index] as Buffer)
      : value === existing[index])) {
      throw new IssuanceConflict('The backup contains a conflicting issued report reference.')
    }
  }
}
