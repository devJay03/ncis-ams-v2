import { Button } from '@/components/ui/button'

export function TablePagination({ page, pageCount, total, label, onPage }: {
  page: number; pageCount: number; total: number; label: string; onPage: (page: number) => void
}) {
  if (pageCount <= 1) return null

  return <nav className="table-toolbar attendee-pagination" aria-label={`${label} pages`}>
    <p role="status">Page {page} of {pageCount} · {total} {label}</p>
    <div className="row-actions">
      <Button variant="secondary" disabled={page === 1} onClick={() => onPage(page - 1)}>Previous</Button>
      <Button variant="secondary" disabled={page === pageCount} onClick={() => onPage(page + 1)}>Next</Button>
    </div>
  </nav>
}
