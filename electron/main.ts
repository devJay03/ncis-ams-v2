import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { isLiveAttendanceHash, latestScanDisplayMs, type AttendanceApi, type ScanResult } from '../shared/attendance'
import { attendanceClock } from '../shared/attendance-time'
import { eventTypes } from '../shared/calendar-event'
import { cutoffFilters, cutoffPdfFilename } from '../shared/cutoff-report'
import { printCutoffAttendance } from './cutoff-report-pdf'
import { attendeeStatuses, missingAttendeeCard, type AttendeeSaveResult, type Registration } from '../shared/attendee'
import { scheduleTimeFields } from '../shared/schedule'
import { AttendanceDatabase } from './database'
import { attendanceCsv, dateForFilename } from './csv'
import { ojtPdfFilename, printOjtWeeklyReport } from './ojt-weekly-pdf'
import { newOjtReference } from './issued-ojt-reports'
import { createIssuedPdfViewer } from './issued-pdf-viewer'
import { CardReader } from './reader'
import { Authentication } from './authentication'
import { ApplicationClock, confirmDeveloperPassword } from './application-clock'
import { backupFilename, readSqlBackup, writeSqlBackup } from './sql-backup'
import { DatabaseBackups } from './database-backups'
import { DesktopPreferences, reportGenerationSettings, windowMode } from './desktop-preferences'
import { displaySettings } from './display-settings'
import { auditActions, auditSortFields, type AuditAction } from '../shared/audit'
import { tablePageSizes } from '../shared/table-pagination'
import { tableSortDirections } from '../shared/table-sort'
import { AuditLog, AuditWriteError, auditChanges, unknownActor, type AuditOperation, type RunAudit } from './audit-log'

const page = join(__dirname, '../../dist/index.html')
const devRendererUrl = app.isPackaged ? undefined : process.env.NCIS_DEV_RENDERER_URL
const pageUrl = devRendererUrl ?? pathToFileURL(page).href
const preload = join(__dirname, 'preload.cjs')
type RequestChannel = Exclude<keyof AttendanceApi, 'onChange' | 'onReaderStatus' | 'onAuditLogsReset'>
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const label = z.string().trim().min(1).max(160).regex(/^[^\x00-\x1f\x7f]+$/u)
const scheduleInput = z.object({
  id: id.optional(),
  title: z.string().trim().min(1).regex(/^[^\x00-\x1f\x7f]+$/u),
  times: z.record(z.enum(scheduleTimeFields), z.string().nullable()),
})
const registrationKey = z.uuid()
const attendeeInput = z.object({
  id: id.optional(),
  number: z.string(),
  firstName: z.string(),
  middleInitial: z.string(),
  lastName: z.string(),
  suffix: z.string(),
  scheduleId: z.number(),
  attendeeType: z.string(),
  phoneNumber: z.string(),
  email: z.string(),
  card: z.object({ key: registrationKey, uid: z.string() }).optional(),
})
const date = z.union([z.literal(''), z.iso.date()])
const validateRange = <T extends { from: string; to: string }>(input: T) => !input.from || !input.to || input.from <= input.to
const rangeError = { message: 'The end date must be on or after the start date.' }
const attendeeAttendanceFilters = z.object({ attendeeId: id, from: date, to: date }).refine(validateRange, rangeError)
const calendarEventInput = z.object({
  id: id.optional(), name: z.string(), type: z.enum(eventTypes), startDate: z.iso.date(), endDate: z.iso.date(),
  startTime: z.string().nullable(), endTime: z.string().nullable(),
})
const cutoffReportInput = z.object({ filter: z.enum(cutoffFilters), from: z.iso.date() })
const sqlFilters = [{ name: 'NCIS-AMS SQL backup', extensions: ['sql'] }]
const sqliteFilters = [{ name: 'SQLite database', extensions: ['sqlite3', 'sqlite', 'db', 'bak'] }]
const pdfFilters = [{ name: 'PDF document', extensions: ['pdf'] }]
const reportReference = z.string().max(80)
const password = z.string().max(1024)
const auditAction = z.custom<AuditAction>(value => typeof value === 'string' && Object.hasOwn(auditActions, value))
const credentials = z.object({
  username: z.string().trim().min(1).max(160),
  password: z.string().min(1).max(1024),
  remember: z.boolean(),
})
const filters = z.object({
  from: date,
  to: date,
  subject: z.union([z.literal(''), label]),
  section: z.union([z.literal(''), label]),
}).refine(validateRange, rangeError)

let window: BrowserWindow | null = null
let database: AttendanceDatabase | undefined
let auditDatabase: AuditLog | undefined
let reader: CardReader | undefined
let registration: (Registration & { previousUid: string | null; route: string }) | null = null
let scan: ScanResult | null = null
let scanMode = 0
const readerTaps: { uid: string | null; tappedAt: string }[] = []

const changed = () => {
  if (window && !window.isDestroyed()) window.webContents.send('attendance:changed')
}

function currentRoute() {
  return window?.webContents.getURL().slice(pageUrl.length) ?? ''
}

