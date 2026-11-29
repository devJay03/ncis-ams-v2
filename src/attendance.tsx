import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Search } from 'lucide-react'
import type { AttendeeAttendanceRecord, DailyAttendance, ReaderStatus, ScanResult, Snapshot } from '../shared/attendance'
import { attendanceClock, attendanceTimeZone, formatAttendanceTime } from '../shared/attendance-time'
import { excuseLabel } from '../shared/calendar-event'
import { renderedHours } from '../shared/ojt-weekly'
import { attendanceRemark, compareAttendanceIds, filterAttendance, liveAttendanceSortKeys } from '../shared/attendance-table'
import { ScrollControls } from '@/components/scroll-controls'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useSortedTablePage } from '@/lib/use-table-pagination'
import { TableSortHeader } from '@/components/table-sort-header'
import { TablePageSizeSelect } from '@/components/table-page-size-select'
import { TablePagination } from '@/components/table-pagination'
import { Input } from '@/components/ui/input'
import { DeveloperClock, useApplicationTime } from '@/components/developer-clock'

const stationDate = new Intl.DateTimeFormat('en-PH', {
  timeZone: attendanceTimeZone, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
})
function AttendanceClock({ offsetMs }: { offsetMs: number | null }) {
  const now = useApplicationTime(offsetMs)
  return <Card className="attendance-side-card attendance-clock">
    <h2>Date and Time</h2>
    <time dateTime={attendanceClock(now).date}>{stationDate.format(now)}</time>
    <time className="attendance-clock-time" dateTime={now.toISOString()}>{formatAttendanceTime(now, { seconds: true })}</time>
  </Card>
}

type ReaderControls = { retrying: boolean; retry: () => void }

const scannerPresentation = {
  checking: { status: 'Checking scanner…', tone: 'warning' },
  missing: { status: 'Scanner disconnected', tone: 'error' },
  unavailable: { status: 'Scanner unavailable', tone: 'error' },
  ready: { status: 'Ready to scan', tone: 'success' },
} satisfies Record<ReaderStatus['state'], { status: string; tone: string }>

function ScannerStatus({ reader, retrying, retry }: ReaderControls & { reader: ReaderStatus }) {
  const { status, tone } = scannerPresentation[retrying ? 'checking' : reader.state]
  const canRetry = retrying || reader.state === 'missing' || reader.state === 'unavailable'
  const readerNames = reader.names.join(', ')

  return <Card className="attendance-side-card attendance-status-card" data-tone={tone}>
    <h2>Card / Scanner Status</h2>
    <div className="attendance-status-copy" role="status">
      <strong>{status}</strong>
      {readerNames && <p>{readerNames}</p>}
      {!retrying && reader.error && <p>{reader.error}</p>}
    </div>
    {canRetry && <Button variant="outline" className="attendance-scanner-retry" disabled={retrying} onClick={retry}>
      Retry scanner connection
    </Button>}
  </Card>
}

function scanTone(scan: ScanResult) {
  if (scan.kind === 'recorded') return 'success'
  if (scan.kind === 'error' || scan.kind === 'unregistered' || scan.severity === 'error') return 'error'
  return 'warning'
}

const attendanceToastDurationMs = 5000

function AttendanceToast({ scan, holidayNames }: {
  scan: ScanResult | null; holidayNames: string[]
}) {
  const lastScanKey = useRef<string>(null)
  const [toast, setToast] = useState<{ scan: ScanResult; holidayNames: string[] } | null>(null)

  useEffect(() => {
    if (!scan) return
    // Snapshot refreshes can deliver the same scan again, including after dismissal.
    const key = JSON.stringify([scan.tappedAt, scan.uid, scan.kind, scan.message, scan.attendanceId])
    if (lastScanKey.current === key) return
    lastScanKey.current = key
    setToast({ scan, holidayNames })
  }, [scan, holidayNames])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), attendanceToastDurationMs)
    return () => window.clearTimeout(timer)
  }, [toast])

  return <div className="attendance-toast" data-tone={toast ? scanTone(toast.scan) : undefined}>
    <div className="attendance-toast-copy" role="status" aria-atomic="true">
      {toast && <>
        <strong>{toast.scan.message}</strong>
        {toast.scan.name && <p>{toast.scan.name}</p>}
        {toast.holidayNames.length > 0 && <p className="attendance-toast-detail">
          Holiday attendance is excused for the covered hours. {toast.holidayNames.join(', ')}
        </p>}
      </>}
    </div>
    {toast && <Button variant="ghost" className="attendance-toast-dismiss" aria-label="Dismiss attendance notification"
      onClick={() => setToast(null)}>×</Button>}
  </div>
}

export function Remarks({ row, unavailable = 'Unavailable' }: {
  row: Omit<AttendeeAttendanceRecord, 'id' | 'dateLogged'>
  unavailable?: string
}) {
  const remark = attendanceRemark(row, unavailable)
  return <><span title={row.timeOutRemark === 'Overtime' ? `${remark} (time-based overtime remark only)` : remark}>{remark}</span>
    {row.excuse && <small className="event-remark subtle">{excuseLabel(row.excuse)} · {renderedHours(row.excuse.requiredSeconds)} required</small>}</>
}

function latestRemarkTone(row: DailyAttendance | undefined) {
  if (!row) return undefined
  if (row.remark === 'Absent') return 'error'
  if (row.timeInRemark === 'Late' || row.timeOutRemark === 'Undertime') return 'warning'
  if (row.timeInRemark === 'On Time' || row.timeOutRemark === 'On Time' ||
    row.timeOutRemark === 'Overtime' || row.excuse?.requiredSeconds === 0) return 'success'
}

