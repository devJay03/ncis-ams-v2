import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, CalendarDays, Download, Eye, Search, ShieldCheck } from 'lucide-react'
import { attendanceClock, formatAttendanceTime } from '../shared/attendance-time'
import { excuseLabel } from '../shared/calendar-event'
import { cutoffDates, cutoffFilters, sortCutoffs, type CutoffAttendeeType, type CutoffFilter } from '../shared/cutoff-report'
import { renderedHours, reportDateLabel, reportDayLabel, reportTimes, weekDates, weekLabel, weeklyTotals, type OjtWeek, type OjtWeeklyReport } from '../shared/ojt-weekly'
import { PageBanner, type Page } from '@/components/desktop-layout'
import { useApplicationTime } from '@/components/developer-clock'
import { EmptyState } from '@/components/empty-state'
import { TablePagination } from '@/components/table-pagination'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errorText } from '@/lib/utils'
import type { PageProps } from './app'
import { AttendanceSortHeader } from './attendance'
import { OjtVerificationDialog } from './ojt-verification'

type ReportProps = Pick<PageProps, 'api' | 'run' | 'busy'> & {
  navigate: (page: Page) => Promise<boolean>
}
const pageSize = 15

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

function ReportPagination({ page, pages, count, label, setPage }: {
  page: number; pages: number; count: number; label: string; setPage: (page: number) => void
}) {
  if (pages <= 1) return null
  return <nav className="table-toolbar attendee-pagination" aria-label={`${label} pages`}>
    <p role="status">Page {page} of {pages} · {count} {label}</p>
    <div className="row-actions">
      <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
      <Button variant="outline" disabled={page === pages} onClick={() => setPage(page + 1)}>Next</Button>
    </div>
  </nav>
}

function downloadReport({ api, run }: ReportProps, from: string, setReference: (reference: string | null) => void, filter?: CutoffFilter) {
  setReference(null)
  void run(async () => {
    if (filter) {
      const saved = await api.downloadCutoffAttendanceReport({ from, filter })
      if (saved) setReference('')
      return
    }
    const issue = await api.downloadOjtWeeklyReport(from)
    if (issue) setReference(issue.referenceCode)
  }, undefined, { refresh: false })
}

function IssuedNotice({ reference }: { reference: string | null }) {
  return reference !== null && <div className="notice" role="status">
    {reference ? <span>PDF issued and saved. Reference code <strong>{reference}</strong></span> : 'PDF saved.'}
  </div>
}

export function WeeklyReports(props: ReportProps) {
  const { api, busy, navigate } = props
  const [year, setYear] = useState('all')
  const [page, setPage] = useState(1)
  const [issuedReference, setIssuedReference] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)
  const clock = attendanceClock(useApplicationTime(null, 15_000))
  const { data, error, retry } = useReportData(api, api.ojtReportWeeks, clock.date)
  const years = [...new Set(data?.flatMap(week => [week.from.slice(0, 4), week.to.slice(0, 4)]))].sort().reverse()
  const selectedYear = years.includes(year) ? year : 'all'
  const matches = data?.filter(week => selectedYear === 'all' ||
    (week.from.slice(0, 4) <= selectedYear && selectedYear <= week.to.slice(0, 4))) ?? []
  const pages = Math.max(1, Math.ceil(matches.length / pageSize))
  const current = Math.min(page, pages)
  const weeks = matches.slice((current - 1) * pageSize, current * pageSize)

  return <>
    <PageBanner title="OJT Weekly Reports" subtitle="Monday–Friday attendance periods in Manila time."
      action={<Button variant="outline" disabled={busy} onClick={() => setVerifying(true)}><ShieldCheck aria-hidden />Verify Report</Button>} />
    {verifying && <OjtVerificationDialog api={api} onClose={() => setVerifying(false)} />}
    <IssuedNotice reference={issuedReference} />
    <Card>
      <div className="table-toolbar">
        <div><h2>Reporting weeks</h2><p role="status">{error ? 'Reports unavailable' : data ? `${matches.length} ${matches.length === 1 ? 'week' : 'weeks'}` : 'Loading reporting weeks…'}</p></div>
        <label className="form-label">Year
          <Select value={selectedYear} onValueChange={value => { setYear(value); setPage(1) }}>
            <SelectTrigger aria-label="Reporting year" disabled={!years.length}><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All years</SelectItem>
              {years.map(value => <SelectItem key={value} value={value}>{value}</SelectItem>)}
            </SelectContent>
          </Select>
        </label>
      </div>
      {error ? <ReportError message={error} retry={retry} /> : data && <>
        <div className="table-scroll weekly-table-region" role="region" aria-label="Reporting weeks table" tabIndex={0}>
          <table className="weekly-period-table">
            <thead><tr><th scope="col">Week Period</th><th scope="col">Status</th><th scope="col" className="right">Actions</th></tr></thead>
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
        </div>
        <ReportPagination page={current} pages={pages} count={matches.length} label="weeks" setPage={setPage} />
      </>}
    </Card>
  </>
}

