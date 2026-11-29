import { useState } from 'react'
import { defaultTablePageSize, paginateTableRows, type TablePageSize } from '../../shared/table-pagination'
import { sortTableRows, type TableSort, type TableSortKey } from '../../shared/table-sort'

export function useTablePagination() {
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState<TablePageSize>(defaultTablePageSize)
  const resetPage = () => setPage(1)
  return {
    page, pageSize, setPage, resetPage,
    sizeSelect: {
      value: pageSize,
      onValueChange: (value: TablePageSize) => { setPageSize(value); resetPage() },
    },
  }
}

export function useTablePage<T>(matches: readonly T[]) {
  const { page, pageSize, setPage, resetPage, sizeSelect } = useTablePagination()
  const { page: currentPage, pageCount, total, rows } = paginateTableRows(matches, page, pageSize)
  if (currentPage !== page) setPage(currentPage)
  return { pageSize, resetPage, sizeSelect, rows, pagination: { page: currentPage, pageCount, total, onPage: setPage } }
}

export function useTableSort<Field extends string>(initial: TableSort<Field>) {
  const [selection, setSelection] = useState<TableSort<Field>>()
  const sort = selection ?? initial
  function sortHeader(field: Field, label: string, resetPage: () => void, className?: string) {
    return {
      label, className, direction: sort.field === field ? sort.direction : undefined,
      onSort: () => {
        setSelection({
          field, direction: sort.field === field && sort.direction === 'ascending' ? 'descending' : 'ascending',
        })
        resetPage()
      },
    }
  }
  return { sort, selection, sortHeader }
}

export function useSortedTablePage<T, Field extends string>(matches: readonly T[],
  keys: Record<Field, (row: T) => TableSortKey>, initial: TableSort<NoInfer<Field>>,
  options: { sortInitial?: boolean; tieBreak?: (left: T, right: T) => number } = {}) {
  const { sort, selection, sortHeader } = useTableSort<Field>(initial)
  const sorted = selection || options.sortInitial
    ? sortTableRows(matches, keys[sort.field], sort.direction, options.tieBreak) : matches
  const page = useTablePage(sorted)
  return {
    ...page, sortField: sort.field, sortDirection: sort.direction,
    sortHeader: (field: Field, label: string, className?: string) => sortHeader(field, label, page.resetPage, className),
  }
}
