import { app, BrowserWindow, dialog, ipcMain, safeStorage } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { isLiveAttendanceHash, type AttendanceApi, type ScanResult } from '../shared/attendance'
import { missingAttendeeCard, type AttendeeSaveResult, type Registration } from '../shared/attendee'
import { scheduleTimeFields } from '../shared/schedule'
import { AttendanceDatabase } from './database'
import { attendanceCsv, dateForFilename } from './csv'
import { CardReader } from './reader'
import { Authentication } from './authentication'

const page = join(__dirname, '../../dist/index.html')
const pageUrl = pathToFileURL(page).href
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
}).refine(input => !input.from || !input.to || input.from <= input.to, { message: 'The end date must be on or after the start date.' })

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
  auth.restore()
  function clearReaderState() {
    scanMode++
    registration = null
    scan = null
    readerTaps.length = 0
  }

  const cardReader = new CardReader(status => {
    if (status.state !== 'ready') scanMode++
    if (window && !window.isDestroyed()) window.webContents.send('attendance:reader-status', status)
  }, () => {
    let sessionAtTap: ReturnType<typeof auth.current>
    try {
      sessionAtTap = auth.current()
    } catch {
      return
    }
    if (!sessionAtTap) return
    const routeAtTap = currentRoute()
    const tappedAt = new Date().toISOString()
    const modeAtTap = scanMode
    return detectedUid => {
      if (cardReader.status.state !== 'ready' || modeAtTap !== scanMode || routeAtTap !== currentRoute()) return
      try {
        if (sessionAtTap !== auth.current()) return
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
            scan = db.recordDailyTap(detectedUid, tappedAt)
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
        if (requiresSession && !auth.current()) return { ok: false, error: 'Sign in to access attendance.' }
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
  handle('checkSession', () => auth.status(), false)
  handle('login', input => {
    const result = credentials.safeParse(input)
    if (!result.success) return { authenticated: false, remembered: false }
    const status = auth.login(result.data)
    if (status.authenticated) clearReaderState()
    return status
  }, false)
  handle('logout', () => {
    auth.logout()
    clearReaderState()
  }, false)
  handle('snapshot', () => {
    const capture: Registration | null = registration && {
      key: registration.key, attempt: registration.attempt, attendeeId: registration.attendeeId,
      uid: registration.uid, error: registration.error,
    }
    return { ...db.snapshot(), reader: cardReader.status, scan, readerTaps, registration: capture }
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
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) {
      scanMode++
      registration = null
      scan = null
    }
  })
  window.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (!isMainFrame) return
    scanMode++
    const route = url.slice(pageUrl.length)
    if (registration && registration.route !== route) registration = null
    if (scan && !isLiveAttendanceHash(route)) {
      scan = null
      changed()
    }
  })
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.on('closed', () => { window = null })
  cardReader.start()
  void window.loadFile(page).catch(error => {
    dialog.showErrorBox('RFID Attendance could not start', String(error))
    app.quit()
  })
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
