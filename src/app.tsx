import { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, CalendarDays, ChartNoAxesColumn, CircleAlert, ContactRound, ScanLine, Usb, Users } from 'lucide-react'
import type { AttendanceApi, Snapshot } from '../shared/attendance'
import { Button } from '@/components/ui/button'
import { SessionPage } from './session'
import { StudentsPage, ClassesPage } from './directory'
import { ReaderPage, ReportsPage } from './reports'

declare global {
  interface Window { attendance: AttendanceApi }
}

const pages = [
  { id: 'session', title: 'Attendance', icon: ScanLine },
  { id: 'students', title: 'Students', icon: Users },
  { id: 'classes', title: 'Classes', icon: BookOpen },
  { id: 'reports', title: 'Reports', icon: ChartNoAxesColumn },
  { id: 'reader', title: 'Reader', icon: Usb },
] as const

type Page = typeof pages[number]['id']
export type Action = (operation: () => Promise<unknown>, success?: string) => Promise<boolean>
export type PageProps = { state: Snapshot; run: Action; busy: boolean }

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function localTime(timestamp: string) {
  return new Date(timestamp).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit', second: '2-digit' })
}

export function App() {
  const [page, setPage] = useState<Page>('session')
  const [state, setState] = useState<Snapshot | null>(null)
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const refreshVersion = useRef(0)

  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current
    const next = await window.attendance.snapshot()
    if (version === refreshVersion.current) setState(next)
  }, [])

  useEffect(() => {
    const load = () => void refresh().catch(error => setNotice({ text: errorText(error), error: true }))
    const unsubscribe = window.attendance.onChange(load)
    load()
    return unsubscribe
  }, [refresh])

  const run: Action = async (operation, success) => {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setNotice(null)
    try {
      await operation()
      await refresh()
      if (success) setNotice({ text: success, error: false })
      return true
    } catch (error) {
      setNotice({ text: errorText(error), error: true })
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  async function navigate(next: Page) {
    if (page === next || busy) return
    if (state?.registration && !await run(() => window.attendance.cancelRegistration())) return
    setNotice(null)
    setPage(next)
  }

  const isConnected = Boolean(state?.reader.names.length)
  const [today, setToday] = useState(() => new Date())
  useEffect(() => {
    const interval = setInterval(() => setToday(new Date()), 30_000)
    return () => clearInterval(interval)
  }, [])
  const date = today.toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  const props = state ? { state, run, busy } : null

  return <div className="shell">
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark"><ContactRound size={22} aria-hidden /></span>
        <span><strong>RFID Attendance</strong><small>Classroom workspace</small></span>
      </div>
      <nav className="navigation" aria-label="Workspace">
        {pages.map(({ id, title, icon: Icon }) =>
          <button type="button" key={id} className="nav-item" aria-current={page === id ? 'page' : undefined}
            onClick={() => void navigate(id)} disabled={busy}>
            <Icon size={18} aria-hidden />{title}
          </button>
        )}
      </nav>
      <div className="sidebar-footer">
        <button type="button" className="reader-link" onClick={() => void navigate('reader')} disabled={busy}>
          <span className="reader-icon"><Usb size={18} aria-hidden /></span>
          <span><strong>Card reader</strong><small><i className={isConnected ? 'online' : ''} />{isConnected ? 'Connected' : 'Disconnected'}</small></span>
        </button>
      </div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <span>{pages.find(item => item.id === page)?.title}</span>
        <span className="date"><CalendarDays size={16} aria-hidden />{date}</span>
      </header>
      <main className="content">
        {notice && <div className={notice.error ? 'notice notice-error' : 'notice'} role={notice.error ? 'alert' : 'status'}>
          {notice.error && <CircleAlert size={17} aria-hidden />}
          <span>{notice.text}</span>
          <Button variant="ghost" onClick={() => setNotice(null)}>Dismiss</Button>
        </div>}
        {!props && <p className="subtle">{notice?.error ? 'Attendance data could not be loaded.' : 'Loading attendance…'}</p>}
        {props && page === 'session' && <SessionPage {...props} goToClasses={() => void navigate('classes')} />}
        {props && page === 'students' && <StudentsPage {...props} />}
        {props && page === 'classes' && <ClassesPage {...props} />}
        {props && page === 'reports' && <ReportsPage {...props} />}
        {props && page === 'reader' && <ReaderPage {...props} />}
      </main>
    </div>
  </div>
}
