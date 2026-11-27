import { useState, type ReactNode } from 'react'
import { ArrowRight, BookOpen, CircleCheck, CircleX, Clock3, History, Nfc, Play, ScanLine, Usb, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { localTime, type PageProps } from './app'

export function PageHeading({ title, subtitle, action }: { title: string; subtitle: string; action?: ReactNode }) {
  return <div className="page-heading">
    <div><h1>{title}</h1><p>{subtitle}</p></div>
    {action}
  </div>
}

export function EmptyState({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return <div className="empty-state">
    <span className="empty-icon">{icon}</span>
    <strong>{title}</strong>
    <p>{description}</p>
  </div>
}

export function SessionPage({ state, run, busy, goToClasses }: PageProps & { goToClasses: () => void }) {
  const [classId, setClassId] = useState('')
  const selected = state.classes.find(group => String(group.id) === classId)
  const { session, recent, scan } = state
  const connected = state.reader.names.length > 0
  const successful = scan?.kind === 'recorded' || scan?.kind === 'duplicate'
  const Icon = scan ? successful ? CircleCheck : CircleX : Nfc
  const message = scan?.message ?? (session ? connected ? 'Ready for a tap' : 'Connect the card reader' : 'Waiting for a session')
  return <>
    <PageHeading title="Attendance station" subtitle="Open a class session and record attendance as students tap their IDs." />
    <div className="station-grid">
      <Card className="session-setup">
        <div className="panel-heading">
          <span className="panel-icon"><BookOpen size={20} aria-hidden /></span>
          <div><h2>Class session</h2><p>{session ? 'Attendance collection is open.' : 'Select the class you’re taking attendance for.'}</p></div>
        </div>
        {session ? <div className="session-body">
          <span className="pill pill-green"><i /> In progress</span>
          <h3>{session.subject}</h3><p className="subtle">{session.section}</p>
          <div className="session-meta"><Clock3 size={16} aria-hidden /> Started at {localTime(session.openedAt)}</div>
          <Button className="full-button" variant="outline" disabled={busy} onClick={() => void run(() => window.attendance.closeSession(session.id), 'Session ended.')}>End session</Button>
        </div> : <form className="session-body" onSubmit={event => {
          event.preventDefault()
          if (selected) void run(() => window.attendance.openSession(selected.id))
        }}>
          <label className="form-label" htmlFor="class-select">Subject and section</label>
          <select className="field" id="class-select" value={classId} onChange={event => setClassId(event.target.value)}>
            <option value="">Choose a class</option>
            {state.classes.map(group => <option key={group.id} value={group.id}>{group.subject} · {group.section}</option>)}
          </select>
          <p className="subtle session-hint">{selected ? `${selected.studentIds.length} enrolled ${selected.studentIds.length === 1 ? 'student' : 'students'}` : 'Choose a class with an enrolled roster.'}</p>
          <Button className="full-button" type="submit" disabled={busy || !selected?.studentIds.length}><Play aria-hidden /> Start session</Button>
          {!state.classes.length && <button type="button" className="text-link" onClick={goToClasses}>Go to class management <ArrowRight size={15} aria-hidden /></button>}
        </form>}
      </Card>
      <Card className="scanner-card">
        <div className="scanner-header">
          <span><ScanLine size={18} aria-hidden /> Live scanner</span>
          <span className="scanner-status"><i className={connected ? 'online' : ''} />{connected ? 'Reader connected' : 'Reader offline'}</span>
        </div>
        <div className="scanner-body" role="status">
          <div className={`scanner-symbol ${scan ? successful ? 'scanner-success' : 'scanner-warning' : ''}`}><Icon size={32} strokeWidth={1.6} aria-hidden /></div>
          <h2>{message}</h2>
          <p>{scan
            ? [scan.name, scan.uid ? localTime(scan.tappedAt) : null].filter(Boolean).join(' · ') || 'Try tapping the card again.'
            : session ? connected ? 'Hold a student ID over the reader.' : 'Plug in the ACR122U USB reader to scan student IDs.'
              : 'Start a class session to begin scanning.'}</p>
        </div>
        <div className="scanner-footer"><Usb size={15} aria-hidden /> {connected ? state.reader.names[0] : 'ACS ACR122U · USB card reader'}</div>
      </Card>
    </div>
    <div className="station-grid lower-grid">
      <Card className="progress-card">
        <div className="panel-heading">
          <span className="panel-icon"><Users size={20} aria-hidden /></span>
          <div><h2>Session progress</h2><p>Recorded against the class roster.</p></div>
        </div>
        <div className="progress-count"><strong>{session?.present ?? 0}</strong><span> / {session?.rosterSize ?? 0} present</span></div>
        <progress aria-label="Session attendance" value={session?.present ?? 0} max={session?.rosterSize || 1} />
        <p className="subtle">{session ? `${session.rosterSize - session.present} still to check in` : 'No active session'}</p>
      </Card>
      <Card className="activity-card">
        <div className="panel-heading">
          <span className="panel-icon"><History size={20} aria-hidden /></span>
          <div><h2>Recent attendance</h2><p>Latest check-ins for this session.</p></div>
        </div>
        {recent.length ? <div className="activity-list">{recent.map(row =>
          <div key={row.number} className="activity-row">
            <CircleCheck size={18} aria-hidden />
            <div><strong>{row.name}</strong><small>{row.number}</small></div>
            <time dateTime={row.tappedAt}>{localTime(row.tappedAt)}</time>
          </div>)}</div> :
          <EmptyState icon={<Clock3 size={22} aria-hidden />} title="No check-ins yet"
            description={session ? 'Accepted taps will appear here.' : 'Check-ins will appear here after a session starts.'} />}
      </Card>
    </div>
  </>
}
