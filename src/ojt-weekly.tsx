import { useCallback, useEffect, useState, type ComponentProps } from 'react'
import { ArrowLeft, CalendarDays, Download, Eye, Info, Search, ShieldCheck } from 'lucide-react'
import { attendanceClock, formatAttendanceTime } from '../shared/attendance-time'
import { eventTimeLabel } from '../shared/calendar-event'
import { cutoffFilters, type CutoffAttendeeType, type CutoffFilter } from '../shared/cutoff-report'
import { reportDateLabel, reportDates, reportDayLabel, reportTimes, weekLabel, type OjtWeek, type OjtWeeklyReport } from '../shared/ojt-weekly'
import { timeSortKey, weekdaySortKey } from '../shared/table-sort'
import { PageBanner, type Page } from '@/components/desktop-layout'
import { useApplicationTime } from '@/components/developer-clock'
import { EmptyState } from '@/components/empty-state'
import { TablePagination } from '@/components/table-pagination'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { TablePageSizeSelect } from '@/components/table-page-size-select'
import { useSortedTablePage } from '@/lib/use-table-pagination'
import { TableSortHeader } from '@/components/table-sort-header'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errorText } from '@/lib/utils'
import type { PageProps } from './app'
import { OjtVerificationDialog } from './ojt-verification'

type ReportProps = Pick<PageProps, 'api' | 'run' | 'busy'> & {
  navigate: (page: Page) => Promise<boolean>
}

function useReportData<T>(api: ReportProps['api'], request: () => Promise<T>, refreshKey: string) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retryCount, setRetryCount] = useState(0)
  useEffect(() => {
    let version = 0
    const load = () => {
      const current = ++version
      void request().then(result => {
        if (current !== version) return
        setData(result)
        setError(null)
      }).catch(cause => {
        if (current === version) setError(errorText(cause))
      })
    }
    const unsubscribe = api.onChange(load)
    load()
    return () => { version++; unsubscribe() }
  }, [api, request, refreshKey, retryCount])
  return { data, error, retry: () => { setError(null); setRetryCount(count => count + 1) } }
}

function ReportError({ message, retry }: { message: string; retry: () => void }) {
  return <div className="table-toolbar"><span className="inline-error" role="alert">{message}</span>
    <Button variant="outline" onClick={retry}>Retry</Button></div>
}

function downloadReport({ api, run }: ReportProps, from: string, setReference: (reference: string | null) => void, filter?: CutoffFilter) {
  setReference(null)
  void run(async () => {
    const issue = filter ? await api.downloadCutoffAttendanceReport({ from, filter }) : await api.downloadOjtWeeklyReport(from)
    if (issue) setReference(issue.referenceCode)
  }, undefined, { refresh: false })
}

function IssuedNotice({ reference }: { reference: string | null }) {
  return reference !== null && <div className="notice" role="status">
    <span>PDF issued and saved. Reference code <strong>{reference}</strong></span>
  </div>
}

