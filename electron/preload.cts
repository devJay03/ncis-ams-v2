import { contextBridge, ipcRenderer } from 'electron'
import type { AttendanceApi, ReaderStatus } from '../shared/attendance'

function invoke<Input, Output>(channel: Exclude<keyof AttendanceApi, 'onChange' | 'onReaderStatus'>) {
  return async (input?: Input): Promise<Output> => {
    const result = await ipcRenderer.invoke(`attendance:${channel}`, input) as { ok: true; value: Output } | { ok: false; error: string }
    if (!result.ok) throw new Error(result.error)
    return result.value
  }
}

const api: AttendanceApi = {
  checkSession: invoke('checkSession'),
  login: invoke('login'),
  logout: invoke('logout'),
  changePassword: invoke('changePassword'),
  unlockDeveloper: invoke('unlockDeveloper'),
  applyClock: invoke('applyClock'),
  resetClock: invoke('resetClock'),
  downloadSqlBackup: invoke('downloadSqlBackup'),
  selectSqlBackup: invoke('selectSqlBackup'),
  restoreSqlBackup: invoke('restoreSqlBackup'),
  snapshot: invoke('snapshot'),
  saveAttendee: invoke('saveAttendee'),
  deleteAttendee: invoke('deleteAttendee'),
  saveSchedule: invoke('saveSchedule'),
  deleteSchedule: invoke('deleteSchedule'),
  startRegistration: invoke('startRegistration'),
  cancelRescan: invoke('cancelRescan'),
  cancelRegistration: invoke('cancelRegistration'),
  checkReader: invoke('checkReader'),
  reconnectReader: invoke('reconnectReader'),
  report: invoke('report'),
  ojtReportWeeks: invoke('ojtReportWeeks'),
  ojtWeeklyReport: invoke('ojtWeeklyReport'),
  downloadOjtWeeklyReport: invoke('downloadOjtWeeklyReport'),
  verifyOjtReport: invoke('verifyOjtReport'),
  viewIssuedOjtPdf: invoke('viewIssuedOjtPdf'),
  downloadIssuedOjtPdf: invoke('downloadIssuedOjtPdf'),
  exportReport: invoke('exportReport'),
  onReaderStatus(callback) {
    const listener = (_event: Electron.IpcRendererEvent, status: ReaderStatus) => callback(status)
    ipcRenderer.on('attendance:reader-status', listener)
    return () => { ipcRenderer.removeListener('attendance:reader-status', listener) }
  },
  onChange(callback) {
    const listener = () => callback()
    ipcRenderer.on('attendance:changed', listener)
    return () => { ipcRenderer.removeListener('attendance:changed', listener) }
  },
}

contextBridge.exposeInMainWorld('attendance', api)
