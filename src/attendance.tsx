import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, ClipboardList, LayoutDashboard, Nfc, RotateCw, Search, TriangleAlert } from 'lucide-react'
import type { AttendeeAttendanceRecord, DailyAttendance, ScanResult, Snapshot } from '../shared/attendance'
import { attendanceClock, attendanceTimeZone, formatAttendanceTime } from '../shared/attendance-time'
import { excuseLabel } from '../shared/calendar-event'
import { renderedHours } from '../shared/ojt-weekly'
import { attendancePage, attendancePageSize, filterAndSortAttendance, type AttendanceSort } from '../shared/attendance-table'
import { EmptyState } from '@/components/empty-state'
import { ScrollControls } from '@/components/scroll-controls'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { DeveloperClock, useApplicationTime } from '@/components/developer-clock'

const stationDate = new Intl.DateTimeFormat('en-PH', {
  timeZone: attendanceTimeZone, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
})
function AttendanceClock({ offsetMs }: { offsetMs: number | null }) {
  const now = useApplicationTime(offsetMs)
  return <Card className="attendance-side-card attendance-clock">
    <h2>Date and Time</h2>
    <time className="subtle" dateTime={attendanceClock(now).date}>{stationDate.format(now)}</time>
    <time className="attendance-clock-time" dateTime={now.toISOString()}>{formatAttendanceTime(now, { seconds: true })}</time>
  </Card>
}

type ReaderControls = { retrying: boolean; retry: () => void }

const alertIcons = { success: CircleCheck, error: CircleAlert, warning: TriangleAlert, idle: Nfc }

function scanTone(scan: ScanResult | null): keyof typeof alertIcons {
  if (!scan) return 'idle'
  if (scan.kind === 'recorded') return 'success'
  if (scan.kind === 'error' || scan.kind === 'unregistered' || scan.severity === 'error') return 'error'
  return 'warning'
}

function AttendanceAlert({ tone, message, detail }: {
  tone: keyof typeof alertIcons; message: string; detail?: string
}) {
  const Icon = alertIcons[tone]
  return <div className={`attendance-alert attendance-alert-${tone}`} role="status">
    <Icon size={18} aria-hidden />
    <div><strong>{message}</strong>{detail && <p>{detail}</p>}</div>
  </div>
}

function AttendanceAlerts({ reader, scan, holidayNames, retrying, retry }: ReaderControls & {
  reader: Snapshot['reader']; scan: ScanResult | null; holidayNames: string[]
}) {
  const scannerError = reader.state === 'missing' ? 'Scanner disconnected'
    : reader.state === 'unavailable' ? 'Scanner unavailable' : null
  const result = reader.state === 'ready' ? scan : null
  return <Card className="attendance-side-card attendance-alerts">
    <h2>Attendance Alerts</h2>
    <AttendanceAlert tone={scannerError ? 'error' : scanTone(result)}
      message={scannerError ?? result?.message ?? 'Waiting for scan'}
      detail={scannerError ? reader.error ?? undefined : result?.name} />
    {scannerError && <Button variant="outline" className="attendance-alert-retry" disabled={retrying} onClick={retry}>
      <RotateCw aria-hidden /> {retrying ? 'Checking scanner…' : 'Retry scanner connection'}
    </Button>}
    {result?.kind === 'recorded' && holidayNames.length > 0 &&
      <AttendanceAlert tone="warning" message="Holiday attendance is excused for the covered hours." detail={holidayNames.join(', ')} />}
  </Card>
}

export function Remarks({ row, unavailable = 'Unavailable' }: {
  row: Omit<AttendeeAttendanceRecord, 'id' | 'dateLogged'>
  unavailable?: string
}) {
  const remark = row.remark ?? [
    row.timeInRemark ?? (row.timeIn ? unavailable : 'Pending time in'),
    row.timeOut ? row.timeOutRemark ?? unavailable : 'Pending time out',
  ].join(' / ')
  return <><span title={row.timeOutRemark === 'Overtime' ? `${remark} (time-based overtime remark only)` : remark}>{remark}</span>
    {row.excuse && <small className="event-remark subtle">{excuseLabel(row.excuse)} · {renderedHours(row.excuse.requiredSeconds)} required</small>}</>
}

