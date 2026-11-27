import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, ClipboardList, LayoutDashboard, Nfc, Search } from 'lucide-react'
import type { DailyAttendance, ReaderStatus, Snapshot } from '../shared/attendance'
import { attendanceClock, attendanceTimeZone } from '../shared/attendance-time'
import { attendancePage, attendancePageSize, filterAndSortAttendance, type AttendanceSort } from '../shared/attendance-table'
import { ScannerAlert } from '@/components/scanner-alert'
import { EmptyState } from '@/components/empty-state'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { DeveloperClock, useApplicationTime } from '@/components/developer-clock'

const stationDate = new Intl.DateTimeFormat('en-PH', {
  timeZone: attendanceTimeZone, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
})
const stationTime = new Intl.DateTimeFormat('en-PH', {
  timeZone: attendanceTimeZone, hour: 'numeric', minute: '2-digit', second: '2-digit',
})

function AttendanceClock({ offsetMs }: { offsetMs: number | null }) {
  const now = useApplicationTime(offsetMs)
  return <div className="attendance-clock">
    <time className="subtle" dateTime={attendanceClock(now).date}>{stationDate.format(now)}</time>
    <time className="attendance-clock-time" dateTime={now.toISOString()}>{stationTime.format(now)}</time>
  </div>
}

function ScannerStatus({ reader }: { reader: ReaderStatus }) {
  const connected = reader.state === 'ready'
  const label = { ready: 'Scanner connected', checking: 'Checking scanner…', missing: 'Scanner disconnected', unavailable: 'Scanner unavailable' }
  return <span className={connected ? 'pill pill-green' : 'pill'} role="status">
    <i aria-hidden /> {label[reader.state]}
  </span>
}

type ReaderControls = { retrying: boolean; retry: () => void }

function Remarks({ row }: { row: DailyAttendance }) {
  const remark = [
    row.timeInRemark ?? (row.timeIn ? 'Unavailable' : 'Pending time in'),
    row.timeOut ? row.timeOutRemark ?? 'Unavailable' : 'Pending time out',
  ].join(' / ')
  return <span title={row.timeOutRemark === 'Overtime' ? `${remark} (time-based overtime remark only)` : remark}>{remark}</span>
}

function LatestAttendee({ row }: { row: DailyAttendance | undefined }) {
  return <Card className="attendance-side-card">
    <h2>Latest scanned attendee</h2>
    {row ? <dl className="attendance-details">
      <div><dt>ID number</dt><dd>{row.number}</dd></div>
      <div><dt>Full name</dt><dd>{row.name}</dd></div>
      <div className="attendance-detail-wide"><dt>Type</dt><dd>{row.attendeeType ?? '—'}</dd></div>
      <div className="attendance-detail-wide"><dt>Assigned schedule</dt><dd>{row.scheduleTitle ?? 'Unavailable'}</dd></div>
      <div><dt>Scheduled in</dt><dd>{row.scheduledIn ?? '—'}</dd></div>
      <div><dt>Scheduled out</dt><dd>{row.scheduledOut ?? '—'}</dd></div>
      <div><dt>Actual in</dt><dd>{row.timeIn ?? 'Pending'}</dd></div>
      <div><dt>Actual out</dt><dd>{row.timeOut ?? 'Pending'}</dd></div>
      <div className="attendance-detail-wide"><dt>Remarks</dt><dd><Remarks row={row} /></dd></div>
    </dl> : <EmptyState icon={<Nfc size={22} aria-hidden />} title="Waiting for the first scan" description="" />}
  </Card>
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
    const direction = sort.field === field ? sort.direction : undefined
    const Icon = direction === 'ascending' ? ArrowUp : direction === 'descending' ? ArrowDown : ArrowUpDown
    return <th scope="col" aria-sort={direction}>
      <Button variant="ghost" className="attendance-sort" onClick={() => sortColumn(field)}>{label}<Icon aria-hidden /></Button>
    </th>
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
      <table className="attendance-table attendance-live-table">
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
            <td>{row.timeIn ?? 'Pending'}</td>
            <td>{row.timeOut ?? 'Pending'}</td>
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
    <nav className="attendance-pagination" aria-label="Attendance pages">
      <p className="subtle" aria-live="polite">
        {filtered.length ? `${selection.start + 1}–${selection.start + selection.rows.length} of ${filtered.length}` : '0 results'}
        {' · '}{size} per page
      </p>
      <div className="attendance-page-buttons">
        <Button variant="outline" className="icon-button" aria-label="Previous page" disabled={selection.page === 0}
          onClick={() => setPageIndex(selection.page - 1)}><ChevronLeft aria-hidden /></Button>
        <span className="subtle">Page {selection.page + 1} of {selection.pageCount}</span>
        <Button variant="outline" className="icon-button" aria-label="Next page" disabled={selection.page + 1 >= selection.pageCount}
          onClick={() => setPageIndex(selection.page + 1)}><ChevronRight aria-hidden /></Button>
      </div>
    </nav>
  </Card>
}

export function AttendanceLayout({ children, notice, goToDashboard, clockOffset }: {
  children: ReactNode; notice: ReactNode; goToDashboard: () => void; clockOffset: number | null
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])

  return <main className="attendance-live">
    <header className="attendance-live-header">
      <h1 ref={heading} tabIndex={-1}>Live attendance</h1>
      {clockOffset !== null && <DeveloperClock offsetMs={clockOffset} />}
      <Button variant="outline" onClick={goToDashboard}><LayoutDashboard aria-hidden /> Go to Dashboard</Button>
    </header>
    {notice}
    {children}
  </main>
}

export function LiveAttendancePage({ state, retrying, retry }: { state: Snapshot } & ReaderControls) {
  const latest = state.dailyAttendance.find(row => row.id === state.latestAttendanceId)
  const scan = state.scan && attendanceClock(new Date(state.scan.tappedAt)).date === state.attendanceDate ? state.scan : null
  const ready = state.reader.state === 'ready'

  return <div className="attendance-live-grid">
    <div className="attendance-live-side">
      <Card className="attendance-side-card attendance-station">
        <AttendanceClock offsetMs={state.clock.offsetMs} />
        <ScannerStatus reader={state.reader} />
        {ready && <p className="subtle">Tap your registered card for time in. Remove it before tapping again to record or update time out.</p>}
        {ready && <div className="attendance-scan-result" role="status">
          {scan && <>
            <strong className={scan.kind === 'recorded' ? 'attendance-scan-success' : 'attendance-scan-warning'}>{scan.message}</strong>
            {scan.name && <span className="subtle">{scan.name}</span>}
          </>}
        </div>}
      </Card>
      {!ready && <ScannerAlert status={state.reader} retrying={retrying} retry={retry} />}
      <LatestAttendee row={latest} />
    </div>
    <TodayAttendance key={`${state.attendanceDate}/${state.clock.offsetMs !== null}`} rows={state.dailyAttendance} />
  </div>
}