function ReportListingHeader({ title, yearLabel, years, year, onYearChange, sizeSelect }: {
  title: string; yearLabel: string; years: string[]; year: string; onYearChange: (year: string) => void
  sizeSelect: ComponentProps<typeof TablePageSizeSelect>
}) {
  return <div className="table-toolbar directory-toolbar paged-table-toolbar">
    <TablePageSizeSelect {...sizeSelect} />
    <h2 className="mr-auto">{title}</h2>
    <Select value={year} onValueChange={onYearChange}>
      <SelectTrigger className="report-year-filter" aria-label={yearLabel} disabled={!years.length}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">All Years</SelectItem>
        {years.map(value => <SelectItem key={value} value={value}>{value}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>
}

export function WeeklyReports(props: ReportProps) {
  const { api, busy, navigate } = props
  const [year, setYear] = useState('all')
  const [issuedReference, setIssuedReference] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)
  const clock = attendanceClock(useApplicationTime(null, 15_000))
  const { data, error, retry } = useReportData(api, api.ojtReportWeeks, clock.date)
  const years = [...new Set(data?.flatMap(week => [week.from.slice(0, 4), week.to.slice(0, 4)]))].sort().reverse()
  const selectedYear = years.includes(year) ? year : 'all'
  const matches = data?.filter(week => selectedYear === 'all' ||
    (week.from.slice(0, 4) <= selectedYear && selectedYear <= week.to.slice(0, 4))) ?? []
  const { rows: weeks, sizeSelect, resetPage, pagination, sortHeader } = useSortedTablePage(matches, {
    period: week => [week.from, week.to],
    status: week => week.status,
  }, { field: 'period', direction: 'descending' })

  return <>
    <PageBanner title="OJT Weekly Reports" subtitle="Monday–Friday attendance periods in Manila time."
      action={<Button variant="outline" disabled={busy} onClick={() => setVerifying(true)}><ShieldCheck aria-hidden />Verify Report</Button>} />
    {verifying && <OjtVerificationDialog api={api} onClose={() => setVerifying(false)} />}
    <IssuedNotice reference={issuedReference} />
    <Card aria-busy={!data && !error}>
      <ReportListingHeader title="Reporting weeks" yearLabel="Reporting year" years={years} year={selectedYear} sizeSelect={sizeSelect}
        onYearChange={value => { setYear(value); resetPage() }} />
      {error ? <ReportError message={error} retry={retry} /> : data && <>
        {weeks.length ? <div className="table-scroll weekly-table-region" role="region" aria-label="Reporting weeks table" tabIndex={0}>
          <table className="weekly-period-table">
            <thead><tr>
              <TableSortHeader {...sortHeader('period', 'Week Period')} />
              <TableSortHeader {...sortHeader('status', 'Status')} />
              <th scope="col" className="right">Actions</th>
            </tr></thead>
            <tbody>{weeks.map(week => <tr key={week.from}>
              <td><strong>{weekLabel(week)}</strong></td>
              <td><span className={week.status === 'Completed' ? 'pill pill-green' : 'pill weekly-ongoing'}>{week.status}</span></td>
              <td><div className="row-actions weekly-actions">
                <Button disabled={busy} aria-label={`View ${weekLabel(week)}`}
                  onClick={() => void navigate(`reports/ojt-weekly/${week.from}`)}><Eye aria-hidden />View</Button>
                <Button variant="secondary" disabled={busy} aria-label={`Download PDF for ${weekLabel(week)}`}
                  onClick={() => downloadReport(props, week.from, setIssuedReference)}><Download aria-hidden />Download PDF</Button>
              </div></td>
            </tr>)}</tbody>
          </table>
        </div> : <EmptyState icon={<CalendarDays size={22} aria-hidden />} title="No reporting weeks"
          description="There are no OJT reporting periods for the selected year." />}
        <TablePagination {...pagination} label="weeks" singular="week" />
      </>}
    </Card>
  </>
}

export function CutoffReports(props: ReportProps) {
  const { api, busy, navigate } = props
  const [year, setYear] = useState('all')
  const [issuedReference, setIssuedReference] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)
  const clock = attendanceClock(useApplicationTime(null, 15_000))
  const { data, error, retry } = useReportData(api, api.cutoffReportPeriods, clock.date)
  const years = [...new Set(data?.map(period => period.from.slice(0, 4)))].sort().reverse()
  const selectedYear = years.includes(year) ? year : 'all'
  const matches = data?.filter(period => selectedYear === 'all' || period.from.slice(0, 4) === selectedYear) ?? []
  const { rows: periods, sizeSelect, resetPage, pagination, sortHeader } = useSortedTablePage(matches, {
    from: period => period.from,
    to: period => period.to,
    status: period => period.status,
  }, { field: 'from', direction: 'descending' })

  return <>
    <PageBanner title="Faculty & Staff Report" subtitle="Cutoffs run from the 11th to the 25th and from the 26th to the 10th of the following month, in Manila time."
      action={<Button variant="outline" disabled={busy} onClick={() => setVerifying(true)}><ShieldCheck aria-hidden />Verify Report</Button>} />
    {verifying && <OjtVerificationDialog api={api} onClose={() => setVerifying(false)} />}
    <IssuedNotice reference={issuedReference} />
    <Card aria-busy={!data && !error}>
      <ReportListingHeader title="Cutoff periods" yearLabel="Cutoff start year" years={years} year={selectedYear} sizeSelect={sizeSelect}
        onYearChange={value => { setYear(value); resetPage() }} />
      {error ? <ReportError message={error} retry={retry} /> : data && <>
        {periods.length ? <div className="table-scroll weekly-table-region" role="region" aria-label="Attendance cutoffs" tabIndex={0}>
          <table className="weekly-period-table">
            <thead><tr>
              <TableSortHeader {...sortHeader('from', 'Cutoff Start')} />
              <TableSortHeader {...sortHeader('to', 'Cutoff End')} />
              <TableSortHeader {...sortHeader('status', 'Status')} />
              <th scope="col" className="right">Actions</th>
            </tr></thead>
            <tbody>{periods.map(period => <tr key={period.from}>
              <td><time dateTime={period.from}>{reportDateLabel(period.from)}</time></td>
              <td><time dateTime={period.to}>{reportDateLabel(period.to)}</time></td>
              <td><span className={period.status === 'Completed' ? 'pill pill-green' : 'pill weekly-ongoing'}>{period.status}</span></td>
              <td><div className="row-actions weekly-actions">
                <Button disabled={busy} aria-label={`View ${weekLabel(period)}`}
                  onClick={() => void navigate(`reports/faculty-staff/${period.from}`)}><Eye aria-hidden />View</Button>
                <Button variant="secondary" disabled={busy} aria-label={`Download PDF for ${weekLabel(period)}`}
                  onClick={() => downloadReport(props, period.from, setIssuedReference, 'All')}><Download aria-hidden />Download PDF</Button>
              </div></td>
            </tr>)}</tbody>
          </table>
        </div> : <EmptyState icon={<CalendarDays size={22} aria-hidden />} title="No attendance cutoffs"
          description="There are no Faculty & Staff reporting periods for the selected year." />}
        <TablePagination {...pagination} label="cutoffs" singular="cutoff" />
      </>}
    </Card>
  </>
}

