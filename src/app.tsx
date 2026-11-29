import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import type { AttendanceApi, ReaderStatus, Snapshot } from '../shared/attendance'
import { attendanceClock } from '../shared/attendance-time'
import { DesktopLayout, isAttendeeRecordsPage, isCutoffDetailPage, isWeeklyDetailPage, isScheduleEditPage, legacyReportDestination, PageBanner, pageFromLocation, pageHref, pageTitle, readTheme, type Page } from '@/components/desktop-layout'
import { Button } from '@/components/ui/button'
import { errorText } from '@/lib/utils'
import { Dashboard } from './dashboard'
import { AttendanceLayout, LiveAttendancePage } from './attendance'
import { AttendeesPage } from './attendees'
import { AttendeeRecords } from './attendee-records'
import { ScheduleEditor, SchedulesPage } from './schedules'
import { ReaderPage } from './reader'
import { CutoffReports, WeeklyDetails, WeeklyReports } from './ojt-weekly'
import { HolidayEvents } from './holiday-events'
import { Login } from './login'
import { SettingsPage } from './settings'
import { BackupsPage } from './backups'
import { LogsPage } from './logs'

declare global {
  interface Window { attendance?: AttendanceApi }
}

export type Action = (operation: () => Promise<unknown>, success?: string, options?: { refresh?: boolean }) => Promise<boolean>
export type PageProps = { state: Snapshot; api: AttendanceApi; run: Action; busy: boolean }

const signInServiceError = 'The desktop app could not connect to the local sign-in service. Restart NCIS-AMS and try again.'

export function App() {
  const bridge = window.attendance
  const api = typeof bridge?.checkSession === 'function' && typeof bridge.login === 'function' &&
    typeof bridge.logout === 'function' ? bridge : undefined
  const [authenticated, setAuthenticated] = useState<boolean | null>(null)
  const [serviceError, setServiceError] = useState<string | null>(null)
  const [loginNotice, setLoginNotice] = useState<string | null>(null)
  const [rememberUnavailable, setRememberUnavailable] = useState(false)
  const legacyReportRequested = useRef<Page | undefined>(undefined)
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
      setServiceError(null)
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
      const legacy = legacyReportDestination(window.location.hash)
      if (legacy) legacyReportRequested.current = legacy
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
    ? 'The desktop sign-in connection could not start. Restart NCIS-AMS or reinstall it if the issue persists.'
    : 'The desktop sign-in connection is unavailable in this window. Run npm run dev from the project folder to open NCIS-AMS.'
  if (!api || !authenticated) return <Login api={serviceError ? undefined : api} checking={Boolean(api) && authenticated === null}
    serviceError={api ? serviceError : bridgeError} notice={loginNotice}
    signedIn={unavailable => {
      window.history.replaceState(null, '', pageHref(legacyReportRequested.current ?? 'dashboard'))
      legacyReportRequested.current = undefined
      setServiceError(null)
      setLoginNotice(null)
      setRememberUnavailable(unavailable)
      setAuthenticated(true)
    }} />

  return <AttendanceWorkspace api={api} rememberUnavailable={rememberUnavailable} signedOut={signedOut}
    onRestoreSignOut={() => {
      setLoginNotice('Database restored and recovery backup saved. Sign in with the administrator credentials from the backup.')
      signedOut()
    }} />
}

