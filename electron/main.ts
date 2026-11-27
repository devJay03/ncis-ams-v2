import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import type { Registration, ScanResult } from '../shared/attendance'
import { AttendanceDatabase } from './database'
import { attendanceCsv, dateForFilename } from './csv'
import { CardReader } from './reader'

const page = join(__dirname, '../../dist/index.html')
const pageUrl = pathToFileURL(page).href
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const label = z.string().trim().min(1).max(160).regex(/^[^\x00-\x1f\x7f]+$/u)
const uid = z.string().regex(/^(?:[0-9A-F]{2})+$/)
const date = z.union([z.literal(''), z.iso.date()])
const filters = z.object({
  from: date,
  to: date,
  subject: z.union([z.literal(''), label]),
  section: z.union([z.literal(''), label]),
}).refine(input => !input.from || !input.to || input.from <= input.to, { message: 'The end date must be on or after the start date.' })

let window: BrowserWindow | null = null
let database: AttendanceDatabase | undefined
let reader: CardReader | undefined
let registration: Registration | null = null
let scan: ScanResult | null = null
let scanMode = 0
const readerTaps: { uid: string | null; tappedAt: string }[] = []

const changed = () => {
  if (window && !window.isDestroyed()) window.webContents.send('attendance:changed')
}

function start() {
  const db = new AttendanceDatabase(join(app.getPath('userData'), 'attendance.sqlite3'))
  database = db
  const cardReader = new CardReader(changed, () => {
    const tappedAt = new Date().toISOString()
    const modeAtTap = scanMode
    return detectedUid => {
      readerTaps.unshift({ uid: detectedUid, tappedAt })
      if (readerTaps.length > 10) readerTaps.pop()
      if (modeAtTap === scanMode) {
        try {
          if (!detectedUid) {
            scan = { kind: 'error', message: 'Card UID could not be read. Remove the card and tap again.', uid: null, tappedAt }
          } else if (registration) {
            if (!registration.uid) {
              registration = { ...registration, uid: detectedUid }
              scan = { kind: 'registration', message: 'Card captured. Confirm the assignment.', uid: detectedUid, tappedAt }
            }
          } else {
            scan = db.recordTap(detectedUid, tappedAt)
          }
        } catch (error) {
          console.error('Card tap failed', error)
          scan = { kind: 'error', message: 'Attendance could not be saved. Try tapping again.', uid: detectedUid, tappedAt }
        }
      }
      changed()
    }
  })
  reader = cardReader
  function handle(channel: string, operation: (input: unknown) => unknown) {
    ipcMain.handle(`attendance:${channel}`, async (event, input: unknown) => {
      if (event.sender !== window?.webContents || event.senderFrame?.url !== pageUrl) {
        return { ok: false, error: 'This request came from an unrecognized window.' }
      }
      try {
        return { ok: true, value: await operation(input) }
      } catch (error) {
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
  function update(channel: string, operation: (input: unknown) => void) {
    handle(channel, input => {
      operation(input)
      changed()
    })
  }
  handle('snapshot', () => ({ ...db.snapshot(), reader: cardReader.status, scan, readerTaps, registration }))
  update('saveStudent', input => db.saveStudent(z.object({ id: id.optional(), number: label.max(60), name: label }).parse(input)))
  update('saveClass', input => db.saveClass(z.object({ id: id.optional(), subject: label, section: label, studentIds: z.array(id) }).parse(input)))
  update('openSession', input => {
    if (registration) throw new Error('Finish or cancel card registration before opening a session.')
    db.openSession(id.parse(input))
    scanMode++
    scan = null
  })
  update('closeSession', input => {
    db.closeSession(id.parse(input))
    scanMode++
    scan = null
  })
  update('startRegistration', input => {
    const studentId = id.parse(input)
    if (db.hasActiveSession()) throw new Error('End the active session before registering a card.')
    db.assertStudent(studentId)
    scanMode++
    registration = { studentId, uid: null }
    scan = null
  })
  update('cancelRegistration', () => {
    scanMode++
    registration = null
    if (scan?.kind === 'registration') scan = null
  })
  update('confirmRegistration', input => {
    const candidate = z.object({ studentId: id, uid }).parse(input)
    if (candidate.uid !== registration?.uid || candidate.studentId !== registration.studentId) {
      throw new Error('Start registration and tap the card again.')
    }
    db.assignCard(candidate.studentId, candidate.uid)
    scanMode++
    registration = null
    scan = null
  })
  update('revokeCard', input => {
    if (db.hasActiveSession()) throw new Error('End the active session before removing a card.')
    db.revokeCard(id.parse(input))
  })
  handle('reconnectReader', () => cardReader.connect())
  handle('report', input => db.report(filters.parse(input)))
  handle('exportReport', async input => {
    const { rows } = db.report(filters.parse(input))
    const parent = window
    if (!parent) return false
    const file = await dialog.showSaveDialog(parent, {
      title: 'Export attendance',
      defaultPath: `attendance-${dateForFilename(new Date())}.csv`,
      filters: [{ name: 'CSV spreadsheet', extensions: ['csv'] }],
    })
    if (file.canceled || !file.filePath) return false
    await writeFile(file.filePath, attendanceCsv(rows), 'utf8')
    return true
  })

  window = new BrowserWindow({
    width: 1260,
    height: 850,
    minWidth: 850,
    minHeight: 650,
    backgroundColor: '#f7f8fc',
    autoHideMenuBar: true,
    title: 'RFID Attendance',
    webPreferences: { preload: join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.on('closed', () => { window = null })
  void window.loadFile(page).catch(error => {
    dialog.showErrorBox('RFID Attendance could not start', String(error))
    app.quit()
  })
  cardReader.connect()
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
