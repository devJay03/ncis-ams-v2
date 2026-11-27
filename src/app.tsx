import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import type { AttendanceApi, ReaderStatus, Snapshot } from '../shared/attendance'
import { attendanceClock, attendanceTimeZone } from '../shared/attendance-time'
import { DesktopLayout, isAttendeeEditPage, isScheduleEditPage, PageBanner, pageFromLocation, pageHref, pageTitle, readTheme, type Page } from '@/components/desktop-layout'
import { Button } from '@/components/ui/button'
import { Dashboard } from './dashboard'
import { AttendanceLayout, LiveAttendancePage } from './attendance'
import { AttendeeEditor, AttendeesPage } from './attendees'
import { ScheduleEditor, SchedulesPage } from './schedules'
import { ReaderPage, ReportsPage } from './reports'
import { Login } from './login'

declare global {
  interface Window { attendance?: AttendanceApi }
}

export type Action = (operation: () => Promise<unknown>, success?: string) => Promise<boolean>
export type PageProps = { state: Snapshot; api: AttendanceApi; run: Action; busy: boolean }

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function localTime(timestamp: string) {
  return new Date(timestamp).toLocaleTimeString('en-PH', { timeZone: attendanceTimeZone, hour: 'numeric', minute: '2-digit', second: '2-digit' })
}

const signInServiceError = 'The desktop app could not connect to the local sign-in service. Restart RFID Attendance and try again.'