function start() {
  const dataDirectory = app.getPath('userData')
  mkdirSync(dataDirectory, { recursive: true })
  const databasePath = join(dataDirectory, 'attendance.sqlite3')
  const auditLog = new AuditLog(join(dataDirectory, 'audit_logs.db'))
  auditDatabase = auditLog
  const preferences = new DesktopPreferences(dataDirectory)
  const db = new AttendanceDatabase(databasePath, (action, summary, perform) => runAudit(action, summary, perform),
    () => preferences.reportGeneration)
  database = db
  const backups = new DatabaseBackups(db, databasePath, preferences, path => auditLog.protectPath(path))
  let display: ReturnType<typeof displaySettings>
  const auth = new Authentication(db, process.platform === 'win32' ? safeStorage : undefined)
  const clock = new ApplicationClock()
  const issuedPdfViewer = createIssuedPdfViewer()
  let developerEpoch = 0
  let databaseOperation = false
  let selectionVersion = 0
  let selectedBackup: {
    stage: Awaited<ReturnType<typeof readSqlBackup>>
    session: NonNullable<ReturnType<typeof auth.current>>
    token: string
    complete: boolean
    filename: string
  } | null = null
  auth.restore()

  function auditActor() {
    const session = auth.current()
    return session ? db.auditActor(session.userId) ?? unknownActor : unknownActor
  }

  const newAudit = (summary: string, actor = auditActor()): AuditOperation => ({
    actor, summary, developer: clock.state.unlocked, details: {}, result: 'Succeeded',
  })
  const runAudit: RunAudit = (action, summary, perform) => auditLog.run(action, newAudit(summary), perform)

  if (auth.current()) runAudit('authentication', 'Restored remembered sign-in', () => {})

  let attendanceOpen = false
  function closeAttendance(reason: string, actor = auditActor(), developer = clock.state.unlocked) {
    if (!attendanceOpen) return
    attendanceOpen = false
    auditLog.run('attendance', {
      actor, summary: 'Closed Attendance', developer,
      details: { Reason: reason }, result: 'Succeeded',
    }, () => {})
  }

  function recordNavigation(nextIsAttendance: boolean) {
    if (nextIsAttendance === attendanceOpen) return
    try {
      if (nextIsAttendance && auth.current()) {
        attendanceOpen = true
        runAudit('attendance', 'Opened Attendance', () => {})
      } else if (!nextIsAttendance) closeAttendance('Left the Attendance page')
    } catch (error) {
      console.error('Attendance navigation audit failed', error)
      dialog.showErrorBox('Attendance audit log', 'The Attendance navigation could not be logged.')
    }
  }

  function createBackup(operation: Parameters<typeof backups.create>[0]) {
    return runAudit('backup', 'Created database backup', entry => {
      entry.details['Backup type'] = operation
      return backups.create(operation, filename => { entry.details.Filename = filename })
    })
  }

  function clearBackupSelection() {
    selectionVersion++
    selectedBackup?.stage.close()
    selectedBackup = null
  }

  let latestScan: { attendanceId: number; expiresAt: number; date: string; test: boolean } | null = null

  function clearReaderState({ preserveLatest = false } = {}) {
    scanMode++
    registration = null
    scan = null
    if (!preserveLatest) latestScan = null
    readerTaps.length = 0
  }

  function currentSession() {
    const session = auth.current()
    if (!session) {
      attendanceOpen = false
      issuedPdfViewer.closeAll()
      if (selectedBackup) clearBackupSelection()
      if (clock.state.unlocked) {
        clock.reset()
        clearReaderState()
      }
    }
    return session
  }

  function restoreSession() {
    const session = currentSession()
    if (!session) throw new Error('Sign in as an administrator to restore a backup.')
    if (clock.state.unlocked) throw new Error('Disable Developer Mode before restoring a backup.')
    return session
  }

  function databaseWork<T>(perform: () => T) {
    databaseOperation = true
    scanMode++
    try {
      return perform()
    } finally {
      databaseOperation = false
      scanMode++
    }
  }

  function confirmAdmin(input: string) {
    const session = currentSession()
    if (!session) throw new Error('Sign in as an administrator.')
    db.confirmAdminPassword(session.userId, input)
    return session
  }

  function databaseChanged(authenticated = true) {
    developerEpoch++
    issuedPdfViewer.closeAll()
    clearReaderState()
    if (authenticated) changed()
  }

  const cardReader = new CardReader(status => {
    if (status.state !== 'ready') scanMode++
    if (window && !window.isDestroyed()) window.webContents.send('attendance:reader-status', status)
  }, () => {
    if (databaseOperation) return
    let sessionAtTap: ReturnType<typeof auth.current>
    try {
      sessionAtTap = currentSession()
    } catch {
      return
    }
    if (!sessionAtTap) return
    const routeAtTap = currentRoute()
    const tappedAt = clock.now().toISOString()
    const test = clock.state.offsetMs !== null
    const modeAtTap = scanMode
    return detectedUid => {
      if (databaseOperation || cardReader.status.state !== 'ready' || modeAtTap !== scanMode || routeAtTap !== currentRoute()) return
      try {
        if (sessionAtTap !== currentSession()) return
      } catch {
        return
      }
      readerTaps.unshift({ uid: detectedUid, tappedAt })
      if (readerTaps.length > 10) readerTaps.pop()
      const capture = registration?.route === routeAtTap ? registration : null
      try {
        if (capture) {
          if (!capture.uid) registration = { ...capture, ...db.registrationUid(detectedUid, capture.attendeeId) }
        } else if (isLiveAttendanceHash(routeAtTap)) {
          if (!detectedUid) {
            scan = { kind: 'error', message: 'Card UID could not be read. Remove the card and tap again.', uid: null, tappedAt }
          } else {
            scan = db.recordDailyTap(detectedUid, tappedAt, test)
            if (scan.kind === 'recorded' && scan.attendanceId !== undefined) {
              latestScan = { attendanceId: scan.attendanceId, expiresAt: Date.now() + latestScanDisplayMs,
                date: attendanceClock(new Date(tappedAt)).date, test }
            }
          }
        }
      } catch (error) {
        console.error('Card tap failed', error)
        if (capture) {
          registration = { ...capture, error: 'The card could not be checked. Try tapping again.' }
        } else {
          scan = { kind: 'error', message: 'Attendance could not be saved. Try tapping again.', uid: detectedUid, tappedAt }
        }
      }
      changed()
    }
  })
  reader = cardReader
  function handle(channel: RequestChannel, operation: (input: unknown) => unknown, requiresSession = true) {
    ipcMain.handle(`attendance:${channel}`, async (event, input: unknown) => {
      const frame = event.senderFrame
      if (event.sender !== window?.webContents || !frame || frame !== event.sender.mainFrame || frame.url.split('#')[0] !== pageUrl) {
        return { ok: false, error: 'This request came from an unrecognized window.' }
      }
      try {
        if (requiresSession && !currentSession()) return { ok: false, error: 'Sign in to access attendance.' }
        return { ok: true, value: await operation(input) }
      } catch (error) {
        if (error instanceof AuditWriteError) {
          console.error(`Audit write failed: ${channel}`, error.cause)
          return { ok: false, error: error.message }
        }
        if (!requiresSession) return { ok: false, error: 'The local sign-in service could not complete the request. Try again.' }
        if (error instanceof z.ZodError) {
          const message = error.issues.find(issue => issue.code === 'custom')?.message
          return { ok: false, error: message ?? 'Check the values you entered and try again.' }
        }
        if (error instanceof Error && error.constructor === Error) {
          return { ok: false, error: error.message }
        }
        console.error(`Request failed: ${channel}`, error)
        return { ok: false, error: 'The operation could not be completed. Try again.' }
      }
    })
  }
  function update(channel: RequestChannel, operation: (input: unknown) => void) {
    handle(channel, input => {
      operation(input)
      changed()
    })
  }
  function audited(channel: RequestChannel, action: AuditAction, summary: string,
    operation: (input: unknown, entry: AuditOperation) => unknown, requiresSession = true) {
    handle(channel, input => runAudit(action, summary, entry => operation(input, entry)), requiresSession)
  }

  function cancelled<T>(entry: AuditOperation, value: T): T {
    entry.result = 'Cancelled'
    return value
  }

  handle('listAuditLogs', input => auditLog.list(z.object({
    search: z.string().trim().max(160), from: date, to: date,
    action: z.union([z.literal(''), auditAction]),
    page: id, pageSize: z.enum(tablePageSizes).optional(),
    sort: z.object({ field: z.enum(auditSortFields), direction: z.enum(tableSortDirections) }).optional(),
  }).refine(validateRange, rangeError).parse(input)))
  handle('getAuditLog', input => auditLog.get(z.string().regex(/^[A-Z0-9]{6}$/).parse(input)))
  handle('resetSystemLogs', input => {
    const request = z.object({ password, confirmation: z.literal('RESET') }).parse(input)
    confirmDeveloperPassword(request.password)
    auditLog.reset(auditActor(), clock.state.unlocked)
    if (window && !window.isDestroyed()) window.webContents.send('attendance:audit-logs-reset')
  })
  handle('checkSession', () => {
    currentSession()
    return auth.status()
  }, false)
  handle('login', input => auditLog.run('authentication', newAudit('Signed in', unknownActor), entry => {
    const result = credentials.safeParse(input)
    if (!result.success) {
      entry.result = 'Failed'
      entry.details['Failure reason'] = 'Invalid sign-in request.'
      return { authenticated: false, remembered: false }
    }
    const status = auth.login(result.data)
    if (status.authenticated) {
      entry.actor = auditActor()
      clearBackupSelection()
      clock.reset()
      clearReaderState()
    } else {
      entry.actor = { actorId: null, username: db.auditKnownUsername(result.data.username) ?? null }
      entry.result = 'Failed'
      entry.details['Failure reason'] = 'Invalid credentials or the account is unavailable.'
    }
    return status
  }), false)
  handle('logout', () => {
    const actor = auditActor()
    if (actor.actorId === null) return
    const developer = clock.state.unlocked
    let signedOut = false
    try {
      runAudit('authentication', 'Signed out', entry => {
        auth.logout()
        signedOut = true
        clock.reset()
        if (developer) entry.details['Developer Mode'] = 'Disabled on sign-out'
        issuedPdfViewer.closeAll()
        clearBackupSelection()
        clearReaderState()
      })
    } finally {
      if (signedOut) closeAttendance('Signed out', actor, developer)
    }
  }, false)
  audited('changePassword', 'settings', 'Changed administrator password', input => {
    auth.changePassword(z.object({ currentPassword: password, newPassword: password, confirmation: password }).parse(input))
    clearBackupSelection()
    clearReaderState()
    changed()
  })
  audited('unlockDeveloper', 'developer', 'Enabled Developer Mode', (input, entry) => {
    clock.unlock(password.parse(input))
    entry.developer = true
    developerEpoch++
    clearBackupSelection()
    changed()
  })
  audited('applyClock', 'developer', 'Changed the simulated clock', (input, entry) => {
    const requested = z.object({ date: z.iso.date(), time: z.iso.time({ precision: 0 }) }).parse(input)
    entry.details['Previous simulated time'] = clock.state.offsetMs === null ? null : clock.now().toISOString()
    entry.details['Requested Manila date'] = requested.date
    entry.details['Requested Manila time'] = requested.time
    clock.apply(requested)
    clearReaderState({ preserveLatest: true })
    changed()
  })
  audited('resetClock', 'developer', 'Disabled Developer Mode', (input, entry) => {
    if (!clock.state.unlocked) throw new Error('Developer Mode is already disabled.')
    confirmAdmin(password.parse(input))
    const removed = databaseWork(() => db.clearTestAttendance(() => {
      entry.details['Recovery backup'] = createBackup('developer-reset')
    }))
    entry.details['Test attendance records removed'] = removed
    clock.reset()
    clearReaderState()
    changed()
    return removed
  })
  audited('downloadSqlBackup', 'backup', 'Downloaded SQL backup', async (_input, entry) => {
    const session = currentSession()
    const parent = window
    if (!parent) return cancelled(entry, null)
    const file = await dialog.showSaveDialog(parent, {
      title: 'Download SQL backup', defaultPath: backupFilename(), filters: sqlFilters,
    })
    if (file.canceled || !file.filePath) return cancelled(entry, null)
    entry.details.Filename = basename(file.filePath)
    if (!session || currentSession() !== session) throw new Error('Sign in to download a backup.')
    if (extname(file.filePath).toLowerCase() !== '.sql') throw new Error('Save the backup with a .sql filename.')
    auditLog.protectPath(file.filePath)
    try {
      writeSqlBackup(file.filePath, db.exportSqlBackup())
    } catch (error) {
      console.error('SQL backup download failed', { databasePath, backupPath: file.filePath }, error)
      throw error
    }
    return basename(file.filePath)
  })
  handle('getDisplaySettings', () => display.state())
  audited('setDisplaySettings', 'settings', 'Changed window size', (input, entry) => {
    entry.details.Before = preferences.current.windowMode ?? display.state().current
    const mode = windowMode.parse(input)
    entry.details.Requested = mode
    const result = display.set(mode)
    entry.details.After = result.current
    return result
  })
  handle('getReportGenerationSettings', () => preferences.reportGeneration)
  audited('setReportGenerationSettings', 'settings', 'Changed report generation start dates', (input, entry) => {
    const next = reportGenerationSettings.parse(input)
    entry.details.Before = preferences.reportGeneration
    preferences.save({ reportGeneration: next })
    entry.details.After = next
    changed()
    return next
  })
  handle('getTheme', () => preferences.current.theme)
  audited('setTheme', 'settings', 'Changed appearance', (input, entry) => {
    const { theme, previous } = z.object({ theme: z.enum(['dark', 'light']), previous: z.enum(['dark', 'light']) }).parse(input)
    entry.details.Before = preferences.current.theme ?? previous
    entry.details.Requested = theme
    preferences.save({ theme })
    entry.details.After = theme
  })
  handle('getDatabaseManagement', () => backups.management())
  handle('createDatabaseBackup', () => databaseWork(() => createBackup('manual')))
  audited('chooseBackupFolder', 'settings', 'Changed the backup folder', async (_input, entry) => {
    const session = currentSession()
    if (!window) return cancelled(entry, false)
    const file = await dialog.showOpenDialog(window, { title: 'Choose backup folder', properties: ['openDirectory'],
      defaultPath: backups.folder })
    if (file.canceled || !file.filePaths[0]) return cancelled(entry, false)
    if (session !== currentSession()) throw new Error('Sign in to change the backup folder.')
    entry.details.Before = preferences.current.backupFolder ? 'Custom location' : 'Default location'
    backups.setFolder(file.filePaths[0])
    entry.details.After = 'Custom location'
    clearBackupSelection()
    return true
  })
  audited('resetBackupFolder', 'settings', 'Reset the backup folder', (_input, entry) => {
    entry.details.Before = preferences.current.backupFolder ? 'Custom location' : 'Default location'
    backups.setFolder()
    entry.details.After = 'Default location'
    clearBackupSelection()
  })
  handle('openBackupFolder', async () => {
    const error = await shell.openPath(backups.checkedFolder())
    if (error) throw new Error(`The backup folder could not be opened. ${error}`)
  })
  audited('downloadDatabaseBackup', 'backup', 'Downloaded SQLite backup', async (input, entry) => {
    const filename = z.string().max(160).parse(input)
    const session = currentSession()
    const source = backups.historyFile(filename)
    entry.details.Backup = filename
    if (!window) return cancelled(entry, false)
    const file = await dialog.showSaveDialog(window, {
      title: 'Download SQLite backup', defaultPath: filename, filters: sqliteFilters,
    })
    if (file.canceled || !file.filePath) return cancelled(entry, false)
    entry.details.Filename = basename(file.filePath)
    if (session !== currentSession() || source !== backups.historyFile(filename)) throw new Error('Select the backup again.')
    if (!sqliteFilters[0].extensions.includes(extname(file.filePath).toLowerCase().slice(1))) {
      throw new Error('Save the backup with a SQLite filename extension.')
    }
    databaseWork(() => backups.download(filename, file.filePath!))
    return true
  })
  audited('deleteDatabaseBackup', 'backup', 'Deleted database backup', (input, entry) => {
    const request = z.object({ filename: z.string().max(160), password }).parse(input)
    entry.details.Filename = basename(request.filename)
    confirmAdmin(request.password)
    backups.delete(request.filename)
    clearBackupSelection()
  })
  audited('resetDatabase', 'database', 'Reset database records', (input, entry) => {
    const request = z.object({ kind: z.enum(['attendance', 'database']), password, confirmation: z.literal('RESET') }).parse(input)
    entry.summary = request.kind === 'attendance' ? 'Reset attendance records' : 'Reset the main database'
    const session = confirmAdmin(request.password)
    const recovery = (kind: 'attendance-reset' | 'database-reset') => {
      entry.details['Recovery backup'] = createBackup(kind)
    }
    databaseWork(() => {
      if (request.kind === 'attendance') db.resetAttendance(() => recovery('attendance-reset'))
      else {
        db.resetDatabase(session.userId, () => recovery('database-reset'))
        auth.afterDatabaseRestore()
        if (clock.state.unlocked) entry.details['Developer Mode'] = 'Disabled by the reset'
        clock.reset()
      }
    })
    clearBackupSelection()
    databaseChanged()
  })
  audited('selectDatabaseBackup', 'database', 'Validated a backup for restore', async (input, entry) => {
    const { filename } = z.object({ filename: z.string().max(160).optional() }).parse(input)
    const session = restoreSession()
    const parent = window
    if (!parent) return cancelled(entry, null)
    clearBackupSelection()
    const version = selectionVersion
    const source = filename ? backups.historyFile(filename) : (await dialog.showOpenDialog(parent, {
      title: 'Select a database backup', properties: ['openFile'],
      filters: [...sqliteFilters, ...sqlFilters, { name: 'All files', extensions: ['*'] }],
    })).filePaths[0]
    if (!source || version !== selectionVersion) return cancelled(entry, null)
    const complete = extname(source).toLowerCase() !== '.sql'
    entry.details.Filename = basename(source)
    entry.details.Format = complete ? 'SQLite' : 'SQL'
    auditLog.protectPath(source)
    const stage = complete ? databaseWork(() => backups.open(source)) : await readSqlBackup(source)
    try {
      if (restoreSession() !== session || version !== selectionVersion) {
        throw new Error('The backup selection expired. Select the SQL backup again.')
      }
      const token = randomUUID()
      selectedBackup = { stage, session, token, complete, filename: basename(source) }
      return { token, filename: basename(source), complete }
    } finally {
      if (selectedBackup?.stage !== stage) stage.close()
    }
  })
  audited('restoreDatabaseBackup', 'database', 'Restored a database backup', (input, entry) => {
    const session = restoreSession()
    const { token, password: secret } = z.object({ token: z.uuid(), password }).parse(input)
    if (!selectedBackup || selectedBackup.token !== token || selectedBackup.session !== session) {
      throw new Error('The backup selection expired. Select the SQL backup again.')
    }
    const { stage, complete, filename } = selectedBackup
    entry.summary = complete ? 'Restored a SQLite backup' : 'Imported a SQL backup'
    entry.details.Filename = filename
    confirmAdmin(secret)
    databaseWork(() => db.applyBackup(stage, () => {
      const recovery = createBackup(complete ? 'restore' : 'sql-import')
      entry.details['Recovery backup'] = recovery
      return recovery
    }, complete))
    clearBackupSelection()
    const authenticated = auth.afterDatabaseRestore()
    databaseChanged(authenticated)
    return { authenticated }
  })
  handle('discardDatabaseBackup', input => {
    if (selectedBackup?.token === z.uuid().parse(input)) clearBackupSelection()
  })
  handle('snapshot', () => {
    const capture: Registration | null = registration && {
      key: registration.key, attempt: registration.attempt, attendeeId: registration.attendeeId,
      uid: registration.uid, error: registration.error,
    }
    const test = clock.state.offsetMs !== null
    const snapshot = db.snapshot(clock.now(), test, clock.state.unlocked)
    if (latestScan && (latestScan.date !== snapshot.attendanceDate || latestScan.test !== test || Date.now() >= latestScan.expiresAt)) {
      latestScan = null
    }
    return { ...snapshot,
      latestScan: latestScan && { attendanceId: latestScan.attendanceId, expiresAt: latestScan.expiresAt }, clock: clock.state,
      reader: cardReader.status, scan, readerTaps, registration: capture }
  })
  audited('saveAttendee', 'attendee', 'Saved an attendee', (input, entry): AttendeeSaveResult => {
    const candidate = attendeeInput.parse(input)
    entry.summary = candidate.id === undefined ? 'Created an attendee' : 'Edited an attendee'
    const previous = candidate.id === undefined ? undefined : db.auditAttendees([candidate.id])[0]
    const privateChanges = db.auditPrivateAttendeeChanges(candidate)
    if (candidate.id !== undefined) entry.details['Affected record'] = previous ?? { ID: candidate.id }
    const fail = (errors: Extract<AttendeeSaveResult, { ok: false }>['errors']): AttendeeSaveResult => {
      entry.result = 'Failed'
      entry.details['Failure reason'] = Object.values(errors).filter(value => value !== undefined)
      return { ok: false, errors }
    }
    const card = candidate.card
    if (registration && registration.attendeeId === candidate.id && !registration.uid) {
      return fail({ uid: missingAttendeeCard })
    }
    if (card && (!card.uid || registration?.key !== card.key ||
      registration.attendeeId !== candidate.id || registration.uid !== card.uid)) {
      return fail({ uid: missingAttendeeCard })
    }
    const result = db.saveAttendee(candidate)
    if (!result.ok) return fail(result.errors)
    const savedId = candidate.id ?? db.auditAttendeeId(candidate.number)
    const saved = savedId === undefined ? undefined : db.auditAttendees([savedId])[0]
    if (saved) entry.details['Affected record'] = saved
    if (saved && previous) entry.details.Changes = auditChanges(previous, saved)
    if (privateChanges.length) entry.details['Private fields changed'] = privateChanges
    if (card) {
      scanMode++
      registration = null
    }
    changed()
    return result
  })
  audited('deleteAttendees', 'attendee', 'Deleted attendees', (input, entry) => {
    const ids = z.array(id).min(1).parse(input)
    entry.details['Requested IDs'] = [...new Set(ids)]
    entry.details['Affected records'] = db.auditAttendees(ids)
    db.deleteAttendees(ids)
    changed()
  })
  audited('setAttendeeStatus', 'attendee', 'Changed attendee status', (input, entry) => {
    const { ids, status } = z.object({ ids: z.array(id).min(1), status: z.enum(attendeeStatuses) }).parse(input)
    entry.summary = status === 'Archived' ? 'Archived attendees' : 'Restored attendees'
    entry.details['Requested IDs'] = [...new Set(ids)]
    const records = db.auditAttendees(ids).filter(row => row.Status !== status)
    const count = db.setAttendeeStatus(ids, status)
    if (!count) throw new Error('No selected attendees were eligible. Refresh the table and try again.')
    entry.details['Affected records'] = records.map(({ ID, Name, Status }) => ({ ID, Name, Before: Status, After: status }))
    entry.details['Records changed'] = count
    changed()
  })
  audited('saveSchedule', 'schedule', 'Saved a schedule', (input, entry) => {
    const request = scheduleInput.parse(input)
    const previous = request.id === undefined ? undefined : db.auditSchedule(request.id)
    entry.summary = request.id === undefined ? 'Created a schedule' : 'Edited a schedule'
    entry.details['Affected record'] = previous ?? { ID: request.id ?? null, Title: request.title }
    const saved = db.auditSchedule(db.saveSchedule(request))
    if (saved) entry.details['Affected record'] = saved
    if (previous && saved) entry.details.Changes = auditChanges(previous, saved)
    changed()
  })
  audited('deleteSchedule', 'schedule', 'Deleted a schedule', (input, entry) => {
    const recordId = id.parse(input)
    entry.details['Affected record'] = db.auditSchedule(recordId) ?? { ID: recordId }
    db.deleteSchedule(recordId)
    changed()
  })
  audited('saveCalendarEvent', 'event', 'Saved a holiday or event', (input, entry) => {
    const request = calendarEventInput.parse(input)
    const test = clock.state.unlocked
    const previous = request.id === undefined ? undefined : db.auditCalendarEvent(request.id, test)
    entry.summary = request.id === undefined ? 'Created a holiday or event' : 'Edited a holiday or event'
    entry.details['Affected record'] = previous ?? { ID: request.id ?? null, Name: request.name }
    const saved = db.auditCalendarEvent(db.saveCalendarEvent(request, test), test)
    if (saved) entry.details['Affected record'] = saved
    if (previous && saved) entry.details.Changes = auditChanges(previous, saved)
    changed()
  })
  audited('deleteCalendarEvent', 'event', 'Deleted a holiday or event', (input, entry) => {
    const recordId = id.parse(input)
    const test = clock.state.unlocked
    entry.details['Affected record'] = db.auditCalendarEvent(recordId, test) ?? { ID: recordId }
    db.deleteCalendarEvent(recordId, test)
    changed()
  })
  update('startRegistration', input => {
    const { key, attempt, attendeeId } = z.object({ key: registrationKey, attempt: registrationKey, attendeeId: id.optional() }).parse(input)
    const route = currentRoute()
    if (route !== '#/attendees') throw new Error('Open the attendee editor to register a card.')
    if (attendeeId !== undefined) db.assertStudent(attendeeId)
    const previousUid = registration?.key === key && registration.attendeeId === attendeeId
      ? registration.uid ?? registration.previousUid : null
    scanMode++
    registration = { key, attempt, attendeeId, previousUid, uid: null, error: null, route }
    scan = null
  })
  handle('cancelRescan', input => {
    const { key, attempt } = z.object({ key: registrationKey, attempt: registrationKey }).parse(input)
    if (registration?.key !== key || registration.attempt !== attempt) return
    scanMode++
    registration = registration.previousUid ? { ...registration, uid: registration.previousUid, error: null } : null
    changed()
  })
  handle('cancelRegistration', input => {
    if (registration?.key !== registrationKey.parse(input)) return
    scanMode++
    registration = null
    changed()
  })
  handle('checkReader', () => cardReader.status)
  handle('reconnectReader', () => cardReader.retry())
  audited('report', 'report', 'Generated an attendance report', (input, entry) => {
    const request = filters.parse(input)
    entry.details.Filters = { From: request.from, To: request.to, Subject: request.subject, Section: request.section }
    const result = db.report(request)
    entry.details.Rows = result.rows.length
    return result
  })
  handle('attendeeAttendance', input =>
    db.attendeeAttendance(attendeeAttendanceFilters.parse(input), clock.state.offsetMs !== null, clock.now()))
  handle('ojtReportWeeks', () => db.ojtReportWeeks())
  audited('ojtWeeklyReport', 'report', 'Generated an OJT weekly report', (input, entry) => {
    const from = z.iso.date().parse(input)
    entry.details['Week starting'] = from
    return db.ojtWeeklyReport(from)
  })
  handle('cutoffReportPeriods', () => db.cutoffReportPeriods())
  audited('cutoffAttendanceReport', 'report', 'Generated a cutoff attendance report', (input, entry) => {
    const { filter, from } = cutoffReportInput.parse(input)
    entry.details.Filters = { From: from, Type: filter }
    return db.cutoffAttendanceReport(from, filter)
  })
  async function issueAttendancePdf<Issuance extends { referenceCode: string }>(
    path: string, entry: AuditOperation, assertCanIssue: () => void,
    print: (referenceCode: string) => Promise<{ pdf: Uint8Array; templateVersion: string }>,
    save: (referenceCode: string, templateVersion: string, pdf: Uint8Array) => Issuance | undefined,
  ) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const referenceCode = newOjtReference()
      const { pdf, templateVersion } = await print(referenceCode)
      assertCanIssue()
      const issuance = save(referenceCode, templateVersion, pdf)
      if (!issuance) continue
      entry.details['Issued report reference'] = issuance.referenceCode
      try {
        auditLog.protectPath(path)
        await writeFile(path, pdf)
      } catch (error) {
        throw new Error(`The report was issued as ${referenceCode}, but the file could not be saved. Use Verify Report to download the original.`, { cause: error })
      }
      return issuance
    }
    throw new Error('A unique report reference could not be assigned. Try exporting again.')
  }

  audited('downloadCutoffAttendanceReport', 'report', 'Exported a cutoff attendance report', async (input, entry) => {
    const { filter, from } = cutoffReportInput.parse(input)
    entry.details.Filters = { From: from, Type: filter }
    const session = currentSession()
    const epoch = developerEpoch
    const start = preferences.reportGeneration.cutoffStartDate
    const assertCanExport = () => {
      if (!session || currentSession() !== session) throw new Error('Sign in to export the cutoff report.')
      if (clock.state.unlocked || epoch !== developerEpoch) throw new Error('Disable Developer Mode before exporting an official report.')
      if (start !== preferences.reportGeneration.cutoffStartDate) throw new Error('The cutoff report start date changed. Download the report again.')
    }
    assertCanExport()
    if (!window) return cancelled(entry, null)
    const initial = db.cutoffReportSnapshot(from, filter)
    if (!initial.sheets.length) throw new Error('There are no eligible faculty or staff to export for this cutoff.')
    const file = await dialog.showSaveDialog(window, {
      title: 'Download cutoff attendance report',
      defaultPath: cutoffPdfFilename({ ...initial.period, filter }), filters: pdfFilters,
    })
    if (file.canceled || !file.filePath) return cancelled(entry, null)
    entry.details.Filename = basename(file.filePath)
    if (extname(file.filePath).toLowerCase() !== '.pdf') throw new Error('Save the report with a .pdf filename.')
    assertCanExport()
    auditLog.protectPath(file.filePath)
    const now = new Date()
    const generatedAt = now.toISOString()
    const snapshot = db.cutoffReportSnapshot(from, filter, now)
    return issueAttendancePdf(file.filePath, entry, assertCanExport,
      referenceCode => printCutoffAttendance(snapshot, { referenceCode, generatedAt }),
      (referenceCode, templateVersion, pdf) => db.issuedOjtReports.saveCutoff(referenceCode, generatedAt, snapshot, templateVersion, pdf))
  })
  audited('downloadOjtWeeklyReport', 'report', 'Exported an OJT weekly report', async (input, entry) => {
    const session = currentSession()
    const epoch = developerEpoch
    const start = preferences.reportGeneration.ojtStartDate
    const assertCanIssue = () => {
      if (!session || currentSession() !== session) throw new Error('Sign in to issue the weekly report.')
      if (clock.state.unlocked || epoch !== developerEpoch) throw new Error('Disable Developer Mode before issuing an official report.')
      if (start !== preferences.reportGeneration.ojtStartDate) throw new Error('The OJT report start date changed. Download the report again.')
    }
    assertCanIssue()
    const from = z.iso.date().parse(input)
    entry.details['Week starting'] = from
    const parent = window
    if (!parent) return cancelled(entry, null)
    const initial = db.ojtReportSnapshot(from)
    if (!initial.sheets.length) throw new Error('There are no eligible OJTs to export for this reporting week.')
    const file = await dialog.showSaveDialog(parent, {
      title: 'Download OJT weekly report',
      defaultPath: ojtPdfFilename(initial.week),
      filters: pdfFilters,
    })
    if (file.canceled || !file.filePath) return cancelled(entry, null)
    entry.details.Filename = basename(file.filePath)
    if (extname(file.filePath).toLowerCase() !== '.pdf') throw new Error('Save the report with a .pdf filename.')
    assertCanIssue()
    auditLog.protectPath(file.filePath)
    const now = new Date()
    const generatedAt = now.toISOString()
    const snapshot = db.ojtReportSnapshot(from, now)
    if (!snapshot.sheets.length) throw new Error('There are no eligible OJTs to export for this reporting week.')
    return issueAttendancePdf(file.filePath, entry, assertCanIssue,
      referenceCode => printOjtWeeklyReport(snapshot, { referenceCode, generatedAt }),
      (referenceCode, templateVersion, pdf) => db.issuedOjtReports.save(referenceCode, generatedAt, snapshot, templateVersion, pdf))
  })
  handle('verifyOjtReport', input => db.issuedOjtReports.verify(reportReference.parse(input)))
  handle('viewIssuedOjtPdf', async input => {
    const { issuance, pdf } = db.issuedOjtReports.original(reportReference.parse(input))
    if (!window) throw new Error('The report viewer is unavailable.')
    await issuedPdfViewer.open(window, issuance.referenceCode, pdf)
  })
  audited('downloadIssuedOjtPdf', 'report', 'Downloaded an issued attendance report', async (input, entry) => {
    const session = currentSession()
    const parent = window
    if (!parent) return cancelled(entry, false)
    const reference = reportReference.parse(input)
    const { issuance } = db.issuedOjtReports.original(reference)
    entry.details['Report reference'] = issuance.referenceCode
    const file = await dialog.showSaveDialog(parent, {
      title: 'filter' in issuance ? 'Download original cutoff report' : 'Download original OJT report',
      defaultPath: 'filter' in issuance ? cutoffPdfFilename(issuance) : ojtPdfFilename(issuance),
      filters: pdfFilters,
    })
    if (file.canceled || !file.filePath) return cancelled(entry, false)
    entry.details.Filename = basename(file.filePath)
    if (extname(file.filePath).toLowerCase() !== '.pdf') throw new Error('Save the report with a .pdf filename.')
    if (!session || currentSession() !== session) throw new Error('Sign in to download the original report.')
    auditLog.protectPath(file.filePath)
    await writeFile(file.filePath, db.issuedOjtReports.original(reference).pdf)
    return true
  })
  audited('exportReport', 'report', 'Exported an attendance CSV', async (input, entry) => {
    const session = auth.current()
    const reportFilters = filters.parse(input)
    entry.details.Filters = { From: reportFilters.from, To: reportFilters.to, Subject: reportFilters.subject, Section: reportFilters.section }
    const parent = window
    if (!parent) return cancelled(entry, false)
    const file = await dialog.showSaveDialog(parent, {
      title: 'Export attendance',
      defaultPath: `attendance-${dateForFilename(new Date())}.csv`,
      filters: [{ name: 'CSV spreadsheet', extensions: ['csv'] }],
    })
    if (file.canceled || !file.filePath) return cancelled(entry, false)
    entry.details.Filename = basename(file.filePath)
    if (!session || auth.current() !== session) throw new Error('Sign in to export attendance.')
    const { rows } = db.report(reportFilters)
    entry.details.Rows = rows.length
    auditLog.protectPath(file.filePath)
    await writeFile(file.filePath, attendanceCsv(rows), 'utf8')
    return true
  })

  window = new BrowserWindow({
    width: 1024,
    height: 640,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    backgroundColor: '#182131',
    autoHideMenuBar: true,
    title: 'NCIS-AMS',
    icon: app.isPackaged ? join(process.resourcesPath, 'icon.ico') : join(__dirname, '../../build/icon.ico'),
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  ipcMain.handle('desktop-window:minimize', event => {
    if (window && event.sender === window.webContents) window.minimize()
  })
  ipcMain.handle('desktop-window:close', event => {
    if (window && event.sender === window.webContents) window.close()
  })
  window.removeMenu()
  display = displaySettings(window, preferences, changed)
  window.once('ready-to-show', () => window?.show())
  window.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error('Could not load the desktop sign-in bridge', preloadPath, error)
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => {
    // Vite falls back to reloading the document when HMR cannot apply an edit.
    if (!devRendererUrl || event.url.split('#')[0] !== pageUrl) event.preventDefault()
  })
  window.webContents.on('will-redirect', event => event.preventDefault())
  window.webContents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) {
      clearBackupSelection()
      scanMode++
      registration = null
      scan = null
    }
  })
  window.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (!isMainFrame) return
    scanMode++
    const route = url.slice(pageUrl.length)
    recordNavigation(isLiveAttendanceHash(route))
    if (route !== '#/settings') clearBackupSelection()
    if (registration && registration.route !== route) registration = null
    if (scan && !isLiveAttendanceHash(route)) {
      scan = null
      changed()
    }
  })
  window.webContents.on('did-finish-load', () => recordNavigation(isLiveAttendanceHash(currentRoute())))
  window.webContents.on('render-process-gone', () => { attendanceOpen = false })
  window.on('close', () => {
    try { closeAttendance('Closed the application window') } catch (error) {
      console.error('Attendance close audit failed', error)
      dialog.showErrorBox('Attendance audit log', 'The Attendance close could not be logged.')
    }
  })
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.on('closed', () => { clearBackupSelection(); window = null })
  cardReader.start()
  return devRendererUrl ? window.loadURL(devRendererUrl) : window.loadFile(page)
}

// Keep existing databases, preferences and remembered sessions under the original data path.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  const legacyDataDirectory = join(app.getPath('appData'), 'RFID Attendance')
  mkdirSync(legacyDataDirectory, { recursive: true })
  app.setPath('userData', legacyDataDirectory)
}
if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId('local.rfid.attendance')

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  void app.whenReady().then(start).catch(error => {
    dialog.showErrorBox('NCIS-AMS could not start', String(error))
    app.quit()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => {
    reader?.close()
    database?.close()
    auditDatabase?.close()
  })
} else {
  app.quit()
}
