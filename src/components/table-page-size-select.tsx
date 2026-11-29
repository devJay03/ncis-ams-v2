import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { tablePageSizes, type TablePageSize } from '../../shared/table-pagination'

export function TablePageSizeSelect({ value, onValueChange }: {
  value: TablePageSize
  onValueChange: (value: TablePageSize) => void
}) {
  return <Select value={value} onValueChange={onValueChange}>
    <SelectTrigger className="table-page-size" aria-label="Rows per page"><SelectValue /></SelectTrigger>
    <SelectContent>
      {tablePageSizes.map(size => <SelectItem key={size} value={size}>{size === 'all' ? 'All' : size}</SelectItem>)}
    </SelectContent>
  </Select>
}
