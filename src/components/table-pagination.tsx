import { Button } from '@/components/ui/button'

export function TablePagination({ page, pageCount, total, label, singular = label, onPage }: {
  page: number; pageCount: number; total: number; label: string; singular?: string; onPage: (page: number) => void
}) {
  const count = `${total} ${total === 1 ? singular : label}`
  if (pageCount <= 1) return <div className="table-toolbar table-pagination"><p role="status">{count}</p></div>

  return <nav className="table-toolbar table-pagination" aria-label={`${label} pages`}>
    <p role="status">Page {page} of {pageCount} · {count}</p>
    <div className="row-actions">
      <Button variant="secondary" disabled={page === 1} onClick={() => onPage(page - 1)}>Previous</Button>
      <Button variant="secondary" disabled={page === pageCount} onClick={() => onPage(page + 1)}>Next</Button>
    </div>
  </nav>
}
