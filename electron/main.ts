import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { isLiveAttendanceHash, latestScanDisplayMs, type AttendanceApi, type ScanResult } from '../shared/attendance'
import { attendanceClock } from '../shared/attendance-time'
import { eventTypes } from '../shared/calendar-event'
import { cutoffFilters } from '../shared/cutoff-report'
import { printCutoffAttendance } from './weekly-attendance-pdf'
import { attendeeStatuses, missingAttendeeCard, type AttendeeSaveResult, type Registration } from '../shared/attendee'
import { scheduleTimeFields } from '../shared/schedule'
import { AttendanceDatabase } from './database'
import { attendanceCsv, dateForFilename } from './csv'
import { ojtPdfFilename, printOjtWeeklyReport } from './ojt-weekly-pdf'
import { newOjtReference } from './issued-ojt-reports'
import { createIssuedPdfViewer } from './issued-pdf-viewer'
import { CardReader } from './reader'
import { Authentication } from './authentication'
import { ApplicationClock } from './application-clock'
import { backupFilename, readSqlBackup, writeSqlBackup } from './sql-backup'
import { DatabaseBackups } from './database-backups'
import { DesktopPreferences, windowMode } from './desktop-preferences'
import { displaySettings } from './display-settings'

const page = join(__dirname, '../../dist/index.html')
const devRendererUrl = app.isPackaged ? undefined : process.env.NCIS_DEV_RENDERER_URL
const pageUrl = devRendererUrl ?? pathToFileURL(page).href
const preload = join(__dirname, 'preload.cjs')
type RequestChannel = Exclude<keyof AttendanceApi, 'onChange' | 'onReaderStatus'>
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
  const databasePath = join(dataDirectory, 'attendance.sqlite3')
  const db = new AttendanceDatabase(databasePath)
  database = db
  const preferences = new DesktopPreferences(dataDirectory)
  const backups = new DatabaseBackups(db, databasePath, preferences)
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
  } | null = null
  auth.restore()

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
  handle('checkSession', () => {
    currentSession()
    return auth.status()
  }, false)
  handle('login', input => {
    const result = credentials.safeParse(input)
    if (!result.success) return { authenticated: false, remembered: false }
    const status = auth.login(result.data)
    if (status.authenticated) {
      clearBackupSelection()
      clock.reset()
      clearReaderState()
    }
    return status
  }, false)
  handle('logout', () => {
    auth.logout()
    issuedPdfViewer.closeAll()
    clearBackupSelection()
    clock.reset()
    clearReaderState()
  }, false)
  update('changePassword', input => {
    auth.changePassword(z.object({ currentPassword: password, newPassword: password, confirmation: password }).parse(input))
    clearBackupSelection()
    clearReaderState()
  })
  update('unlockDeveloper', input => {
    clock.unlock(password.parse(input))
    developerEpoch++
    clearBackupSelection()
  })
  update('applyClock', input => {
    clock.apply(z.object({ date: z.iso.date(), time: z.iso.time({ precision: 0 }) }).parse(input))
    clearReaderState({ preserveLatest: true })
  })
  handle('resetClock', input => {
    if (!clock.state.unlocked) throw new Error('Developer Mode is already disabled.')
    confirmAdmin(password.parse(input))
    const removed = databaseWork(() => db.clearTestAttendance(() => backups.create('developer-reset')))
    clock.reset()
    clearReaderState()
    changed()
    return removed
  })
  handle('downloadSqlBackup', async () => {
    const session = currentSession()
    const parent = window
    if (!parent) return null
    const file = await dialog.showSaveDialog(parent, {
      title: 'Download SQL backup', defaultPath: backupFilename(), filters: sqlFilters,
    })
    if (file.canceled || !file.filePath) return null
    if (!session || currentSession() !== session) throw new Error('Sign in to download a backup.')
    if (extname(file.filePath).toLowerCase() !== '.sql') throw new Error('Save the backup with a .sql filename.')
    try {
      writeSqlBackup(file.filePath, db.exportSqlBackup())
    } catch (error) {
      console.error('SQL backup download failed', { databasePath, backupPath: file.filePath }, error)
      throw error
    }
    return basename(file.filePath)
  })
  handle('getDisplaySettings', () => display.state())
  handle('setDisplaySettings', input => display.set(windowMode.parse(input)))
  handle('getDatabaseManagement', () => backups.management())
  handle('createDatabaseBackup', () => databaseWork(() => backups.create('manual')))
  handle('chooseBackupFolder', async () => {
    const session = currentSession()
    if (!window) return false
    const file = await dialog.showOpenDialog(window, { title: 'Choose backup folder', properties: ['openDirectory'],
      defaultPath: backups.folder })
    if (file.canceled || !file.filePaths[0]) return false
    if (session !== currentSession()) throw new Error('Sign in to change the backup folder.')
    backups.setFolder(file.filePaths[0])
    clearBackupSelection()
    return true
  })
  handle('resetBackupFolder', () => { backups.setFolder(); clearBackupSelection() })
  handle('openBackupFolder', async () => {
    const error = await shell.openPath(backups.checkedFolder())
    if (error) throw new Error(`The backup folder could not be opened. ${error}`)
  })
  handle('downloadDatabaseBackup', async input => {
    const filename = z.string().max(160).parse(input)
    const session = currentSession()
    const source = backups.historyFile(filename)
    if (!window) return false
    const file = await dialog.showSaveDialog(window, {
      title: 'Download SQLite backup', defaultPath: filename, filters: sqliteFilters,
    })
    if (file.canceled || !file.filePath) return false
    if (session !== currentSession() || source !== backups.historyFile(filename)) throw new Error('Select the backup again.')
    if (!sqliteFilters[0].extensions.includes(extname(file.filePath).toLowerCase().slice(1))) {
      throw new Error('Save the backup with a SQLite filename extension.')
    }
    databaseWork(() => backups.download(filename, file.filePath!))
    return true
  })
  handle('deleteDatabaseBackup', input => {
    const request = z.object({ filename: z.string().max(160), password }).parse(input)
    confirmAdmin(request.password)
    backups.delete(request.filename)
    clearBackupSelection()
  })
  handle('resetDatabase', input => {
    const request = z.object({ kind: z.enum(['attendance', 'database']), password, confirmation: z.literal('RESET') }).parse(input)
    const session = confirmAdmin(request.password)
    databaseWork(() => {
      if (request.kind === 'attendance') db.resetAttendance(() => backups.create('attendance-reset'))
      else {
        db.resetDatabase(session.userId, () => backups.create('database-reset'))
        auth.afterDatabaseRestore()
        clock.reset()
      }
    })
    clearBackupSelection()
    databaseChanged()
  })
  handle('selectDatabaseBackup', async input => {
    const { filename } = z.object({ filename: z.string().max(160).optional() }).parse(input)
    const session = restoreSession()
    const parent = window
    if (!parent) return null
    clearBackupSelection()
    const version = selectionVersion
    const source = filename ? backups.historyFile(filename) : (await dialog.showOpenDialog(parent, {
      title: 'Select a database backup', properties: ['openFile'],
      filters: [...sqliteFilters, ...sqlFilters, { name: 'All files', extensions: ['*'] }],
    })).filePaths[0]
    if (!source || version !== selectionVersion) return null
    const complete = extname(source).toLowerCase() !== '.sql'
    const stage = complete ? databaseWork(() => backups.open(source)) : await readSqlBackup(source)
    try {
      if (restoreSession() !== session || version !== selectionVersion) {
        throw new Error('The backup selection expired. Select the SQL backup again.')
      }
      const token = randomUUID()
      selectedBackup = { stage, session, token, complete }
      return { token, filename: basename(source), complete }
    } finally {
      if (selectedBackup?.stage !== stage) stage.close()
    }
  })
  handle('restoreDatabaseBackup', input => {
    const session = restoreSession()
    const { token, password: secret } = z.object({ token: z.uuid(), password }).parse(input)
    if (!selectedBackup || selectedBackup.token !== token || selectedBackup.session !== session) {
      throw new Error('The backup selection expired. Select the SQL backup again.')
    }
    confirmAdmin(secret)
    const { stage, complete } = selectedBackup
    databaseWork(() => db.applyBackup(stage, () => backups.create(complete ? 'restore' : 'sql-import'), complete))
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
  handle('saveAttendee', (input): AttendeeSaveResult => {
    const candidate = attendeeInput.parse(input)
    const card = candidate.card
    if (registration && registration.attendeeId === candidate.id && !registration.uid) {
      return { ok: false, errors: { uid: missingAttendeeCard } }
    }
    if (card && (!card.uid || registration?.key !== card.key ||
      registration.attendeeId !== candidate.id || registration.uid !== card.uid)) {
      return { ok: false, errors: { uid: missingAttendeeCard } }
    }
    const result = db.saveAttendee(candidate)
    if (result.ok) {
      if (card) {
        scanMode++
        registration = null
      }
      changed()
    }
    return result
  })
  update('deleteAttendees', input => db.deleteAttendees(z.array(id).min(1).parse(input)))
  update('setAttendeeStatus', input => {
    const { ids, status } = z.object({ ids: z.array(id).min(1), status: z.enum(attendeeStatuses) }).parse(input)
    if (!db.setAttendeeStatus(ids, status)) throw new Error('No selected attendees were eligible. Refresh the table and try again.')
  })
  update('saveSchedule', input => db.saveSchedule(scheduleInput.parse(input)))
  update('deleteSchedule', input => db.deleteSchedule(id.parse(input)))
  update('saveCalendarEvent', input => db.saveCalendarEvent(calendarEventInput.parse(input), clock.state.unlocked))
  update('deleteCalendarEvent', input => db.deleteCalendarEvent(id.parse(input), clock.state.unlocked))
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
  handle('report', input => db.report(filters.parse(input)))
  handle('attendeeAttendance', input =>
    db.attendeeAttendance(attendeeAttendanceFilters.parse(input), clock.state.offsetMs !== null, clock.now()))
  handle('ojtReportWeeks', () => db.ojtReportWeeks())
  handle('ojtWeeklyReport', input => db.ojtWeeklyReport(z.iso.date().parse(input)))
  handle('cutoffReportPeriods', () => db.cutoffReportPeriods())
  handle('cutoffAttendanceReport', input => {
    const { filter, from } = cutoffReportInput.parse(input)
    return db.cutoffAttendanceReport(from, filter)
  })
  handle('downloadCutoffAttendanceReport', async input => {
    const { filter, from } = cutoffReportInput.parse(input)
    const session = currentSession()
    const epoch = developerEpoch
    const assertCanExport = () => {
      if (!session || currentSession() !== session) throw new Error('Sign in to export the cutoff report.')
      if (clock.state.unlocked || epoch !== developerEpoch) throw new Error('Disable Developer Mode before exporting an official report.')
    }
    assertCanExport()
    if (!window) return false
    const { period } = db.cutoffAttendanceReport(from, filter)
    const filenameType = filter === 'All' ? 'Faculty_Staff' : filter
    const file = await dialog.showSaveDialog(window, {
      title: 'Download cutoff attendance report',
      defaultPath: `${filenameType}_Cutoff_${period.from}_to_${period.to}.pdf`, filters: pdfFilters,
    })
    if (file.canceled || !file.filePath) return false
    if (extname(file.filePath).toLowerCase() !== '.pdf') throw new Error('Save the report with a .pdf filename.')
    assertCanExport()
    const report = db.cutoffAttendanceReport(from, filter)
    const pdf = await printCutoffAttendance(report, filter)
    assertCanExport()
    await writeFile(file.filePath, pdf)
    return true
  })
  handle('downloadOjtWeeklyReport', async input => {
    const session = currentSession()
    const epoch = developerEpoch
    const assertCanIssue = () => {
      if (!session || currentSession() !== session) throw new Error('Sign in to issue the weekly report.')
      if (clock.state.unlocked || epoch !== developerEpoch) throw new Error('Disable Developer Mode before issuing an official report.')
    }
    assertCanIssue()
    const from = z.iso.date().parse(input)
    const parent = window
    if (!parent) return null
    const initial = db.ojtReportSnapshot(from)
    if (!initial.sheets.length) throw new Error('There are no eligible OJTs to export for this reporting week.')
    const file = await dialog.showSaveDialog(parent, {
      title: 'Download OJT weekly report',
      defaultPath: ojtPdfFilename(initial.week),
      filters: pdfFilters,
    })
    if (file.canceled || !file.filePath) return null
    if (extname(file.filePath).toLowerCase() !== '.pdf') throw new Error('Save the report with a .pdf filename.')
    assertCanIssue()
    const now = new Date()
    const generatedAt = now.toISOString()
    const snapshot = db.ojtReportSnapshot(from, now)
    if (!snapshot.sheets.length) throw new Error('There are no eligible OJTs to export for this reporting week.')
    for (let attempt = 0; attempt < 3; attempt++) {
      const referenceCode = newOjtReference()
      const { pdf, templateVersion } = await printOjtWeeklyReport(snapshot, { referenceCode, generatedAt })
      assertCanIssue()
      const issuance = db.issuedOjtReports.save(referenceCode, generatedAt, snapshot, templateVersion, pdf)
      if (!issuance) continue
      try {
        await writeFile(file.filePath, pdf)
      } catch {
        throw new Error(`The report was issued as ${referenceCode}, but the file could not be saved. Use Verify Report to download the original.`)
      }
      return issuance
    }
    throw new Error('A unique report reference could not be assigned. Try exporting again.')
  })
  handle('verifyOjtReport', input => db.issuedOjtReports.verify(reportReference.parse(input)))
  handle('viewIssuedOjtPdf', async input => {
    const { issuance, pdf } = db.issuedOjtReports.original(reportReference.parse(input))
    if (!window) throw new Error('The report viewer is unavailable.')
    await issuedPdfViewer.open(window, issuance.referenceCode, pdf)
  })
  handle('downloadIssuedOjtPdf', async input => {
    const session = currentSession()
    const parent = window
    if (!parent) return false
    const reference = reportReference.parse(input)
    const { issuance } = db.issuedOjtReports.original(reference)
    const file = await dialog.showSaveDialog(parent, {
      title: 'Download original OJT report',
      defaultPath: ojtPdfFilename(issuance),
      filters: pdfFilters,
    })
    if (file.canceled || !file.filePath) return false
    if (extname(file.filePath).toLowerCase() !== '.pdf') throw new Error('Save the report with a .pdf filename.')
    if (!session || currentSession() !== session) throw new Error('Sign in to download the original report.')
    await writeFile(file.filePath, db.issuedOjtReports.original(reference).pdf)
    return true
  })
  handle('exportReport', async input => {
    const session = auth.current()
    const reportFilters = filters.parse(input)
    const parent = window
    if (!parent) return false
    const file = await dialog.showSaveDialog(parent, {
      title: 'Export attendance',
      defaultPath: `attendance-${dateForFilename(new Date())}.csv`,
      filters: [{ name: 'CSV spreadsheet', extensions: ['csv'] }],
    })
    if (file.canceled || !file.filePath) return false
    if (!session || auth.current() !== session) throw new Error('Sign in to export attendance.')
    const { rows } = db.report(reportFilters)
    await writeFile(file.filePath, attendanceCsv(rows), 'utf8')
    return true
  })

  window = new BrowserWindow({
    width: 1024,
    height: 640,
    show: false,
    resizable: false,
    maximizable: false,
    backgroundColor: '#182131',
    autoHideMenuBar: true,
    title: 'RFID Attendance',
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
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
    if (route !== '#/settings') clearBackupSelection()
    if (registration && registration.route !== route) registration = null
    if (scan && !isLiveAttendanceHash(route)) {
      scan = null
      changed()
    }
  })
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.on('closed', () => { clearBackupSelection(); window = null })
  cardReader.start()
  return devRendererUrl ? window.loadURL(devRendererUrl) : window.loadFile(page)
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  void app.whenReady().then(start).catch(error => {
    dialog.showErrorBox('RFID Attendance could not start', String(error))
    app.quit()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => {
    reader?.close()
    database?.close()
  })
} else {
  app.quit()
}
