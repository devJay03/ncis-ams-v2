import { app, BrowserWindow, dialog, ipcMain, safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { isLiveAttendanceHash, type AttendanceApi, type ScanResult } from '../shared/attendance'
import { missingAttendeeCard, type AttendeeSaveResult, type Registration } from '../shared/attendee'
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
const sqlFilters = [{ name: 'NCIS-AMS SQL backup', extensions: ['sql'] }]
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
  const db = new AttendanceDatabase(join(app.getPath('userData'), 'attendance.sqlite3'))
  database = db
  const auth = new Authentication(db, process.platform === 'win32' ? safeStorage : undefined)
  const clock = new ApplicationClock()
  const issuedPdfViewer = createIssuedPdfViewer()
  let developerEpoch = 0
  let selectionVersion = 0
  let selectedBackup: {
    stage: Awaited<ReturnType<typeof readSqlBackup>>
    session: NonNullable<ReturnType<typeof auth.current>>
    token: string
  } | null = null
  auth.restore()

  function clearBackupSelection() {
    selectionVersion++
    selectedBackup?.stage.close()
    selectedBackup = null
  }

  function clearReaderState() {
    scanMode++
    registration = null
    scan = null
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

  const cardReader = new CardReader(status => {
    if (status.state !== 'ready') scanMode++
    if (window && !window.isDestroyed()) window.webContents.send('attendance:reader-status', status)
  }, () => {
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
      if (cardReader.status.state !== 'ready' || modeAtTap !== scanMode || routeAtTap !== currentRoute()) return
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
    clearReaderState()
  })
  handle('resetClock', () => {
    if (!clock.state.unlocked) throw new Error('Developer Mode is already disabled.')
    let removed: number
    try {
      removed = db.clearTestAttendance()
    } catch (error) {
      console.error('Developer attendance cleanup failed', error)
      throw new Error('Test attendance could not be deleted. Developer Mode is still active.')
    }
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
    writeSqlBackup(file.filePath, db.exportSqlBackup())
    return basename(file.filePath)
  })
  handle('selectSqlBackup', async () => {
    const session = restoreSession()
    const parent = window
    if (!parent) return null
    clearBackupSelection()
    const version = selectionVersion
    const file = await dialog.showOpenDialog(parent, {
      title: 'Select an SQL backup', properties: ['openFile'], filters: sqlFilters,
    })
    if (file.canceled || !file.filePaths[0] || version !== selectionVersion) return null
    const filename = file.filePaths[0]
    if (extname(filename).toLowerCase() !== '.sql') throw new Error('Select an NCIS-AMS .sql backup file.')
    const stage = await readSqlBackup(filename)
    try {
      if (restoreSession() !== session || version !== selectionVersion) {
        throw new Error('The backup selection expired. Select the SQL backup again.')
      }
      const token = randomUUID()
      selectedBackup = { stage, session, token }
      return { token, filename: basename(filename) }
    } finally {
      if (selectedBackup?.stage !== stage) stage.close()
    }
  })
  handle('restoreSqlBackup', input => {
    const session = restoreSession()
    const token = z.uuid().parse(input)
    if (!selectedBackup || selectedBackup.token !== token || selectedBackup.session !== session) {
      throw new Error('The backup selection expired. Select the SQL backup again.')
    }
    const recoveryFile = join(app.getPath('userData'), `recovery_${randomUUID()}_${backupFilename()}`)
    try {
      db.restoreSqlBackup(selectedBackup.stage, recoveryFile)
    } finally {
      clearBackupSelection()
    }
    const authenticated = auth.afterDatabaseRestore()
    issuedPdfViewer.closeAll()
    clearReaderState()
    if (authenticated) changed()
    return { authenticated }
  })
  handle('snapshot', () => {
    const capture: Registration | null = registration && {
      key: registration.key, attempt: registration.attempt, attendeeId: registration.attendeeId,
      uid: registration.uid, error: registration.error,
    }
    return { ...db.snapshot(clock.now(), clock.state.offsetMs !== null), clock: clock.state,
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
  update('deleteAttendee', input => db.deleteAttendee(id.parse(input)))
  update('saveSchedule', input => db.saveSchedule(scheduleInput.parse(input)))
  update('deleteSchedule', input => db.deleteSchedule(id.parse(input)))
  update('startRegistration', input => {
    const { key, attempt, attendeeId } = z.object({ key: registrationKey, attempt: registrationKey, attendeeId: id.optional() }).parse(input)
    const route = currentRoute()
    const expected = attendeeId === undefined ? '#/attendees/new' : `#/attendees/${attendeeId}/edit`
    if (route !== expected) throw new Error('Open the attendee editor to register a card.')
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
  handle('ojtReportWeeks', () => db.ojtReportWeeks())
  handle('ojtWeeklyReport', input => db.ojtWeeklyReport(z.iso.date().parse(input)))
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
    const { rows } = db.report(filters.parse(input))
    const parent = window
    if (!parent) return false
    const file = await dialog.showSaveDialog(parent, {
      title: 'Export attendance',
      defaultPath: `attendance-${dateForFilename(new Date())}.csv`,
      filters: [{ name: 'CSV spreadsheet', extensions: ['csv'] }],
    })
    if (file.canceled || !file.filePath) return false
    if (!session || auth.current() !== session) throw new Error('Sign in to export attendance.')
    await writeFile(file.filePath, attendanceCsv(rows), 'utf8')
    return true
  })

  window = new BrowserWindow({
    width: 1260,
    height: 850,
    minWidth: 850,
    minHeight: 650,
    backgroundColor: '#182131',
    autoHideMenuBar: true,
    title: 'RFID Attendance',
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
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