type DetailRow = OjtWeeklyReport['rows'][number] & { attendeeType?: CutoffAttendeeType }

function ReportRemark({ row }: { row: DetailRow }) {
  const events = row.excuse?.events
  return <>{row.remarks}{events?.length ? <Popover>
    <PopoverTrigger asChild>
      <Button variant="ghost" className="ml-1 size-6 min-h-6 rounded-md p-0 align-middle"
        aria-label={`View events for ${row.name} on ${reportDateLabel(row.date)}`} title="View applicable events">
        <Info aria-hidden />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" collisionPadding={12} aria-label="Applicable events">
      <ul className="report-event-list">
        {events.map(event => <li key={event.id}>
          <strong>{event.name}</strong>
          <div>{event.type}</div>
          <div><time dateTime={event.startDate}>{reportDateLabel(event.startDate)}</time>
            {event.startDate !== event.endDate && <> – <time dateTime={event.endDate}>{reportDateLabel(event.endDate)}</time></>}
          </div>
          <div>{event.startTime === null ? 'Full Day' : eventTimeLabel(event)}</div>
        </li>)}
      </ul>
    </PopoverContent>
  </Popover> : null}</>
}

export function WeeklyDetails({ from, cutoff, ...props }: ReportProps & { from: string; cutoff: boolean }) {
  const { api, busy, navigate } = props
  const [query, setQuery] = useState('')
  const [date, setDate] = useState('all')
  const [filter, setFilter] = useState<CutoffFilter>('All')
  const [issuedReference, setIssuedReference] = useState<string | null>(null)
  const clock = attendanceClock(useApplicationTime(null, 15_000))
  const request = useCallback(async (): Promise<{ period: OjtWeek; rows: DetailRow[] }> => {
    if (cutoff) return api.cutoffAttendanceReport({ from, filter: 'All' })
    const report = await api.ojtWeeklyReport(from)
    return { period: report.week, rows: report.rows }
  }, [api, cutoff, from])
  const { data, error, retry } = useReportData(api, request, `${clock.date}T${clock.time.slice(0, 5)}`)
  const search = query.trim().toLocaleLowerCase()
  const dates = data ? reportDates(data.period) : []
  const selectedDate = dates.includes(date) ? date : 'all'
  const matches = data?.rows.filter(row => (filter === 'All' || row.attendeeType === filter) &&
    (selectedDate === 'all' || row.date === selectedDate) &&
    (row.name.toLocaleLowerCase().includes(search) || row.number.toLocaleLowerCase().includes(search))) ?? []
  const { rows, sizeSelect, resetPage, pagination, sortHeader } = useSortedTablePage(matches, {
    date: row => row.date,
    day: row => weekdaySortKey(row.date),
    number: row => row.number,
    name: row => row.name,
    timeIn: row => timeSortKey(row.timeIn),
    timeOut: row => timeSortKey(row.timeOut),
    remarks: row => row.remarks,
  }, { field: 'date', direction: 'ascending' })
  const period = data ? weekLabel(data.period) : undefined
  const dateFilter = <Select value={selectedDate} onValueChange={value => { setDate(value); resetPage() }}>
    <SelectTrigger className={cutoff ? 'report-date-filter' : 'report-date-filter ojt-date-filter'}
      aria-label="Filter by date" disabled={!data}><SelectValue /></SelectTrigger>
    <SelectContent>
      <SelectItem value="all">All Dates</SelectItem>
      {dates.map(value => <SelectItem key={value} value={value}>
        {`${reportDayLabel(value)}, ${reportDateLabel(value)}`}
      </SelectItem>)}
    </SelectContent>
  </Select>

  return <>
    <PageBanner title={cutoff ? 'Faculty & Staff Cutoff Attendance Report' : 'OJT Weekly Attendance Report'}
      subtitle={data?.period.status === 'Ongoing' ? `${period} · Provisional` : period}
      action={<div className="weekly-banner-actions compact-weekly-banner-actions">
        <Button variant="secondary" disabled={busy}
          onClick={() => void navigate(cutoff ? 'reports/faculty-staff' : 'reports/ojt-weekly')}><ArrowLeft aria-hidden />Back</Button>
        <Button disabled={busy || !data || Boolean(error)}
          onClick={() => { if (data) downloadReport(props, data.period.from, setIssuedReference, cutoff ? filter : undefined) }}>
          <Download aria-hidden />Download PDF
        </Button>
      </div>} />
    <IssuedNotice reference={issuedReference} />
    <Card className="compact-weekly-report" aria-busy={!data && !error}>
      <div className="table-toolbar directory-toolbar paged-table-toolbar">
        <div className="directory-filters compact-weekly-filters">
          <TablePageSizeSelect {...sizeSelect} />
          <label className="search-box"><Search size={17} aria-hidden />
            <Input type="search" aria-label={cutoff ? 'Search faculty and staff attendance' : 'Search OJT attendance'}
              placeholder="Search name or ID" value={query}
              onChange={event => { setQuery(event.target.value); resetPage() }} />
          </label>
          {dateFilter}
          {cutoff &&
            <Select value={filter} onValueChange={(value: CutoffFilter) => { setFilter(value); resetPage() }}>
              <SelectTrigger aria-label="Filter by attendee type" disabled={!data}><SelectValue /></SelectTrigger>
              <SelectContent>{cutoffFilters.map(value => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent>
            </Select>
          }
        </div>
      </div>
      {error ? <ReportError message={error} retry={retry} /> : data && (rows.length ? <>
        <div className="table-scroll weekly-table-region" role="region" aria-label={cutoff ? 'Cutoff attendance table' : 'Weekly attendance table'} tabIndex={0}>
          <table className={cutoff ? 'compact-weekly-table cutoff-detail-table' : 'compact-weekly-table ojt-detail-table'}>
            <thead><tr>
              <TableSortHeader {...sortHeader('date', 'Date')} />
              <TableSortHeader {...sortHeader('day', 'Day')} />
              <TableSortHeader {...sortHeader('number', 'ID Number')} />
              <TableSortHeader {...sortHeader('name', 'Name')} />
              <TableSortHeader {...sortHeader('timeIn', 'Time In')} />
              <TableSortHeader {...sortHeader('timeOut', 'Time Out')} />
              <TableSortHeader {...sortHeader('remarks', 'Remarks')} />
            </tr></thead>
            <tbody>{rows.map(row => {
              const [timeIn, timeOut] = cutoff
                ? [formatAttendanceTime(row.timeIn), formatAttendanceTime(row.timeOut)] : reportTimes(row)
              return <tr key={`${row.date}/${row.attendeeId}`}>
                <td className="weekly-number"><time dateTime={row.date}>{row.date}</time></td><td>{reportDayLabel(row.date)}</td>
                <td>{row.number}</td><td><strong>{row.name}</strong></td>
                <td className="weekly-number">{timeIn}</td><td className="weekly-number">{timeOut}</td>
                <td><ReportRemark row={row} /></td>
              </tr>
            })}</tbody>
          </table>
        </div>
              </> : <EmptyState icon={<CalendarDays size={22} aria-hidden />}
        title={data.rows.length ? 'No matching attendance' : cutoff ? 'No faculty or staff attendance for this cutoff' : 'No OJT attendees for this week'}
        description={data.rows.length ? cutoff ? 'Try a different name, ID number, date, or attendee type.' : 'Try a different name, ID number, or date.'
          : 'There are no attendance entries for this reporting period.'} />)}
      {data && !error && <TablePagination {...pagination} label="entries" singular="entry" />}
    </Card>
  </>
}