export function App() {
  const bridge = window.attendance
  const api = typeof bridge?.checkSession === 'function' && typeof bridge.login === 'function' &&
    typeof bridge.logout === 'function' ? bridge : undefined
  const [authenticated, setAuthenticated] = useState<boolean | null>(null)
  const [serviceError, setServiceError] = useState<string | null>(null)
  const [rememberUnavailable, setRememberUnavailable] = useState(false)
  const signedOut = useCallback(() => {
    setRememberUnavailable(false)
    setAuthenticated(false)
  }, [])

  useLayoutEffect(() => { document.documentElement.dataset.theme = readTheme() }, [])

  useEffect(() => {
    if (!api) return
    let active = true
    void api.checkSession().then(status => {
      if (!active) return
      if (status.authenticated && (!window.location.hash || window.location.hash === '#/login')) {
        window.history.replaceState(null, '', pageHref('dashboard'))
      }
      setAuthenticated(status.authenticated)
    }).catch(() => {
      if (!active) return
      setServiceError(signInServiceError)
      setAuthenticated(false)
    })
    return () => { active = false }
  }, [api])

  useLayoutEffect(() => {
    if (authenticated !== false) return
    const showLogin = () => {
      if (window.location.hash !== '#/login') window.history.replaceState(null, '', '#/login')
    }
    showLogin()
    window.scrollTo({ top: 0 })
    window.addEventListener('hashchange', showLogin)
    return () => window.removeEventListener('hashchange', showLogin)
  }, [authenticated])

  useEffect(() => {
    if (!api || !authenticated) return
    let active = true
    const check = () => {
      void api.checkSession().then(status => {
        if (active && !status.authenticated) signedOut()
      }).catch(() => {
        if (!active) return
        setServiceError(signInServiceError)
        signedOut()
      })
    }
    const timer = window.setInterval(check, 15_000)
    window.addEventListener('focus', check)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [api, authenticated, signedOut])

  const bridgeError = window.location.protocol === 'file:'
    ? 'The desktop sign-in connection could not start. Restart RFID Attendance or reinstall it if the issue persists.'
    : 'Sign-in requires the RFID Attendance desktop app. From the project folder, run npm run dev.'
  if (!api || !authenticated) return <Login api={serviceError ? undefined : api} checking={Boolean(api) && authenticated === null}
    serviceError={api ? serviceError : bridgeError}
    signedIn={unavailable => {
      window.history.replaceState(null, '', pageHref('dashboard'))
      setServiceError(null)
      setRememberUnavailable(unavailable)
      setAuthenticated(true)
    }} />

  return <AttendanceWorkspace api={api} rememberUnavailable={rememberUnavailable} signedOut={signedOut} />
}

function AttendanceWorkspace({ api, rememberUnavailable, signedOut }: {
  api: AttendanceApi
  rememberUnavailable: boolean
  signedOut: () => void
}) {
  const [page, setPage] = useState(pageFromLocation)
  const [reader, setReader] = useState<ReaderStatus>({ state: 'checking', names: [], error: null })
  const [retrying, setRetrying] = useState(false)
  const readerUpdates = useRef(0)
  const retryPending = useRef(false)
  const [state, setState] = useState<Snapshot | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(() => rememberUnavailable
    ? { text: 'Secure storage is unavailable. You’ll need to sign in again when you reopen the app.', error: false }
    : null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const refreshVersion = useRef(0)

  useEffect(() => {
    let active = true
    const version = readerUpdates.current
    const unsubscribe = api.onReaderStatus(status => {
      readerUpdates.current++
      setReader(status)
    })
    void api.checkReader().then(status => {
      if (active && version === readerUpdates.current) setReader(status)
    }).catch(() => {
      if (active && version === readerUpdates.current) setReader(readerCheckFailed)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [api])

  async function retryReader() {
    if (retryPending.current) return
    retryPending.current = true
    setRetrying(true)
    const version = readerUpdates.current
    try {
      const status = await api.reconnectReader()
      if (version === readerUpdates.current) setReader(status)
    } catch {
      if (version === readerUpdates.current) setReader(readerCheckFailed)
    } finally {
      retryPending.current = false
      setRetrying(false)
    }
  }
  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current
    try {
      const next = await api.snapshot()
      if (version !== refreshVersion.current) return
      setState(next)
      setLoadFailed(false)
    } catch (error) {
      if (version !== refreshVersion.current) return
      setLoadFailed(true)
      throw error
    }
  }, [api])

  useEffect(() => {
    const load = () => void refresh().catch(error => setNotice({ text: errorText(error), error: true }))
    const unsubscribe = api.onChange(load)
    let date = attendanceClock(new Date()).date
    const timer = window.setInterval(() => {
      const today = attendanceClock(new Date()).date
      if (today === date) return
      date = today
      load()
    }, 1000)
    load()
    return () => {
      window.clearInterval(timer)
      unsubscribe()
    }
  }, [api, refresh])

  const run: Action = useCallback(async (operation, success) => {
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
  }, [refresh])

  const changePage = useCallback(async (next: Page, pushHistory = false) => {
    if (next === page) return true
    try {
      if (!(await api.checkSession()).authenticated) {
        signedOut()
        return false
      }
    } catch (error) {
      setNotice({ text: errorText(error), error: true })
      return false
    }
    if (pending.current) return false
    if (pushHistory) window.history.pushState(null, '', pageHref(next))
    setNotice(null)
    setPage(next)
    window.scrollTo({ top: 0 })
    return true
  }, [page, api, signedOut])

  useEffect(() => {
    const syncLocation = async () => {
      if (!await changePage(pageFromLocation())) window.history.replaceState(null, '', pageHref(page))
    }
    window.addEventListener('hashchange', syncLocation)
    return () => window.removeEventListener('hashchange', syncLocation)
  }, [changePage, page])

  async function navigate(next: Page, success?: string) {
    if (!await changePage(next, true)) return false
    if (success) setNotice({ text: success, error: false })
    return true
  }

  async function logout() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    try {
      await api.logout()
      signedOut()
    } catch (error) {
      setNotice({ text: errorText(error), error: true })
      pending.current = false
      setBusy(false)
    }
  }

  const availability = loadFailed ? 'error' : state ? 'ready' : 'loading'
  const props = state ? { state: { ...state, reader }, api, run, busy } : null
  const schedule = isScheduleEditPage(page) ? state?.schedules.find(row => row.id === Number(page.split('/')[1])) : undefined
  const attendee = isAttendeeEditPage(page) ? state?.attendees.find(row => row.id === Number(page.split('/')[1])) : undefined
  const noticeElement = notice && <div className={notice.error ? 'notice notice-error' : 'notice'} role={notice.error ? 'alert' : 'status'}>
      {notice.error && <CircleAlert size={17} aria-hidden />}
      <span>{notice.text}</span>
      <Button variant="ghost" onClick={() => setNotice(null)}>Dismiss</Button>
    </div>
  const readerControls = { retrying, retry: () => void retryReader() }
  const retryLoad = () => {
    setNotice(null)
    setLoadFailed(false)
    void refresh().catch(error => setNotice({ text: errorText(error), error: true }))
  }
  if (page === 'attendance') return <AttendanceLayout notice={noticeElement} goToDashboard={() => void navigate('dashboard')}>
    {props ? <LiveAttendancePage state={props.state} {...readerControls} /> : <div>
      <p className="subtle" role="status">{loadFailed ? 'Attendance data could not be loaded.' : 'Loading attendance…'}</p>
      {loadFailed && <Button variant="outline" onClick={retryLoad}>Retry</Button>}
    </div>}
  </AttendanceLayout>

  return <DesktopLayout page={page} navigate={navigate} hasReader busy={busy} logout={() => void logout()}>
    {noticeElement}
    {page === 'dashboard' ? <Dashboard state={loadFailed ? null : props?.state ?? null} availability={availability} />
      : !props ? <PageBanner title={pageTitle(page)}
        subtitle={availability === 'loading' ? 'Loading workspace…' : 'Workspace data could not be loaded.'}
        action={loadFailed && <Button variant="outline" onClick={retryLoad}>Retry</Button>} />
      : <>
        {page === 'attendees' && <AttendeesPage {...props} navigate={navigate} />}
        {(page === 'attendees/new' || isAttendeeEditPage(page)) && (
          page === 'attendees/new' || attendee
            ? <AttendeeEditor key={page} {...props} attendee={attendee} retrying={retrying}
              retry={() => void retryReader()} navigate={navigate} />
            : <PageBanner title="Attendee unavailable" subtitle="This attendee could not be found."
              action={<Button variant="outline" onClick={() => void navigate('attendees')}>Back to Attendees</Button>} />
        )}
        {page === 'schedules' && <SchedulesPage {...props} navigate={navigate} />}
        {(page === 'schedules/new' || isScheduleEditPage(page)) && (
          page === 'schedules/new' || schedule
            ? <ScheduleEditor key={page} {...props} schedule={schedule}
              close={success => void navigate('schedules', success)} />
            : <PageBanner title="Schedule unavailable" subtitle="This schedule could not be found."
              action={<Button variant="outline" onClick={() => void navigate('schedules')}>Back to Schedules</Button>} />
        )}
        {page === 'reports' && <ReportsPage {...props} />}
        {page === 'reader' && <ReaderPage {...props} />}
      </>}
  </DesktopLayout>
}

const readerCheckFailed: ReaderStatus = {
  state: 'unavailable',
  names: [],
  error: 'The desktop app could not check the scanner connection. Try again.',
}
