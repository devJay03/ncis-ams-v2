import { useEffect, useState, type FormEvent } from 'react'
import { ArrowLeft, ClipboardList, Filter, RotateCcw } from 'lucide-react'
import type { AttendanceApi, AttendeeAttendanceRecord } from '../shared/attendance'
import { calendarDate, formatAttendanceTime } from '../shared/attendance-time'
import { attendanceSortKeys } from '../shared/attendance-table'
import { weekdaySortKey } from '../shared/table-sort'
import type { AttendeeRow } from '../shared/attendee'
import { PageBanner } from '@/components/desktop-layout'
import { EmptyState } from '@/components/empty-state'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useSortedTablePage } from '@/lib/use-table-pagination'
import { TableSortHeader } from '@/components/table-sort-header'
import { TablePageSizeSelect } from '@/components/table-page-size-select'
import { TablePagination } from '@/components/table-pagination'
import { Input } from '@/components/ui/input'
import { errorText } from '@/lib/utils'
import { Remarks } from './attendance'

const weekdays = new Intl.DateTimeFormat('en-PH', { timeZone: 'UTC', weekday: 'long' })
const dates = new Intl.DateTimeFormat('en-PH', { timeZone: 'UTC', dateStyle: 'medium' })
const noDates = { from: '', to: '' }

export function AttendeeRecords({ api, attendee, schedule, goBack }: {
  api: AttendanceApi; attendee: AttendeeRow; schedule: string; goBack: () => void
}) {
  const [draft, setDraft] = useState(noDates)
  const [filters, setFilters] = useState(noDates)
  const [rangeError, setRangeError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{
    filters: typeof noDates; retry: number; rows: AttendeeAttendanceRecord[]; error?: string
  } | null>(null)
  const current = result?.filters === filters && result.retry === retry ? result : null

  useEffect(() => {
    let active = true
    let version = 0
    const load = () => {
      const latest = ++version
      void api.attendeeAttendance({ attendeeId: attendee.id, ...filters }).then(rows => {
        if (active && latest === version) setResult({ filters, retry, rows })
      }).catch(error => {
        if (active && latest === version) setResult({ filters, retry, rows: [], error: errorText(error) })
      })
    }
    const unsubscribe = api.onChange(load)
    const timer = window.setInterval(load, 60_000)
    load()
    return () => { active = false; unsubscribe(); window.clearInterval(timer) }
  }, [api, attendee.id, filters, retry])

  const { rows: pageRows, sizeSelect, resetPage, pagination, sortHeader } = useSortedTablePage(current?.rows ?? [], {
    ...attendanceSortKeys,
    dateLogged: row => row.dateLogged,
    day: row => weekdaySortKey(row.dateLogged),
  }, { field: 'dateLogged', direction: 'descending' })

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (draft.from && draft.to && draft.from > draft.to) {
      setRangeError(true)
      event.currentTarget.querySelector<HTMLInputElement>('#history-to')?.focus()
      return
    }
    setRangeError(false)
    setFilters(draft)
    resetPage()
  }

  function reset() {
    setDraft(noDates)
    setFilters(noDates)
    setRangeError(false)
    resetPage()
  }

  return <>
    <PageBanner title="Attendance History" action={<Button variant="secondary" onClick={goBack}>
      <ArrowLeft aria-hidden /> Back to Attendees
    </Button>} />
    <Card className="attendance-history-identity">
      <h2>{attendee.name}</h2>
      <dl className="attendance-details">
        <div><dt>ID number</dt><dd>{attendee.number}</dd></div>
        <div><dt>Attendee type</dt><dd>{attendee.attendeeType ?? 'Unassigned'}</dd></div>
        <div><dt>Assigned schedule</dt><dd>{schedule}</dd></div>
      </dl>
    </Card>
    <Card className="attendance-history">
      <form className="weekly-filters paged-table-toolbar" onSubmit={apply}>
        <TablePageSizeSelect {...sizeSelect} />
        <div>
          <label className="form-label" htmlFor="history-from">From Date</label>
          <Input id="history-from" type="date" min="0001-01-01" max="9999-12-31" value={draft.from}
            onChange={event => { setDraft({ ...draft, from: event.target.value }); setRangeError(false) }} />
        </div>
        <div>
          <label className="form-label" htmlFor="history-to">To Date</label>
          <Input id="history-to" type="date" min="0001-01-01" max="9999-12-31" value={draft.to}
            aria-invalid={rangeError || undefined} aria-describedby={rangeError ? 'history-date-error' : undefined}
            onChange={event => { setDraft({ ...draft, to: event.target.value }); setRangeError(false) }} />
        </div>
        <div className="history-filter-actions">
          <Button type="submit"><Filter aria-hidden /> Apply</Button>
          <Button variant="secondary" onClick={reset}><RotateCcw aria-hidden /> Reset</Button>
        </div>
      </form>
      {rangeError && <p id="history-date-error" className="inline-error" role="alert">To Date must be on or after From Date.</p>}
      <div className="attendance-table-viewport" role="region" aria-label="Attendee attendance records" tabIndex={0}>
        <table className="attendance-table attendance-history-table attendance-striped">
          <thead><tr>
            <TableSortHeader {...sortHeader('dateLogged', 'Date')} />
            <TableSortHeader {...sortHeader('day', 'Day')} />
            <TableSortHeader {...sortHeader('timeIn', 'Time In')} />
            <TableSortHeader {...sortHeader('timeOut', 'Time Out')} />
            <TableSortHeader {...sortHeader('remarks', 'Remarks')} />
          </tr></thead>
          <tbody>
            {pageRows.map(row => {
              const date = calendarDate(row.dateLogged)
              const fallback = row.remark && row.remark !== 'Awaiting attendance' ? '—' : 'Pending'
              return <tr key={`${row.dateLogged}/${row.id}`}>
                <td><time dateTime={row.dateLogged}>{dates.format(date)}</time></td>
                <td>{weekdays.format(date)}</td>
                <td>{formatAttendanceTime(row.timeIn, { fallback })}</td>
                <td>{formatAttendanceTime(row.timeOut, { fallback })}</td>
                <td><Remarks row={row} /></td>
              </tr>
            })}
            {!pageRows.length && <tr><td colSpan={5}>
              {!current ? <p role="status" className="subtle">Loading attendance records…</p> :
                current.error ? <div className="history-load-error">
                  <p role="alert" className="inline-error">{current.error}</p>
                  <Button variant="secondary" onClick={() => setRetry(retry + 1)}><RotateCcw aria-hidden /> Retry</Button>
                </div> : <EmptyState icon={<ClipboardList size={22} aria-hidden />} title="No attendance records"
                  description={filters.from || filters.to ? 'No records match the selected dates.' : 'This attendee has no recorded attendance.'} />}
            </td></tr>}
          </tbody>
        </table>
      </div>
      {current && !current.error && <TablePagination {...pagination} label="records" singular="record" />}
    </Card>
  </>
}
