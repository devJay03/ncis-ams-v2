import { contextBridge, ipcRenderer } from 'electron'
import type { AttendanceApi } from '../shared/attendance'

function invoke<Input, Output>(channel: string) {
  return async (input?: Input): Promise<Output> => {
    const result = await ipcRenderer.invoke(`attendance:${channel}`, input) as { ok: true; value: Output } | { ok: false; error: string }
    if (!result.ok) throw new Error(result.error)
    return result.value
  }
}

const api: AttendanceApi = {
  snapshot: invoke('snapshot'),
  saveStudent: invoke('saveStudent'),
  saveClass: invoke('saveClass'),
  openSession: invoke('openSession'),
  closeSession: invoke('closeSession'),
  startRegistration: invoke('startRegistration'),
  cancelRegistration: invoke('cancelRegistration'),
  confirmRegistration: invoke('confirmRegistration'),
  revokeCard: invoke('revokeCard'),
  reconnectReader: invoke('reconnectReader'),
  report: invoke('report'),
  exportReport: invoke('exportReport'),
  onChange(callback) {
    const listener = () => callback()
    ipcRenderer.on('attendance:changed', listener)
    return () => { ipcRenderer.removeListener('attendance:changed', listener) }
  },
}

contextBridge.exposeInMainWorld('attendance', api)
