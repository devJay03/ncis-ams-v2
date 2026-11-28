import { CircleAlert, ClipboardList, Usb, Users } from 'lucide-react'
import { useState } from 'react'
import type { DashboardAttendance, ReaderStatus } from '../shared/attendance'
import { calendarDate } from '../shared/attendance-time'
import { dayLabel, scheduleDays } from '../shared/schedule'
import { Card } from '@/components/ui/card'
import { PageBanner } from '@/components/desktop-layout'

const chartDates = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'UTC' })
const scannerStatus = {
  checking: { label: 'Checking…', tone: 'info' },
  ready: { label: 'Connected', tone: 'success' },
  missing: { label: 'Disconnected', tone: 'attention' },
  unavailable: { label: 'Error', tone: 'error' },
}

function WeeklyAttendance({ week }: { week: DashboardAttendance['week'] }) {
  const [tooltipDate, setTooltipDate] = useState<string | null>(null)
  const step = Math.max(1, Math.ceil(Math.max(...week.map(day => day.count)) / 4))
  const ticks = [4 * step, 3 * step, 2 * step, step, 0]

  return <>
    <p className="subtle weekly-chart-range">
      {chartDates.formatRange(calendarDate(week[0].date), calendarDate(week[week.length - 1].date))}
    </p>
    <figure className="weekly-chart">
      <figcaption className="subtle">Unique attendees with time-ins</figcaption>
      <div className="weekly-chart-body">
        <div className="weekly-chart-scale" aria-hidden="true">
          {ticks.map(tick => <span key={tick}>{tick}</span>)}
        </div>
        <div className="weekly-chart-plot">
          <div className="weekly-chart-grid" aria-hidden="true">{ticks.map(tick => <span key={tick} />)}</div>
          {week.map(({ date, count }, index) => {
            const day = dayLabel(scheduleDays[index])
            const countLabel = `${count} ${count === 1 ? 'attendee' : 'attendees'}`
            return <div className="weekly-chart-day" key={date}>
              <div className="weekly-chart-target" tabIndex={0} role="img" data-active={tooltipDate === date || undefined}
                onPointerEnter={() => setTooltipDate(date)}
                onPointerLeave={() => setTooltipDate(active => active === date ? null : active)}
                onFocus={() => setTooltipDate(date)}
                onBlur={() => setTooltipDate(active => active === date ? null : active)}
                onKeyDown={event => { if (event.key === 'Escape') setTooltipDate(null) }}
                aria-label={`${day}, ${chartDates.format(calendarDate(date))}: ${countLabel} with time-ins`}>
                <div aria-hidden="true" className={`weekly-chart-bar${count === 0 ? ' weekly-chart-zero' : ''}`}
                  style={{ height: `${100 * count / ticks[0]}%` }}>
                  <span>{count}</span>
                </div>
                <div className="weekly-chart-tooltip" aria-hidden="true">
                  <strong>{day}, {chartDates.format(calendarDate(date))}</strong>
                  <span>{countLabel} with time-ins</span>
                </div>
              </div>
              <span className="weekly-chart-day-label" aria-hidden="true">
                <span>{day}</span><abbr title={day}>{day.slice(0, 3)}</abbr>
              </span>
            </div>
          })}
        </div>
      </div>
    </figure>
  </>
}

export function Dashboard({ attendance, reader, availability }: {
  attendance?: DashboardAttendance
  reader: ReaderStatus
  availability: 'loading' | 'error' | 'ready'
}) {
  const status = scannerStatus[reader.state]
  const ScannerIcon = reader.state === 'unavailable' ? CircleAlert : Usb
  const missingCount = availability === 'loading' ? 'Loading…' : 'N/A'

  return <div className="dashboard">
    <PageBanner title="Dashboard" />
    <div className="dashboard-summary">
      <Card className={`summary-card tone-${status.tone}`}>
        <span className="summary-icon"><ScannerIcon aria-hidden /></span>
        <div><h2>RFID Scanner Status</h2><p role="status" title={reader.error ?? reader.names.join(', ')}>{status.label}</p></div>
      </Card>
      <Card className="summary-card tone-info">
        <span className="summary-icon"><Users aria-hidden /></span>
        <div><h2>Attendees</h2><p>{attendance?.activeAttendees ?? missingCount}</p></div>
      </Card>
      <Card className="summary-card">
        <span className="summary-icon"><ClipboardList aria-hidden /></span>
        <div><h2>Today’s Attendance</h2><p>{attendance?.today ?? missingCount}</p></div>
      </Card>
    </div>
    {attendance?.todayEvents && <Card className="table-toolbar">
      <h2>Today’s schedule</h2>
      <p>{attendance.todayEvents.required} required · {attendance.todayEvents.fullyExcused} fully excused · {attendance.todayEvents.absent} absent</p>
    </Card>}
    <Card className="weekly-chart-card" aria-labelledby="weekly-attendance-title">
      <h2 id="weekly-attendance-title">Weekly Attendance</h2>
      {attendance ? <WeeklyAttendance week={attendance.week} /> : <p className="subtle" role="status">
        {availability === 'loading' ? 'Loading weekly attendance…' : 'Attendance data could not be loaded.'}
      </p>}
    </Card>
  </div>
}
