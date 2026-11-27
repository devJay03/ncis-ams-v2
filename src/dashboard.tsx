import { ClipboardList, History, Usb } from 'lucide-react'
import type { Snapshot } from '../shared/attendance'
import { Card } from '@/components/ui/card'
import { PageBanner } from '@/components/desktop-layout'
import { EmptyState } from '@/components/empty-state'

export function Dashboard({ state, availability }: {
  state: Snapshot | null
  availability: 'unavailable' | 'loading' | 'error' | 'ready'
}) {
  const today = state?.dailyAttendance
  const reader = state?.reader
  const connected = Boolean(reader?.names.length)
  const unavailable = availability === 'loading' ? 'Checking…' : 'Unavailable'
  const detail = availability === 'error' ? 'Attendance data could not be loaded.' : 'Attendance service is unavailable in this app.'
  const readerStatus = reader ? connected ? 'Connected' : reader.error ? 'Unavailable' : 'Disconnected' : unavailable

  return <div className="dashboard">
    <PageBanner title="Dashboard" subtitle="Attendance and scanner status" />
    <div className="dashboard-summary">
      <Card className={`summary-card ${connected ? 'tone-success' : 'tone-attention'}`}>
        <span className="summary-icon"><Usb aria-hidden /></span>
        <div><h2>RFID reader</h2><p>{readerStatus}</p></div>
      </Card>
      <Card className="summary-card">
        <span className="summary-icon"><ClipboardList aria-hidden /></span>
        <div><h2>Today’s attendance</h2><p>{today?.length ?? unavailable}</p></div>
      </Card>
    </div>
    <div className="dashboard-panels">
      <Card aria-labelledby="recent-attendance-title" className="recent-panel">
        <div className="dashboard-panel-heading">
          <h2 id="recent-attendance-title">Recent attendance</h2>
          <p>Today’s check-ins and check-outs</p>
        </div>
        <div className="table-scroll" tabIndex={today?.length ? 0 : undefined} role="region" aria-label="Recent attendance table">
          <table className="attendance-table">
            <thead><tr><th scope="col">Attendee</th><th scope="col">Time in</th><th scope="col">Time out</th></tr></thead>
            <tbody>
              {today?.length ? today.slice(0, 12).map(row => <tr key={row.id}>
                <td><strong>{row.name}</strong><small>{row.number}</small></td>
                <td>{row.timeIn ?? 'Pending'}</td>
                <td>{row.timeOut ?? 'Pending'}</td>
              </tr>) : <tr><td colSpan={3}>
                <EmptyState icon={<History size={22} aria-hidden />}
                  title={state ? 'No recent attendance' : availability === 'loading' ? 'Loading attendance…' : 'Attendance data unavailable'}
                  description={state ? 'Recorded check-ins will appear here.' : availability === 'loading' ? '' : detail} />
              </td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
      <Card aria-labelledby="system-status-title" className="status-panel">
        <div className="dashboard-panel-heading"><h2 id="system-status-title">System status</h2></div>
        <div className="status-detail">
          <span className="panel-icon"><Usb size={19} aria-hidden /></span>
          <div>
            <h3>Reader connection</h3>
            <p>{reader?.error ?? (connected ? reader?.names.join(', ') : reader ? 'Connect a compatible USB card reader.'
              : availability === 'loading' ? 'Checking for a card reader…' : availability === 'error' ? 'Reader status could not be loaded.' : 'Reader integration is unavailable in this app.')}</p>
          </div>
        </div>
      </Card>
    </div>
  </div>
}
