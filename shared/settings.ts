import type { DailyAttendance } from './attendance'

export type DateRange = { from: string; to: string }
export type ArchivePreview = { count: number; token: string; sample: ArchivedAttendance[] }
export type ArchiveQuery = DateRange & { search: string; page: number }
export type ArchivedAttendance = DailyAttendance & { dateLogged: string; isTest: boolean }
export type ArchivePage = { rows: ArchivedAttendance[]; count: number; page: number; pages: number }
export type ClockState = { unlocked: boolean; offsetMs: number | null }
export type ClockInput = { date: string; time: string }
export type PasswordChange = { currentPassword: string; newPassword: string; confirmation: string }
export type BackupSelection = { token: string; filename: string }
export type BackupRestoreResult = { authenticated: boolean }

export const passwordRequirements = 'Use 12–128 characters and at least three of these: uppercase letters, lowercase letters, numbers, and symbols.'

export function passwordChangeError({ currentPassword, newPassword, confirmation }: PasswordChange) {
  if (!currentPassword) return 'Enter your current password.'
  if (newPassword !== confirmation) return 'The new passwords must match.'
  if (newPassword === currentPassword) return 'Choose a password different from your current password.'
  const groups = [/\p{Lu}/u, /\p{Ll}/u, /\p{N}/u, /[\p{P}\p{S}]/u]
  if (newPassword.length < 12 || newPassword.length > 128 || groups.filter(group => group.test(newPassword)).length < 3) {
    return passwordRequirements
  }
  return null
}