function AttendanceWorkspace({ api, rememberUnavailable, signedOut, onRestoreSignOut }: {
  api: AttendanceApi
  rememberUnavailable: boolean
  signedOut: () => void
  onRestoreSignOut: () => void
}) {
  const [page, setPage] = useState(pageFromLocation)
  const [theme, setTheme] = useState(readTheme)
  useEffect(() => {
    let active = true
    void api.getTheme().then(saved => { if (active && saved) setTheme(saved) }).catch(() => {})
    return () => { active = false }
  }, [api])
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
  const clockOffset = state?.clock.offsetMs ?? null
  const attendanceDate = state?.attendanceDate
  const hasEventsToday = Boolean(state?.dashboard.todayEvents)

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
    load()
    return unsubscribe
  }, [api, refresh])

  useEffect(() => {
    if (!attendanceDate) return
    let date = attendanceDate
    const now = () => attendanceClock(new Date(Date.now() + (clockOffset ?? 0)))
    let minute = now().time.slice(0, 5)
    const checkDate = () => {
      const today = now()
      const currentMinute = today.time.slice(0, 5)
      if (today.date === date && (!hasEventsToday || currentMinute === minute)) return
      date = today.date
      minute = currentMinute
      void refresh().catch(error => setNotice({ text: errorText(error), error: true }))
    }
    checkDate()
    const timer = window.setInterval(checkDate, 1000)
    return () => window.clearInterval(timer)
  }, [attendanceDate, clockOffset, hasEventsToday, refresh])

  const run: Action = useCallback(async (operation, success, options) => {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setNotice(null)
    try {
      await operation()
      if (options?.refresh !== false) await refresh()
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
      const next = pageFromLocation()
      if (!await changePage(next)) window.history.replaceState(null, '', pageHref(page))
      else if (legacyReportDestination(window.location.hash)) window.history.replaceState(null, '', pageHref(next))
    }
    if (legacyReportDestination(window.location.hash)) void syncLocation()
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
  const attendee = isAttendeeRecordsPage(page)
    ? state?.attendees.find(row => row.id === Number(page.split('/')[1])) : undefined
  const attendeeSchedule = state?.schedules.find(row => row.id === attendee?.scheduleId)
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
  if (page === 'attendance') return <AttendanceLayout clockOffset={clockOffset} notice={noticeElement} goToDashboard={() => void navigate('dashboard')}>
    {props ? <LiveAttendancePage state={props.state} {...readerControls} /> : <div>
      <p className="subtle" role="status">{loadFailed ? 'Attendance data could not be loaded.' : 'Loading attendance…'}</p>
      {loadFailed && <Button variant="outline" onClick={retryLoad}>Retry</Button>}
    </div>}
  </AttendanceLayout>

  return <DesktopLayout page={page} navigate={navigate} hasReader busy={busy} clockOffset={clockOffset} theme={theme}
    toggleTheme={() => {
      const next = theme === 'dark' ? 'light' : 'dark'
      void run(async () => { await api.setTheme({ theme: next, previous: theme }); setTheme(next) }, undefined, { refresh: false })
    }} logout={() => void logout()}>
    {noticeElement}
    {page === 'dashboard' ? <Dashboard attendance={loadFailed ? undefined : state?.dashboard} reader={reader} availability={availability} />
      : page === 'logs' ? <LogsPage api={api} />
      : !props ? <PageBanner title={pageTitle(page)}
        subtitle={availability === 'loading' ? 'Loading workspace…' : 'Workspace data could not be loaded.'}
        action={loadFailed && <Button variant="outline" onClick={retryLoad}>Retry</Button>} />
      : <>
        {page === 'attendees' && <AttendeesPage {...props} {...readerControls} navigate={navigate}
          notifySaved={text => setNotice({ text, error: false })} />}
        {isAttendeeRecordsPage(page) && (attendee
          ? <AttendeeRecords key={`${page}/${props.state.clock.offsetMs !== null}`} api={api} attendee={attendee}
            schedule={attendeeSchedule?.title ?? (attendee.scheduleId === null ? 'Unassigned' : 'Unavailable')}
            goBack={() => void navigate('attendees')} />
          : <PageBanner title="Attendee unavailable" subtitle="This attendee could not be found."
            action={<Button variant="secondary" onClick={() => void navigate('attendees')}>Back to Attendees</Button>} />)}
        {page === 'schedules' && <SchedulesPage {...props} navigate={navigate} />}
        {(page === 'schedules/new' || isScheduleEditPage(page)) && (
          page === 'schedules/new' || schedule
            ? <ScheduleEditor key={page} {...props} schedule={schedule}
              close={success => void navigate('schedules', success)} />
            : <PageBanner title="Schedule unavailable" subtitle="This schedule could not be found."
              action={<Button variant="outline" onClick={() => void navigate('schedules')}>Back to Schedules</Button>} />
        )}
        {page === 'holiday-events' && <HolidayEvents {...props} />}
        {page === 'reports/ojt-weekly' && <WeeklyReports key={page} {...props} navigate={navigate} />}
        {page === 'reports/faculty-staff' && <CutoffReports key={page} {...props} navigate={navigate} />}
        {(isWeeklyDetailPage(page) || isCutoffDetailPage(page)) && <WeeklyDetails key={page} {...props} cutoff={isCutoffDetailPage(page)}
          from={page.split('/')[2]} navigate={navigate} />}
        {page === 'backups' && <BackupsPage {...props} />}
        {page === 'settings' && <SettingsPage {...props} onRestoreSignOut={onRestoreSignOut} />}
        {page === 'reader' && <ReaderPage {...props} />}
      </>}
  </DesktopLayout>
}

const readerCheckFailed: ReaderStatus = {
  state: 'unavailable',
  names: [],
  error: 'The desktop app could not check the scanner connection. Try again.',
}
