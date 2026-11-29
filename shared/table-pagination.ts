export const tablePageSizes = ['10', '20', '50', 'all'] as const
export type TablePageSize = typeof tablePageSizes[number]
export const defaultTablePageSize: TablePageSize = '10'

export function tablePageRange(total: number, requestedPage: number, size: TablePageSize) {
  const limit = size === 'all' ? Math.max(1, total) : Number(size)
  const pageCount = Math.max(1, Math.ceil(total / limit))
  const page = Math.max(1, Math.min(requestedPage, pageCount))
  return { page, pageCount, limit, offset: (page - 1) * limit }
}

export function paginateTableRows<T>(matches: readonly T[], requestedPage: number, size: TablePageSize) {
  const { page, pageCount, limit, offset } = tablePageRange(matches.length, requestedPage, size)
  return { page, pageCount, total: matches.length, rows: matches.slice(offset, offset + limit) }
}