export function CutoffReports(props: ReportProps) {
  const { api, busy, navigate } = props
  const [year, setYear] = useState('all')
  const [page, setPage] = useState(1)
  const [issuedReference, setIssuedReference] = useState<string | null>(null)
  const [sort, setSort] = useState<{ field: 'from' | 'to'; direction: 'ascending' | 'descending' }>({
    field: 'from', direction: 'descending',
  })
  const clock = attendanceClock(useApplicationTime(null, 15_000))
  const { data, error, retry } = useReportData(api, api.cutoffReportPeriods, clock.date)
  const years = [...new Set(data?.map(period => period.from.slice(0, 4)))].sort().reverse()
  const selectedYear = years.includes(year) ? year : 'all'
  const matches = sortCutoffs(data?.filter(period => selectedYear === 'all' || period.from.slice(0, 4) === selectedYear) ?? [],
    sort.field, sort.direction)
  const pages = Math.max(1, Math.ceil(matches.length / pageSize))
  const current = Math.min(page, pages)

  function sortHeader(field: 'from' | 'to', label: string) {
    const direction = sort.field === field ? sort.direction : undefined
    return <AttendanceSortHeader label={label} direction={direction} onSort={() => {
      setSort({ field, direction: direction === 'ascending' ? 'descending' : 'ascending' })
      setPage(1)
    }} />
  }

  return <>
    <PageBanner title="Faculty & Staff Report" subtitle="Cutoffs run from the 11th to the 25th and from the 26th to the 10th of the following month, in Manila time." />
    <IssuedNotice reference={issuedReference} />
    <Card>
      <div className="table-toolbar directory-toolbar">
        <div><h2>Cutoff periods</h2><p role="status">{error ? 'Reports unavailable' : data ?
          `${matches.length} ${matches.length === 1 ? 'cutoff' : 'cutoffs'}` : 'Loading cutoff periods…'}</p></div>
        <Select value={selectedYear} onValueChange={value => { setYear(value); setPage(1) }}>
          <SelectTrigger className="cutoff-year-filter" aria-label="Cutoff start year" disabled={!years.length}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Years</SelectItem>
            {years.map(value => <SelectItem key={value} value={value}>{value}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {error ? <ReportError message={error} retry={retry} /> : data && <>
        <div className="table-scroll weekly-table-region" role="region" aria-label="Attendance cutoffs" tabIndex={0}>
          <table className="weekly-period-table">
            <thead><tr>{sortHeader('from', 'Cutoff Start')}{sortHeader('to', 'Cutoff End')}
              <th scope="col">Status</th><th scope="col" className="right">Actions</th></tr></thead>
            <tbody>{matches.slice((current - 1) * pageSize, current * pageSize).map(period => <tr key={period.from}>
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
        </div>
        <TablePagination page={current} pageCount={pages} total={matches.length} label="cutoffs" onPage={setPage} />
      </>}
    </Card>
  </>
}

type DetailRow = OjtWeeklyReport['rows'][number] & { attendeeType?: CutoffAttendeeType }

export function WeeklyDetails({ from, cutoff, ...props }: ReportProps & { from: string; cutoff: boolean }) {
  const { api, busy, navigate } = props
  const [query, setQuery] = useState('')
  const [date, setDate] = useState('all')
  const [day, setDay] = useState('all')
  const [filter, setFilter] = useState<CutoffFilter>('All')
  const [page, setPage] = useState(1)
  const [issuedReference, setIssuedReference] = useState<string | null>(null)
  const clock = attendanceClock(useApplicationTime(null, 15_000))
  const request = useCallback(async (): Promise<{ period: OjtWeek; rows: DetailRow[] }> => {
    if (cutoff) return api.cutoffAttendanceReport({ from, filter: 'All' })
    const report = await api.ojtWeeklyReport(from)
    return { period: report.week, rows: report.rows }
  }, [api, cutoff, from])
  const { data, error, retry } = useReportData(api, request, `${clock.date}T${clock.time.slice(0, 5)}`)
  const search = query.trim().toLocaleLowerCase()
  const dates = data ? cutoff ? cutoffDates(data.period) : weekDates(data.period.from) : []
  const matches = data?.rows.filter(row => (filter === 'All' || row.attendeeType === filter) &&
    (date === 'all' || row.date === date) &&
    (day === 'all' || reportDayLabel(row.date) === day) &&
    (row.name.toLocaleLowerCase().includes(search) || row.number.toLocaleLowerCase().includes(search))) ?? []
  const pages = Math.max(1, Math.ceil(matches.length / pageSize))
  const current = Math.min(page, pages)
  const rows = matches.slice((current - 1) * pageSize, current * pageSize)
  const period = data ? weekLabel(data.period) : undefined
  const totals = weeklyTotals(matches)
  const summary = error ? 'Report unavailable' : data
    ? `${totals.requiredDays} required days · ${totals.absences} absences · ${renderedHours(totals.requiredSeconds)} required · ${renderedHours(totals.excusedSeconds)} excused · ${renderedHours(totals.workedSeconds)} worked`
    : cutoff ? 'Loading cutoff attendance…' : 'Loading weekly attendance…'
  const columns = ['Date', 'Day', cutoff ? 'Attendee Type' : 'ID Number', 'Name', 'Time In', 'Time Out', 'Remarks']
  const dateFilter = <Select value={date} onValueChange={value => { setDate(value); setPage(1) }}>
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
    <Card className="compact-weekly-report">
      <div className="table-toolbar directory-toolbar">
        <div className="directory-filters compact-weekly-filters">
          <label className="search-box"><Search size={17} aria-hidden />
            <Input type="search" aria-label={cutoff ? 'Search faculty and staff attendance' : 'Search OJT attendance'}
              placeholder="Search name or ID" value={query}
              onChange={event => { setQuery(event.target.value); setPage(1) }} />
          </label>
          {dateFilter}
          {cutoff && <>
            <Select value={day} onValueChange={value => { setDay(value); setPage(1) }}>
              <SelectTrigger aria-label="Filter by day" disabled={!data}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Days</SelectItem>
                {[...new Set(dates.map(reportDayLabel))].map(label => <SelectItem key={label} value={label}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={filter} onValueChange={(value: CutoffFilter) => { setFilter(value); setPage(1) }}>
              <SelectTrigger aria-label="Filter by attendee type" disabled={!data}><SelectValue /></SelectTrigger>
              <SelectContent>{cutoffFilters.map(value => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent>
            </Select>
          </>}
        </div>
      </div>
      <p className="compact-weekly-summary subtle" role="status">{summary}</p>
      {error ? <ReportError message={error} retry={retry} /> : data && (rows.length ? <>
        <div className="table-scroll weekly-table-region" role="region" aria-label={cutoff ? 'Cutoff attendance table' : 'Weekly attendance table'} tabIndex={0}>
          <table className={cutoff ? 'compact-weekly-table cutoff-detail-table' : 'compact-weekly-table ojt-detail-table'}>
            <thead><tr>{columns.map(label =>
              <th scope="col" key={label}>{label}</th>)}</tr></thead>
            <tbody>{rows.map(row => {
              const [timeIn, timeOut] = cutoff
                ? [formatAttendanceTime(row.timeIn), formatAttendanceTime(row.timeOut)] : reportTimes(row)
              return <tr key={`${row.date}/${row.attendeeId}`}>
                <td className="weekly-number"><time dateTime={row.date}>{row.date}</time></td><td>{reportDayLabel(row.date)}</td>
                <td>{cutoff ? row.attendeeType : row.number}</td><td><strong>{row.name}</strong></td>
                <td className="weekly-number">{timeIn}</td><td className="weekly-number">{timeOut}</td>
                <td>{row.remarks}{row.excuse && <small className="event-remark subtle">{excuseLabel(row.excuse)}</small>}</td>
              </tr>
            })}</tbody>
          </table>
        </div>
        <TablePagination page={current} pageCount={pages} total={matches.length} label="entries" onPage={setPage} />
      </> : <EmptyState icon={<CalendarDays size={22} aria-hidden />}
        title={data.rows.length ? 'No matching attendance' : cutoff ? 'No faculty or staff attendance for this cutoff' : 'No OJT attendees for this week'}
        description={data.rows.length ? cutoff ? 'Try a different name, ID number, date, day, or attendee type.' : 'Try a different name, ID number, or date.'
          : 'There are no attendance entries for this reporting period.'} />)}
    </Card>
  </>
}