function LatestAttendee({ row }: { row: DailyAttendance | undefined }) {
  const details = useRef<HTMLDivElement>(null)
  const attendeeId = row?.id
  useLayoutEffect(() => {
    if (details.current) details.current.scrollTop = 0
  }, [attendeeId])

  return <Card className="attendance-side-card attendance-latest">
    <h2>Latest scanned attendee</h2>
    <div className="attendance-latest-body" ref={details}>
      <dl className="attendance-latest-identity">
        <div><dt>ID number</dt><dd>{row?.number ?? 'N/A'}</dd></div>
        <div><dt>Type</dt><dd>{row?.attendeeType ?? 'N/A'}</dd></div>
        <div><dt>Full name</dt><dd>{row?.name ?? 'N/A'}</dd></div>
        <div><dt>Assigned schedule</dt><dd>{row?.scheduleTitle ?? 'N/A'}</dd></div>
      </dl>
      <dl className="attendance-latest-times">
        <div><dt>Scheduled in</dt><dd>{formatAttendanceTime(row?.scheduledIn)}</dd></div>
        <div><dt>Scheduled out</dt><dd>{formatAttendanceTime(row?.scheduledOut)}</dd></div>
        <div><dt>Actual in</dt><dd>{formatAttendanceTime(row?.timeIn, { fallback: row ? 'Pending' : 'N/A' })}</dd></div>
        <div><dt>Actual out</dt><dd>{formatAttendanceTime(row?.timeOut, { fallback: row ? 'Pending' : 'N/A' })}</dd></div>
      </dl>
      <dl className="attendance-latest-remarks" data-tone={latestRemarkTone(row)}>
        <dt>Remarks</dt><dd>{row ? <Remarks row={row} unavailable="N/A" /> : 'N/A'}</dd>
      </dl>
    </div>
  </Card>
}

function TodayAttendance({ rows, children }: { rows: DailyAttendance[]; children: ReactNode }) {
  const [query, setQuery] = useState('')
  const viewport = useRef<HTMLDivElement>(null)
  const filtered = useMemo(() => filterAttendance(rows, query), [rows, query])
  const { rows: pageRows, sizeSelect, resetPage, pagination, sortField, sortDirection, sortHeader } =
    useSortedTablePage(filtered, liveAttendanceSortKeys, { field: 'timeIn', direction: 'descending' },
      { sortInitial: true, tieBreak: compareAttendanceIds })

  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0
  }, [pagination.page, sizeSelect.value, query, sortField, sortDirection])

  return <Card className="attendance-feed" aria-labelledby="today-attendance">
    <div className="table-toolbar attendance-toolbar paged-table-toolbar">
      <h2 id="today-attendance">Today’s attendance</h2>
      <div className="directory-filters">
        <TablePageSizeSelect {...sizeSelect} />
        <label className="search-box">
          <Search size={16} aria-hidden />
          <Input type="search" aria-label="Search by name or ID number" placeholder="Search name or ID" value={query}
            onChange={event => { setQuery(event.target.value); resetPage() }} />
        </label>
      </div>
    </div>
    <div className="attendance-table-viewport" ref={viewport} tabIndex={0} role="region" aria-label="Today’s attendance table">
      <table className="attendance-table attendance-live-table attendance-striped">
        <thead><tr>
          <TableSortHeader {...sortHeader('number', 'ID number')} />
          <TableSortHeader {...sortHeader('name', 'Name')} />
          <TableSortHeader {...sortHeader('type', 'Type')} />
          <TableSortHeader {...sortHeader('timeIn', 'Time in')} />
          <TableSortHeader {...sortHeader('timeOut', 'Time out')} />
          <TableSortHeader {...sortHeader('remarks', 'Remarks')} />
        </tr></thead>
        <tbody>
          {pageRows.map(row => <tr key={row.id}>
            <td title={row.number}>{row.number}</td>
            <td title={row.name}>{row.name}</td>
            <td>{row.attendeeType ?? '—'}</td>
            <td>{formatAttendanceTime(row.timeIn, { fallback: row.remark && row.remark !== 'Awaiting attendance' ? '—' : 'Pending' })}</td>
            <td>{formatAttendanceTime(row.timeOut, { fallback: row.remark && row.remark !== 'Awaiting attendance' ? '—' : 'Pending' })}</td>
            <td><Remarks row={row} /></td>
          </tr>)}
          {!pageRows.length && <tr><td colSpan={6}>
            <div className="empty-state">
              <strong>{query.trim() ? 'No matching attendance' : 'No attendance recorded today'}</strong>
              <p>{query.trim() ? 'Try a different name or ID number.' : 'Successful scans will appear here.'}</p>
            </div>
          </td></tr>}
        </tbody>
      </table>
    </div>
    <TablePagination {...pagination} label="entries" singular="entry" />
    {children}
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
        <Button variant="secondary" onClick={goToDashboard}>Go to Dashboard</Button>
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
      <ScannerStatus reader={state.reader} retrying={retrying} retry={retry} />
      <LatestAttendee row={latest} />
    </div>
    <TodayAttendance key={`${state.attendanceDate}/${state.clock.offsetMs !== null}`} rows={state.dailyAttendance}>
      <AttendanceToast scan={scan} holidayNames={holidays} />
    </TodayAttendance>
  </div>
}
