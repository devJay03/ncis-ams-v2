import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { attendanceTimeZone } from '../../shared/attendance-time'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function localTime(timestamp: string) {
  return new Date(timestamp).toLocaleTimeString('en-PH', { timeZone: attendanceTimeZone, hour: 'numeric', minute: '2-digit', second: '2-digit' })
}
