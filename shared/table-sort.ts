import { calendarDate } from './attendance-time'

export const tableSortDirections = ['ascending', 'descending'] as const
export type TableSortDirection = typeof tableSortDirections[number]
export type TableSort<Field extends string> = { field: Field; direction: TableSortDirection }
type SortValue = string | number | null | undefined
export type TableSortKey = SortValue | readonly SortValue[]

const text = new Intl.Collator('en-PH', { sensitivity: 'base', numeric: true })

function missing(value: SortValue) {
  return value == null || (typeof value === 'number' ? !Number.isFinite(value) : value.trim() === '')
}

function compareValues(left: SortValue, right: SortValue, direction: number) {
  const missingLeft = missing(left)
  const missingRight = missing(right)
  if (missingLeft || missingRight) return Number(missingLeft) - Number(missingRight)
  const comparison = typeof left === 'number' && typeof right === 'number'
    ? left - right : text.compare(String(left), String(right))
  return direction * comparison
}

export function sortTableRows<T>(rows: readonly T[], key: (row: T) => TableSortKey, direction: TableSortDirection,
  tieBreak?: (left: T, right: T) => number) {
  const order = direction === 'ascending' ? 1 : -1
  return rows.map(row => {
    const value = key(row)
    const values = typeof value === 'object' && value !== null ? value : [value]
    return { row, values }
  }).sort((left, right) => {
    const length = Math.min(left.values.length, right.values.length)
    for (let index = 0; index < length; index++) {
      const comparison = compareValues(left.values[index], right.values[index], order)
      if (comparison) return comparison
    }
    return order * (left.values.length - right.values.length) || tieBreak?.(left.row, right.row) || 0
  }).map(({ row }) => row)
}

export const weekdaySortKey = (date: string) => (calendarDate(date).getUTCDay() + 6) % 7

export function timeSortKey(time: string | null | undefined) {
  const match = time && /^(\d{2}):([0-5]\d)(?::([0-5]\d))?$/.exec(time)
  if (!match || Number(match[1]) > 23) return null
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0)
}
