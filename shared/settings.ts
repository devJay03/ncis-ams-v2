import type { DailyAttendance } from './attendance'

export type DateRange = { from: string; to: string }
export type ArchivePreview = { count: number; token: string; sample: ArchivedAttendance[] }
export type ArchiveQuery = DateRange & { search: string; page: number }
export type ArchivedAttendance = DailyAttendance & { dateLogged: string; isTest: boolean }
export type ArchivePage = { rows: ArchivedAttendance[]; count: number; page: number; pages: number }
export type ClockState = { unlocked: boolean; offsetMs: number | null }
export type ClockInput = { date: string; time: string }
export type PasswordChange = { currentPassword: string; newPassword: string; confirmation: string }
export type BackupSelection = { token: string; filename: string; complete: boolean }
export type BackupRestoreResult = { authenticated: boolean }

export const windowPresets = {
  '1280x720': [1280, 720], '1366x768': [1366, 768],
  '1600x900': [1600, 900], '1920x1080': [1920, 1080],
} as const
export type WindowMode = keyof typeof windowPresets | 'fullscreen' | 'fit'
export type DisplaySettings = { current: WindowMode; options: WindowMode[] }
export type ReportGenerationSettings = { ojtStartDate: string | null; cutoffStartDate: string | null }

export type BackupOperation = 'manual' | 'attendance-reset' | 'database-reset' | 'restore' | 'sql-import' | 'developer-reset'
export type BackupEntry = { filename: string; date: string; size: number; operation: BackupOperation }
export type DatabaseManagement = {
  size: number; attendees: number; attendance: number; folder: string; defaultFolder: boolean
  backups: BackupEntry[]; lastBackupDate: string | null; folderError: string | null
}
export type DatabaseConfirmation = { password: string; confirmation: string }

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
