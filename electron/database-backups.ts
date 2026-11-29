import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { BackupEntry, BackupOperation, DatabaseManagement } from '../shared/settings'
import type { AttendanceDatabase } from './database'
import type { DesktopPreferences } from './desktop-preferences'
import { protectWindowsBackup, validateBackupSchema, validateDatabase, validateSnapshot } from './sql-backup'

const historyName = /^ncis-ams_(manual|attendance-reset|database-reset|restore|sql-import|developer-reset)_(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z)_[\da-f-]{36}\.sqlite3$/

function checkFolder(folder: string) {
  try {
    const resolved = realpathSync(folder)
    if (!statSync(resolved).isDirectory()) throw new Error('The path is not a folder.')
    const probe = join(resolved, '.ncis-write-test-' + randomUUID())
    const descriptor = openSync(probe, 'wx', 0o600)
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
      rmSync(probe)
    }
    return resolved
  } catch (error) {
    throw new Error(`The backup folder is unavailable or cannot be written to. Check access to ${folder}.`, { cause: error })
  }
}

function writeVerifiedBackup(destination: string, snapshot: (temp: string) => void) {
  const temporary = join(dirname(destination), '.ncis-backup-' + randomUUID() + '.tmp')
  closeSync(openSync(temporary, 'wx', 0o600))
  try {
    protectWindowsBackup(temporary)
    snapshot(temporary)
    const check = new Database(temporary, { readonly: true, fileMustExist: true })
    try {
      validateDatabase(check)
      validateBackupSchema(check)
    } finally {
      check.close()
    }
    const written = openSync(temporary, 'r+')
    try {
      fsyncSync(written)
    } finally {
      closeSync(written)
    }
    renameSync(temporary, destination)
  } finally {
    rmSync(temporary, { force: true })
  }
}

function readHistory(folder: string): BackupEntry[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap(file => {
    const match = historyName.exec(file.name)
    if (!file.isFile() || !match) return []
    const date = match[2].slice(0, 11) + match[2].slice(11, 19).replaceAll('-', ':') + match[2].slice(19)
    if (!Number.isFinite(Date.parse(date))) return []
    try {
      const stat = lstatSync(join(folder, file.name))
      return stat.isFile() ? [{ filename: file.name, date, size: stat.size, operation: match[1] as BackupOperation }] : []
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }).sort((left, right) => right.date.localeCompare(left.date) || left.filename.localeCompare(right.filename))
}

export class DatabaseBackups {
  private readonly defaultFolder: string

  constructor(private db: AttendanceDatabase, private databasePath: string, private preferences: DesktopPreferences,
    private protectAuditPath?: (path: string) => void) {
    this.defaultFolder = join(dirname(databasePath), 'backups')
  }

  get folder() { return this.preferences.current.backupFolder ?? this.defaultFolder }

  checkedFolder() {
    if (!this.preferences.current.backupFolder) {
      try {
        mkdirSync(this.defaultFolder, { recursive: true, mode: 0o700 })
      } catch (error) {
        throw new Error(`The default backup folder could not be created at ${this.defaultFolder}.`, { cause: error })
      }
    }
    return checkFolder(this.folder)
  }

  setFolder(folder?: string) {
    const validated = folder ? checkFolder(folder) : undefined
    if (!validated) {
      mkdirSync(this.defaultFolder, { recursive: true, mode: 0o700 })
      checkFolder(this.defaultFolder)
    }
    this.preferences.save({ backupFolder: validated })
  }

  management(): DatabaseManagement {
    const size = [this.databasePath, this.databasePath + '-wal'].reduce((bytes, file) =>
      bytes + (statSync(file, { throwIfNoEntry: false })?.size ?? 0), 0)
    const state = { ...this.db.managementCounts(), size, folder: this.folder,
      defaultFolder: this.preferences.current.backupFolder === undefined,
      lastBackupDate: this.preferences.current.lastBackupDate ?? null }
    try {
      const backups = readHistory(this.checkedFolder())
      const latest = backups[0]?.date
      return { ...state, backups, lastBackupDate: latest && (!state.lastBackupDate || latest > state.lastBackupDate)
        ? latest : state.lastBackupDate, folderError: null }
    } catch (error) {
      return { ...state, backups: [], folderError: (error as Error).message }
    }
  }

  create(operation: BackupOperation, onWritten?: (filename: string) => void) {
    const date = new Date().toISOString()
    const timestamp = date.replaceAll(':', '-')
    const filename = `ncis-ams_${operation}_${timestamp}_${randomUUID()}.sqlite3`
    try {
      writeVerifiedBackup(join(this.checkedFolder(), filename), target => this.db.backupTo(target))
      onWritten?.(filename)
      this.preferences.save({ lastBackupDate: date })
      return filename
    } catch (error) {
      throw new Error(`Backup failed. ${(error as Error).message}`, { cause: error })
    }
  }

  historyFile(filename: string) {
    if (!historyName.test(filename)) throw new Error('Select a backup from the current folder.')
    const target = join(this.checkedFolder(), filename)
    if (!lstatSync(target, { throwIfNoEntry: false })?.isFile()) throw new Error('That backup is no longer available.')
    return target
  }

  private isLiveFile(path: string) {
    const candidate = statSync(path, { throwIfNoEntry: false })
    return [this.databasePath, this.databasePath + '-wal', this.databasePath + '-shm', this.preferences.filename].some(file => {
      const stat = statSync(file, { throwIfNoEntry: false })
      return candidate && stat && candidate.ino !== 0 && stat.ino === candidate.ino && stat.dev === candidate.dev
    })
  }

  open(source: string) {
    let stage: Database.Database | undefined
    try {
      this.protectAuditPath?.(source)
      if (!statSync(source).isFile() || this.isLiveFile(source)) throw new Error('Select a separate SQLite backup file.')
      stage = new Database(source, { readonly: true, fileMustExist: true })
      stage.pragma('trusted_schema = OFF')
      stage.exec('BEGIN')
      validateBackupSchema(stage)
      validateSnapshot(stage, true)
      return stage
    } catch (error) {
      stage?.close()
      if (error instanceof Error && error.constructor === Error) throw error
      throw new Error('The file is unreadable or is not a compatible SQLite backup.', { cause: error })
    }
  }

  download(filename: string, destination: string) {
    const source = this.historyFile(filename)
    const target = join(realpathSync(dirname(destination)), basename(destination))
    this.protectAuditPath?.(target)
    if (this.isLiveFile(target) || historyName.test(basename(target)) && statSync(target, { throwIfNoEntry: false })) {
      throw new Error('Choose a new filename or a location outside the backup history.')
    }
    const stage = this.open(source)
    try {
      stage.exec('ROLLBACK')
      writeVerifiedBackup(target, temp => stage.prepare('VACUUM INTO ?').run(temp))
    } finally {
      stage.close()
    }
  }

  delete(filename: string) {
    const target = this.historyFile(filename)
    this.protectAuditPath?.(target)
    rmSync(target)
  }
}
