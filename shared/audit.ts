import type { TablePageSize } from './table-pagination'
import type { TableSort } from './table-sort'

export const auditActions = {
  authentication: 'Sign-in & sign-out',
  backup: 'Backups',
  database: 'Database restore & reset',
  developer: 'Developer Mode',
  attendance: 'Attendance',
  attendee: 'Attendees',
  schedule: 'Schedules',
  event: 'Holidays & events',
  report: 'Reports',
  settings: 'Settings',
} as const

export type AuditAction = keyof typeof auditActions
export type AuditValue = string | number | boolean | null | AuditValue[] | { [label: string]: AuditValue }
export type AuditFields = Record<string, AuditValue>
export const auditSortFields = ['code', 'timestamp', 'summary'] as const
export type AuditSortField = typeof auditSortFields[number]
export const defaultAuditSort: TableSort<AuditSortField> = { field: 'timestamp', direction: 'descending' }
export type AuditQuery = {
  search: string; from: string; to: string; action: AuditAction | ''; page: number; pageSize?: TablePageSize
  sort?: TableSort<AuditSortField>
}
export type AuditRow = {
  code: string
  timestamp: string
  username: string | null
  action: AuditAction
  summary: string
  result: 'Succeeded' | 'Failed' | 'Cancelled' | 'Unconfirmed'
  developer: boolean
}
export type AuditEntry = AuditRow & {
  actorId: number | null
  details: AuditFields
}
export type AuditPage = { rows: AuditRow[]; total: number; page: number; pageCount: number }