function LatestAttendee({ row }: { row: DailyAttendance | undefined }) {
  return <Card className="attendance-side-card">
    <h2>Latest scanned attendee</h2>
    <dl className="attendance-details attendance-latest-details">
      <div><dt>ID number</dt><dd title={row?.number}>{row?.number ?? 'N/A'}</dd></div>
      <div><dt>Full name</dt><dd title={row?.name}>{row?.name ?? 'N/A'}</dd></div>
      <div><dt>Type</dt><dd>{row?.attendeeType ?? 'N/A'}</dd></div>
      <div><dt>Assigned schedule</dt><dd title={row?.scheduleTitle ?? undefined}>{row?.scheduleTitle ?? 'N/A'}</dd></div>
      <div><dt>Scheduled in</dt><dd>{formatAttendanceTime(row?.scheduledIn)}</dd></div>
      <div><dt>Scheduled out</dt><dd>{formatAttendanceTime(row?.scheduledOut)}</dd></div>
      <div><dt>Actual in</dt><dd>{formatAttendanceTime(row?.timeIn, { fallback: row ? 'Pending' : 'N/A' })}</dd></div>
      <div><dt>Actual out</dt><dd>{formatAttendanceTime(row?.timeOut, { fallback: row ? 'Pending' : 'N/A' })}</dd></div>
      <div className="attendance-detail-wide"><dt>Remarks</dt><dd>{row ? <Remarks row={row} unavailable="N/A" /> : 'N/A'}</dd></div>
    </dl>
  </Card>
}

export function AttendanceSortHeader({ label, direction, onSort }: {
  label: string; direction?: AttendanceSort['direction']; onSort: () => void
}) {
  const Icon = direction === 'ascending' ? ArrowUp : direction === 'descending' ? ArrowDown : ArrowUpDown
  return <th scope="col" aria-sort={direction}>
    <Button variant="ghost" className="attendance-sort" onClick={onSort}>{label}<Icon aria-hidden /></Button>
  </th>
}

export function AttendancePagination({ selection, total, size, onPage, label = 'Attendance pages' }: {
  selection: { start: number; page: number; pageCount: number; rows: readonly unknown[] }
  total: number; size: number; onPage: (page: number) => void; label?: string
}) {
  return <nav className="attendance-pagination" aria-label={label}>
    <p className="subtle" aria-live="polite">
      {total ? `${selection.start + 1}–${selection.start + selection.rows.length} of ${total}` : '0 results'}
      {' · '}{size} per page
    </p>
    <div className="attendance-page-buttons">
      <Button variant="secondary" className="icon-button" aria-label="Previous page" disabled={selection.page === 0}
        onClick={() => onPage(selection.page - 1)}><ChevronLeft aria-hidden /></Button>
      <span className="subtle">Page {selection.page + 1} of {selection.pageCount}</span>
      <Button variant="secondary" className="icon-button" aria-label="Next page" disabled={selection.page + 1 >= selection.pageCount}
        onClick={() => onPage(selection.page + 1)}><ChevronRight aria-hidden /></Button>
    </div>
  </nav>
}

