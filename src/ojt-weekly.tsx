import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, CalendarDays, Download, Eye, ShieldCheck } from 'lucide-react'
import { attendanceClock } from '../shared/attendance-time'
import { renderedHours, reportDayLabel, weekDates, weekLabel, type OjtWeek } from '../shared/ojt-weekly'
import { PageBanner, type Page } from '@/components/desktop-layout'
import { useApplicationTime } from '@/components/developer-clock'
import { EmptyState } from '@/components/empty-state'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errorText } from '@/lib/utils'
import type { PageProps } from './app'
import { OjtVerificationDialog } from './ojt-verification'

type WeeklyProps = Pick<PageProps, 'api' | 'run' | 'busy'> & { navigate: (page: Page) => Promise<boolean> }
const pageSize = 15

function useWeeklyData<T>(api: WeeklyProps['api'], request: () => Promise<T>, refreshKey: string) {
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

function downloadWeek({ api, run }: WeeklyProps, week: OjtWeek, setReference: (reference: string | null) => void) {
  setReference(null)
  void run(async () => {
    const issue = await api.downloadOjtWeeklyReport(week.from)
    if (issue) setReference(issue.referenceCode)
  }, undefined, { refresh: false })
}

function IssuedNotice({ reference }: { reference: string | null }) {
  return reference && <div className="notice" role="status"><span>PDF issued and saved. Reference code <strong>{reference}</strong></span></div>
}

export function OjtWeeklyReports(props: WeeklyProps) {
  const { api, busy, navigate } = props
  const [year, setYear] = useState('all')
  const [page, setPage] = useState(1)
  const [issuedReference, setIssuedReference] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)
  const clock = attendanceClock(useApplicationTime(null, 15_000))
  const request = useCallback(() => api.ojtReportWeeks(), [api])
  const { data, error, retry } = useWeeklyData(api, request, clock.date)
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
                <Button variant="outline" disabled={busy} aria-label={`View ${weekLabel(week)}`}
                  onClick={() => void navigate(`reports/ojt-weekly/${week.from}`)}><Eye aria-hidden />View</Button>
                <Button variant="outline" disabled={busy} aria-label={`Download PDF for ${weekLabel(week)}`}
                  onClick={() => downloadWeek(props, week, setIssuedReference)}><Download aria-hidden />Download PDF</Button>
              </div></td>
            </tr>)}</tbody>
          </table>
        </div>
        <ReportPagination page={current} pages={pages} count={matches.length} label="weeks" setPage={setPage} />
      </>}
    </Card>
  </>
}

export function OjtWeeklyDetails({ from, ...props }: WeeklyProps & { from: string }) {
  const { api, busy, navigate } = props
  const [query, setQuery] = useState('')
  const [date, setDate] = useState('all')
  const [page, setPage] = useState(1)
  const [issuedReference, setIssuedReference] = useState<string | null>(null)
  const clock = attendanceClock(useApplicationTime(null, 15_000))
  const request = useCallback(() => api.ojtWeeklyReport(from), [api, from])
  const { data, error, retry } = useWeeklyData(api, request, `${clock.date}T${clock.time.slice(0, 5)}`)
  const search = query.trim().toLocaleLowerCase()
  const matches = data?.rows.filter(row => (date === 'all' || row.date === date) &&
    (row.name.toLocaleLowerCase().includes(search) || row.number.toLocaleLowerCase().includes(search))) ?? []
  const pages = Math.max(1, Math.ceil(matches.length / pageSize))
  const current = Math.min(page, pages)
  const rows = matches.slice((current - 1) * pageSize, current * pageSize)
  const period = data ? weekLabel(data.week) : undefined

  return <>
    <PageBanner title="OJT Weekly Attendance Report"
      subtitle={data?.week.status === 'Ongoing' ? `${period} · Provisional` : period}
      action={<div className="weekly-banner-actions">
        <Button variant="outline" disabled={busy} onClick={() => void navigate('reports/ojt-weekly')}><ArrowLeft aria-hidden />Back</Button>
        <Button disabled={busy || !data || Boolean(error)} onClick={() => { if (data) downloadWeek(props, data.week, setIssuedReference) }}>
          <Download aria-hidden />Download PDF
        </Button>
      </div>} />
    <IssuedNotice reference={issuedReference} />
    <Card>
      <div className="table-toolbar">
        <div><h2>Daily attendance</h2><p role="status">{error ? 'Report unavailable' : data ?
          `${matches.length} ${matches.length === 1 ? 'entry' : 'entries'} · Rendered hours in HH:MM:SS` : 'Loading weekly attendance…'}</p></div>
        <div className="weekly-filters">
          <label className="form-label">Search
            <Input type="search" placeholder="Name or ID number" value={query}
              onChange={event => { setQuery(event.target.value); setPage(1) }} />
          </label>
          <label className="form-label">Date
            <Select value={date} onValueChange={value => { setDate(value); setPage(1) }}>
              <SelectTrigger aria-label="Attendance date" disabled={!data}><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All dates</SelectItem>
                {data && weekDates(data.week.from).map(day =>
                  <SelectItem key={day} value={day}>{reportDayLabel(day)} · {day}</SelectItem>)}
              </SelectContent>
            </Select>
          </label>
        </div>
      </div>
      {error ? <ReportError message={error} retry={retry} /> : data && (rows.length ? <>
        <div className="table-scroll weekly-table-region" role="region" aria-label="Weekly attendance table" tabIndex={0}>
          <table className="weekly-detail-table">
            <thead><tr>{['Date', 'Day', 'ID Number', 'Name', 'Time In', 'Time Out', 'Rendered Hours', 'Remarks'].map(label =>
              <th scope="col" key={label}>{label}</th>)}</tr></thead>
            <tbody>{rows.map(row => <tr key={`${row.date}/${row.attendeeId}`}>
              <td className="weekly-number"><time dateTime={row.date}>{row.date}</time></td><td>{reportDayLabel(row.date)}</td>
              <td>{row.number}</td><td><strong>{row.name}</strong></td>
              <td className="weekly-number">{row.timeIn ?? '—'}</td><td className="weekly-number">{row.timeOut ?? '—'}</td>
              <td className="weekly-number">{renderedHours(row.renderedSeconds)}</td><td>{row.remarks}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <ReportPagination page={current} pages={pages} count={matches.length} label="entries" setPage={setPage} />
      </> : <EmptyState icon={<CalendarDays size={22} aria-hidden />}
        title={data.rows.length ? 'No matching attendance' : 'No OJT attendees for this week'}
        description={data.rows.length ? 'Try a different name, ID number, or date.' : 'There are no OJT attendance entries for this reporting period.'} />)}
    </Card>
  </>
}
