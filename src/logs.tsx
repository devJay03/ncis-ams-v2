import { useEffect, useState } from 'react'
import { Eye, ListChecks, Search } from 'lucide-react'
import type { AttendanceApi } from '../shared/attendance'
import { attendanceClock, formatAttendanceTime } from '../shared/attendance-time'
import { auditActions, defaultAuditSort, type AuditAction, type AuditEntry, type AuditFields, type AuditPage, type AuditValue } from '../shared/audit'
import { reportDateLabel } from '../shared/ojt-weekly'
import { dayLabel, type ScheduleDay } from '../shared/schedule'
import { PageBanner } from '@/components/desktop-layout'
import { EmptyState } from '@/components/empty-state'
import { TablePagination } from '@/components/table-pagination'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { TablePageSizeSelect } from '@/components/table-page-size-select'
import { useTablePagination, useTableSort } from '@/lib/use-table-pagination'
import { TableSortHeader } from '@/components/table-sort-header'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errorText } from '@/lib/utils'

const timestampLabel = (timestamp: string) => {
  const instant = new Date(timestamp)
  return `${reportDateLabel(attendanceClock(instant).date)}, ${formatAttendanceTime(instant, { seconds: true })}`
}

export function LogsPage({ api }: { api: AttendanceApi }) {
  const [search, setSearch] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [action, setAction] = useState<AuditAction | ''>('')
  const { page, pageSize, setPage, resetPage, sizeSelect } = useTablePagination()
  const { sort, sortHeader } = useTableSort(defaultAuditSort)
  const [data, setData] = useState<AuditPage>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [selection, setSelection] = useState<{ code: string; trigger: HTMLButtonElement }>()
  const invalidRange = Boolean(from && to && from > to)
  const filtering = Boolean(search.trim() || from || to || action)

  useEffect(() => api.onAuditLogsReset(() => {
    setSelection(undefined)
    setPage(1)
    setRetry(value => value + 1)
  }), [api, setPage])

  useEffect(() => {
    setData(undefined)
    setError('')
    if (invalidRange) return
    let active = true
    const timer = window.setTimeout(() => {
      void api.listAuditLogs({ search, from, to, action, page, pageSize, sort }).then(result => {
        if (active) setData(result)
      }).catch(reason => { if (active) setError(errorText(reason)) })
    }, 150)
    return () => { active = false; window.clearTimeout(timer) }
  }, [api, search, from, to, action, page, pageSize, sort, invalidRange, retry])

  return <>
    <PageBanner title="Logs" />
    <Card>
      <div className="table-toolbar directory-toolbar paged-table-toolbar">
        <div className="directory-filters audit-filters">
          <TablePageSizeSelect {...sizeSelect} />
          <label className="search-box"><Search size={17} aria-hidden />
            <Input type="search" aria-label="Search by code, action, or username" placeholder="Search logs" maxLength={160}
              value={search} onChange={event => { setSearch(event.target.value); resetPage() }} />
          </label>
          <div className="audit-date-range">
            <Input className="calendar-date-filter" type="date" aria-label="Start date" value={from} max="9999-12-31"
              onChange={event => { setFrom(event.target.value); resetPage() }} />
            <span aria-hidden="true">To</span>
            <Input className="calendar-date-filter" type="date" aria-label="End date" value={to} max="9999-12-31"
              aria-invalid={invalidRange || undefined} onChange={event => { setTo(event.target.value); resetPage() }} />
          </div>
          <Select value={action || 'all'} onValueChange={value => { setAction(value === 'all' ? '' : value as AuditAction); resetPage() }}>
            <SelectTrigger aria-label="Filter by action type"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Actions</SelectItem>
              {Object.entries(auditActions).map(([value, title]) => <SelectItem key={value} value={value}>{title}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Audit logs table" aria-busy={!invalidRange && !error && !data}>
        <table className="directory-table audit-table">
          <thead><tr>
            <TableSortHeader {...sortHeader('code', 'Code', resetPage)} />
            <TableSortHeader {...sortHeader('timestamp', 'Timestamp', resetPage)} />
            <TableSortHeader {...sortHeader('summary', 'User Action', resetPage)} />
            <th scope="col" className="right">Actions</th>
          </tr></thead>
          <tbody>{data?.rows.map(row => <tr key={row.code}>
            <td><strong>{row.code}</strong></td>
            <td><time dateTime={row.timestamp}>{timestampLabel(row.timestamp)}</time></td>
            <td><strong>{row.summary}</strong></td>
            <td><div className="row-actions">
              <Button aria-label={`View log ${row.code}`} aria-haspopup="dialog"
                onClick={event => setSelection({ code: row.code, trigger: event.currentTarget })}><Eye aria-hidden /> View</Button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>
      {invalidRange ? <p className="table-toolbar inline-error" role="alert">The end date must be on or after the start date.</p>
        : error ? <div className="table-toolbar" role="alert"><span>{error}</span>
          <Button variant="outline" onClick={() => setRetry(value => value + 1)}>Retry</Button></div>
        : !data ? <p className="table-toolbar subtle" role="status">Loading logs…</p>
        : !data.rows.length && <EmptyState icon={<ListChecks size={22} aria-hidden />}
          title={filtering ? 'No matching logs' : 'No audit logs yet'}
          description={filtering ? 'Try a different search or filter.' : 'Recorded activity appears here.'} />}
      {!invalidRange && !error && data && <TablePagination {...data} label="logs" singular="log" onPage={setPage} />}
    </Card>
    {selection && <LogDetails api={api} {...selection} close={() => setSelection(undefined)} />}
  </>
}

function LogDetails({ api, code, trigger, close }: { api: AttendanceApi; code: string; trigger: HTMLButtonElement; close: () => void }) {
  const [entry, setEntry] = useState<AuditEntry>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void api.getAuditLog(code).then(result => {
      if (!active) return
      if (result) setEntry(result)
      else setError('This audit log is unavailable.')
    }).catch(reason => { if (active) setError(errorText(reason)) })
    return () => { active = false }
  }, [api, code])

  const affected = entry && Object.fromEntries(Object.entries(entry.details).filter(([label]) => label.startsWith('Affected ')))
  const details = entry && Object.fromEntries(Object.entries(entry.details).filter(([label]) => !label.startsWith('Affected ')))
  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent className="settings-dialog attendee-dialog audit-dialog" aria-describedby={undefined}
      onCloseAutoFocus={event => { event.preventDefault(); trigger.focus() }}>
      <DialogTitle>Log Details</DialogTitle>
      <div className="attendee-dialog-body audit-dialog-body">
        {error ? <p role="alert" className="inline-error">{error}</p> : !entry ? <p role="status">Loading details…</p> : <>
          <section aria-label="Audit entry"><AuditDetailFields fields={{
            Code: entry.code, Timestamp: timestampLabel(entry.timestamp), Actor: entry.username ?? 'Unknown actor',
            ...(entry.actorId === null ? {} : { 'Actor ID': entry.actorId }),
            Action: entry.summary, 'Action type': auditActions[entry.action], Result: entry.result,
            Mode: entry.developer ? 'Developer Mode' : 'Normal',
          }} /></section>
          {affected && Object.keys(affected).length > 0 && <section><h3>Affected records</h3><AuditDetailFields fields={affected} /></section>}
          {details && Object.keys(details).length > 0 && <section><h3>Operation details</h3><AuditDetailFields fields={details} /></section>}
        </>}
      </div>
      <div className="settings-actions"><Button variant="secondary" onClick={close}>Close</Button></div>
    </DialogContent>
  </Dialog>
}

function AuditDetailFields({ fields }: { fields: AuditFields }) {
  if (!Object.keys(fields).length) return <span>None</span>
  return <dl className="audit-detail-fields">{Object.entries(fields).map(([label, value]) => {
    const slot = /^(mon|tue|wed|thu|fri|sat|sun)_(in|out)$/.exec(label)
    return <div key={label}><dt>{slot ? `${dayLabel(slot[1] as ScheduleDay)} time ${slot[2]}` : label}</dt>
      <dd><AuditDetailValue value={value} /></dd></div>
  })}</dl>
}

function AuditDetailValue({ value }: { value: AuditValue }) {
  if (value === null || value === '') return '—'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (Array.isArray(value)) return value.length
    ? <ul>{value.map((item, index) => <li key={index}><AuditDetailValue value={item} /></li>)}</ul>
    : 'None'
  if (typeof value === 'object') return <AuditDetailFields fields={value} />
  if (typeof value === 'string' && /^\d{2}:\d{2}(:\d{2})?$/.test(value)) return formatAttendanceTime(value, { fallback: value })
  return value
}