function TodayAttendance({ rows }: { rows: DailyAttendance[] }) {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<AttendanceSort>({ field: 'timeIn', direction: 'descending' })
  const [pageIndex, setPageIndex] = useState(0)
  const [size, setSize] = useState(10)
  const viewport = useRef<HTMLDivElement>(null)
  const header = useRef<HTMLTableSectionElement>(null)
  const filtered = useMemo(() => filterAndSortAttendance(rows, query, sort), [rows, query, sort])
  const selection = attendancePage(filtered, pageIndex, size)

  useLayoutEffect(() => {
    const area = viewport.current
    const tableHeader = header.current
    if (!area || !tableHeader) return
    const measure = () => {
      const rowHeight = parseFloat(getComputedStyle(area).getPropertyValue('--attendance-row-height'))
      setSize(attendancePageSize(area.clientHeight - tableHeader.offsetHeight, rowHeight))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    observer.observe(tableHeader)
    measure()
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (selection.page !== pageIndex) setPageIndex(selection.page)
  }, [selection.page, pageIndex])

  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0
  }, [selection.page, size, query, sort])

  function sortColumn(field: AttendanceSort['field']) {
    setSort({ field, direction: sort.field === field && sort.direction === 'ascending' ? 'descending' : 'ascending' })
    setPageIndex(0)
  }

  function sortHeader(field: AttendanceSort['field'], label: string) {
    return <AttendanceSortHeader label={label} direction={sort.field === field ? sort.direction : undefined}
      onSort={() => sortColumn(field)} />
  }

  return <Card className="attendance-feed" aria-labelledby="today-attendance">
    <div className="table-toolbar attendance-toolbar">
      <h2 id="today-attendance">Today’s attendance</h2>
      <label className="search-box">
        <Search size={16} aria-hidden />
        <Input type="search" aria-label="Search by name or ID number" placeholder="Search name or ID" value={query}
          onChange={event => { setQuery(event.target.value); setPageIndex(0) }} />
      </label>
    </div>
    <div className="attendance-table-viewport" ref={viewport} tabIndex={0} role="region" aria-label="Today’s attendance table">
      <table className="attendance-table attendance-live-table attendance-striped">
        <thead ref={header}><tr>
          <th scope="col">ID number</th>
          {sortHeader('name', 'Name')}
          <th scope="col">Type</th>
          {sortHeader('timeIn', 'Time in')}
          {sortHeader('timeOut', 'Time out')}
          <th scope="col">Remarks</th>
        </tr></thead>
        <tbody>
          {selection.rows.map(row => <tr key={row.id}>
            <td title={row.number}>{row.number}</td>
            <td title={row.name}>{row.name}</td>
            <td>{row.attendeeType ?? '—'}</td>
            <td>{formatAttendanceTime(row.timeIn, { fallback: row.remark && row.remark !== 'Awaiting attendance' ? '—' : 'Pending' })}</td>
            <td>{formatAttendanceTime(row.timeOut, { fallback: row.remark && row.remark !== 'Awaiting attendance' ? '—' : 'Pending' })}</td>
            <td><Remarks row={row} /></td>
          </tr>)}
          {!selection.rows.length && <tr><td colSpan={6}>
            <EmptyState icon={<ClipboardList size={22} aria-hidden />}
              title={query.trim() ? 'No matching attendance' : 'No attendance recorded today'}
              description={query.trim() ? 'Try a different name or ID number.' : 'Successful scans will appear here.'} />
          </td></tr>}
        </tbody>
      </table>
    </div>
    <AttendancePagination selection={selection} total={filtered.length} size={size} onPage={setPageIndex} />
  </Card>
}

export function AttendanceLayout({ children, notice, goToDashboard, clockOffset }: {
  children: ReactNode; notice: ReactNode; goToDashboard: () => void; clockOffset: number | null
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const main = useRef<HTMLElement>(null)
  useEffect(() => heading.current?.focus(), [])

  return <div className="scroll-controls-frame attendance-live-frame">
    <main ref={main} className="attendance-live" tabIndex={0}>
      <header className="attendance-live-header">
        <h1 ref={heading} tabIndex={-1}>Live attendance</h1>
        {clockOffset !== null && <DeveloperClock offsetMs={clockOffset} />}
        <Button variant="secondary" onClick={goToDashboard}><LayoutDashboard aria-hidden /> Go to Dashboard</Button>
      </header>
      {notice}
      {children}
    </main>
    <ScrollControls target={main} />
  </div>
}

export function LiveAttendancePage({ state, retrying, retry }: { state: Snapshot } & ReaderControls) {
  const deadline = state.latestScan?.expiresAt
  const [expiredDeadline, setExpiredDeadline] = useState<number>()
  useEffect(() => {
    if (deadline === undefined) return
    const timer = window.setTimeout(() => setExpiredDeadline(deadline), Math.max(0, deadline - Date.now()))
    return () => window.clearTimeout(timer)
  }, [deadline])

  const latest = deadline !== undefined && expiredDeadline !== deadline && Date.now() < deadline
    ? state.dailyAttendance.find(row => row.id === state.latestScan?.attendanceId) : undefined
  const scan = state.scan && attendanceClock(new Date(state.scan.tappedAt)).date === state.attendanceDate ? state.scan : null
  const holidays = scan?.kind === 'recorded' ? state.dailyAttendance.find(row => row.id === scan.attendanceId)
    ?.excuse?.events.filter(event => event.type === 'Holiday').map(event => event.name) ?? [] : []

  return <div className="attendance-live-grid">
    <div className="attendance-live-side">
      <AttendanceClock offsetMs={state.clock.offsetMs} />
      <AttendanceAlerts reader={state.reader} scan={scan} holidayNames={holidays} retrying={retrying} retry={retry} />
      <LatestAttendee row={latest} />
    </div>
    <TodayAttendance key={`${state.attendanceDate}/${state.clock.offsetMs !== null}`} rows={state.dailyAttendance} />
  </div>
}
