import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import type { TableSortDirection } from '../../shared/table-sort'
import { Button } from '@/components/ui/button'

export function TableSortHeader({ label, direction, onSort, className }: {
  label: string; direction?: TableSortDirection; onSort: () => void; className?: string
}) {
  const Icon = direction === 'ascending' ? ArrowUp : direction === 'descending' ? ArrowDown : ArrowUpDown
  return <th scope="col" aria-sort={direction} className={className}>
    <Button variant="ghost" className="table-sort" onClick={onSort}><span>{label}</span><Icon aria-hidden /></Button>
  </th>
}
