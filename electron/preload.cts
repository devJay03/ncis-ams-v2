import { contextBridge, ipcRenderer } from 'electron'
import type { AttendanceApi, ReaderStatus } from '../shared/attendance'

function invoke<Input, Output>(channel: Exclude<keyof AttendanceApi, 'onChange' | 'onReaderStatus' | 'onAuditLogsReset'>) {
  return async (input?: Input): Promise<Output> => {
    const result = await ipcRenderer.invoke(`attendance:${channel}`, input) as { ok: true; value: Output } | { ok: false; error: string }
    if (!result.ok) throw new Error(result.error)
    return result.value
  }
}

const api: AttendanceApi = {
  listAuditLogs: invoke('listAuditLogs'),
  getAuditLog: invoke('getAuditLog'),
  resetSystemLogs: invoke('resetSystemLogs'),
  getTheme: invoke('getTheme'),
  setTheme: invoke('setTheme'),
  checkSession: invoke('checkSession'),
  login: invoke('login'),
  logout: invoke('logout'),
  changePassword: invoke('changePassword'),
  unlockDeveloper: invoke('unlockDeveloper'),
  applyClock: invoke('applyClock'),
  resetClock: invoke('resetClock'),
  downloadSqlBackup: invoke('downloadSqlBackup'),
  selectDatabaseBackup: invoke('selectDatabaseBackup'),
  discardDatabaseBackup: invoke('discardDatabaseBackup'),
  restoreDatabaseBackup: invoke('restoreDatabaseBackup'),
  getDatabaseManagement: invoke('getDatabaseManagement'),
  chooseBackupFolder: invoke('chooseBackupFolder'),
  resetBackupFolder: invoke('resetBackupFolder'),
  openBackupFolder: invoke('openBackupFolder'),
  createDatabaseBackup: invoke('createDatabaseBackup'),
  downloadDatabaseBackup: invoke('downloadDatabaseBackup'),
  deleteDatabaseBackup: invoke('deleteDatabaseBackup'),
  resetDatabase: invoke('resetDatabase'),
  getDisplaySettings: invoke('getDisplaySettings'),
  setDisplaySettings: invoke('setDisplaySettings'),
  getReportGenerationSettings: invoke('getReportGenerationSettings'),
  setReportGenerationSettings: invoke('setReportGenerationSettings'),
  snapshot: invoke('snapshot'),
  saveAttendee: invoke('saveAttendee'),
  setAttendeeStatus: invoke('setAttendeeStatus'),
  deleteAttendees: invoke('deleteAttendees'),
  saveSchedule: invoke('saveSchedule'),
  deleteSchedule: invoke('deleteSchedule'),
  saveCalendarEvent: invoke('saveCalendarEvent'),
  deleteCalendarEvent: invoke('deleteCalendarEvent'),
  startRegistration: invoke('startRegistration'),
  cancelRescan: invoke('cancelRescan'),
  cancelRegistration: invoke('cancelRegistration'),
  checkReader: invoke('checkReader'),
  reconnectReader: invoke('reconnectReader'),
  attendeeAttendance: invoke('attendeeAttendance'),
  report: invoke('report'),
  ojtReportWeeks: invoke('ojtReportWeeks'),
  ojtWeeklyReport: invoke('ojtWeeklyReport'),
  downloadOjtWeeklyReport: invoke('downloadOjtWeeklyReport'),
  cutoffReportPeriods: invoke('cutoffReportPeriods'),
  cutoffAttendanceReport: invoke('cutoffAttendanceReport'),
  downloadCutoffAttendanceReport: invoke('downloadCutoffAttendanceReport'),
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
  onAuditLogsReset(callback) {
    const listener = () => callback()
    ipcRenderer.on('attendance:audit-logs-reset', listener)
    return () => { ipcRenderer.removeListener('attendance:audit-logs-reset', listener) }
  },
}

contextBridge.exposeInMainWorld('attendance', api)
contextBridge.exposeInMainWorld('desktopWindow', {
  minimize: () => ipcRenderer.invoke('desktop-window:minimize'),
  close: () => ipcRenderer.invoke('desktop-window:close'),
})
