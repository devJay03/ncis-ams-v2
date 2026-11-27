import { useEffect, useState } from 'react'
import { ChartNoAxesColumn, Download, Nfc, RotateCw, Usb } from 'lucide-react'
import type { Report, ReportFilters } from '../shared/attendance'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { errorText, localTime, type PageProps } from './app'
import { EmptyState, PageHeading } from './session'

const emptyFilters: ReportFilters = { from: '', to: '', subject: '', section: '' }

export function ReportsPage({ state, run, busy }: PageProps) {
  const [filters, setFilters] = useState(emptyFilters)
  const [result, setResult] = useState<Report>({ rows: [], subjects: [], sections: [] })
  const [applied, setApplied] = useState<ReportFilters | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [exported, setExported] = useState(false)
  const sessionId = state.session?.id
  const present = state.session?.present

  useEffect(() => {
    let current = true
    setLoading(true)
    setError(null)
    void window.attendance.report(filters).then(report => {
      if (current) {
        setResult(report)
        setApplied(filters)
      }
    }).catch(cause => {
      if (current) setError(errorText(cause))
    }).finally(() => {
      if (current) setLoading(false)
    })
    return () => { current = false }
  }, [filters, sessionId, present])

  function change(key: keyof ReportFilters, value: string) {
    setExported(false)
    setFilters(previous => ({ ...previous, [key]: value }))
  }
  const exportable = applied === filters && !loading && !error && result.rows.length > 0

  return <>
    <PageHeading title="Attendance reports" subtitle="Review recorded check-ins and export the filtered results for Excel."
      action={<Button disabled={!exportable || busy} onClick={() => void run(async () => {
        setExported(await window.attendance.exportReport(filters))
      })}><Download aria-hidden /> Export CSV</Button>} />
    <Card className="editor">
      <div className="editor-heading"><h2>Filters</h2><Button variant="ghost" onClick={() => { setFilters(emptyFilters); setExported(false) }}>Clear filters</Button></div>
      <div className="filter-grid">
        <label className="form-label">From<Input type="date" value={filters.from} onChange={event => change('from', event.target.value)} /></label>
        <label className="form-label">To<Input type="date" value={filters.to} onChange={event => change('to', event.target.value)} /></label>
        <label className="form-label">Subject<select className="field" aria-label="Subject" value={filters.subject} onChange={event => change('subject', event.target.value)}>
          <option value="">All subjects</option>{result.subjects.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label className="form-label">Section<select className="field" aria-label="Section" value={filters.section} onChange={event => change('section', event.target.value)}>
          <option value="">All sections</option>{result.sections.map(value => <option key={value}>{value}</option>)}
        </select></label>
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
    </Card>
    <Card>
      <div className="table-toolbar">
        <div><h2>Attendance records</h2><p>{loading || (applied !== filters && !error) ? 'Loading…' : error ? 'Check the filters' : `${result.rows.length} ${result.rows.length === 1 ? 'record' : 'records'}`}</p></div>
        {exported && <span className="pill pill-green" role="status">CSV saved</span>}
      </div>
      {applied === filters && !error && (result.rows.length ? <div className="table-scroll"><table>
        <thead><tr><th>Student</th><th>Student number</th><th>Subject</th><th>Section</th><th>Session</th><th>Tap time</th></tr></thead>
        <tbody>{result.rows.map(row => <tr key={`${row.sessionId}/${row.number}`}>
          <td><strong>{row.name}</strong></td><td>{row.number}</td><td>{row.subject}</td><td>{row.section}</td><td>{row.sessionId}</td>
          <td className="tap-date"><time dateTime={row.tappedAt}>{new Date(row.tappedAt).toLocaleDateString('en-PH', { dateStyle: 'medium' })} · {localTime(row.tappedAt)}</time></td>
        </tr>)}</tbody>
      </table></div> : <EmptyState icon={<ChartNoAxesColumn size={22} aria-hidden />} title="No attendance records" description="Records appear here when a student checks in. Adjust the filters to see other dates or classes." />)}
    </Card>
  </>
}

export function ReaderPage({ state, run, busy }: PageProps) {
  const { reader, readerTaps, session } = state
  return <>
    <PageHeading title="Card reader" subtitle="Check the USB reader connection and test student ID cards."
      action={<Button variant="outline" disabled={busy} onClick={() => void run(() => window.attendance.reconnectReader())}><RotateCw aria-hidden /> Reconnect reader</Button>} />
    <Card className="editor">
      <div className="panel-heading">
        <span className="panel-icon"><Usb size={20} aria-hidden /></span>
        <div><h2>Reader status</h2><p>{reader.names.length ? reader.names.join(', ') : 'No PC/SC reader detected'}</p></div>
        <span className={reader.names.length ? 'pill pill-green status-right' : 'pill status-right'}><i />{reader.names.length ? 'Connected' : 'Disconnected'}</span>
      </div>
      <p className="subtle reader-help">{reader.error ?? 'The ACS ACR122U supports compatible 13.56 MHz cards. Remove and tap the same card several times, then compare its UIDs below.'}</p>
      {session && <p className="table-note">Attendance scanning is active. End the current session before testing cards.</p>}
    </Card>
    <Card>
      <div className="table-toolbar"><div><h2>Recent reader taps</h2><p>Last 10 scans since the app opened</p></div></div>
      {readerTaps.length ? <div className="table-scroll"><table>
        <thead><tr><th>Card UID</th><th>Read time</th></tr></thead>
        <tbody>{readerTaps.map((tap, index) => <tr key={`${tap.tappedAt}/${index}`}>
          <td>{tap.uid ? <code>{tap.uid}</code> : 'UID could not be read'}</td>
          <td><time dateTime={tap.tappedAt}>{localTime(tap.tappedAt)}</time></td>
        </tr>)}</tbody>
      </table></div> : <EmptyState icon={<Nfc size={22} aria-hidden />} title="No card taps yet" description="Connect the reader and tap a card to display its UID here." />}
    </Card>
  </>
}
