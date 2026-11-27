import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import {
  CalendarClock, CalendarDays, ChartNoAxesColumn, ContactRound, LayoutDashboard,
  LogOut, Moon, PanelLeft, ScanLine, Sun, Usb, Users, X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { attendanceTimeZone } from '../../shared/attendance-time'
import { isLiveAttendanceHash } from '../../shared/attendance'

const groups = [
  { title: 'Overview', items: [{ id: 'dashboard', title: 'Dashboard', icon: LayoutDashboard }] },
  { title: 'Directory', items: [
    { id: 'attendees', title: 'Attendees', icon: Users },
    { id: 'schedules', title: 'Schedules', icon: CalendarClock },
  ] },
  { title: 'Attendance', items: [
    { id: 'attendance', title: 'Attendance', icon: ScanLine },
    { id: 'reports', title: 'Reports', icon: ChartNoAxesColumn },
  ] },
] as const

const destinations = [...groups.flatMap(group => [...group.items]), { id: 'reader', title: 'Reader diagnostics', icon: Usb }] as const
type ScheduleEditPage = `schedules/${number}/edit`
type AttendeeEditPage = `attendees/${number}/edit`
export type Page = typeof destinations[number]['id'] | 'schedules/new' | ScheduleEditPage | 'attendees/new' | AttendeeEditPage
type Theme = 'dark' | 'light'
const themeKey = 'ncis-ams-theme'

export function readTheme(): Theme {
  return localStorage.getItem(themeKey) === 'light' ? 'light' : 'dark'
}

export function pageHref(page: Page) {
  return page === 'dashboard' ? '#/' : `#/${page}`
}

export function isScheduleEditPage(page: string): page is ScheduleEditPage {
  return /^schedules\/[1-9]\d*\/edit$/.test(page)
}

export function isAttendeeEditPage(page: string): page is AttendeeEditPage {
  return /^attendees\/[1-9]\d*\/edit$/.test(page)
}

export function pageFromLocation(): Page {
  const page = window.location.hash.slice(2)
  if (isLiveAttendanceHash(window.location.hash)) return 'attendance'
  if (pageHref('schedules/new') === window.location.hash) return 'schedules/new'
  if (pageHref('attendees/new') === window.location.hash) return 'attendees/new'
  if ((isScheduleEditPage(page) || isAttendeeEditPage(page)) && pageHref(page) === window.location.hash) return page
  return destinations.find(item => pageHref(item.id) === window.location.hash)?.id ?? 'dashboard'
}

export function pageTitle(page: Page) {
  if (page === 'schedules/new') return 'Add Schedule'
  if (isScheduleEditPage(page)) return 'Edit Schedule'
  if (page === 'attendees/new') return 'Add Attendee'
  if (isAttendeeEditPage(page)) return 'Edit Attendee'
  return destinations.find(item => item.id === page)!.title
}

export function PageBanner({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return <div className="page-banner">
    <div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
    {action}
  </div>
}

export function DesktopLayout({ page, navigate, hasReader, busy, logout, children }: {
  page: Page
  navigate: (page: Page) => Promise<boolean>
  hasReader: boolean
  busy: boolean
  logout: () => void
  children: ReactNode
}) {
  const [theme, setTheme] = useState(readTheme)
  const [today, setToday] = useState(() => new Date())
  const drawer = useRef<HTMLDialogElement>(null)
  const narrowNavigation = useRef<HTMLButtonElement>(null)
  const main = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem(themeKey, theme)
  }, [theme])

  useEffect(() => {
    const timer = window.setInterval(() => setToday(new Date()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const wide = window.matchMedia('(min-width: 1200px)')
    const closeAtWideWidth = () => { if (wide.matches) drawer.current?.close() }
    wide.addEventListener('change', closeAtWideWidth)
    return () => wide.removeEventListener('change', closeAtWideWidth)
  }, [])

  async function follow(event: MouseEvent<HTMLAnchorElement>, next: Page, inDrawer = false) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (busy || !await navigate(next)) return
    if (inDrawer) drawer.current?.close('navigate')
    else main.current?.focus()
  }

  function navigation(inDrawer: boolean) {
    return <nav className="navigation" aria-label="Workspace">
      {groups.map(group => <div className="nav-group" key={group.title}>
        <p className="nav-group-label">{group.title}</p>
        {group.items.map(({ id, title, icon: Icon }) =>
          <a key={id} className="nav-item" href={pageHref(id)} title={title}
            aria-current={page === id ? 'page' : page.startsWith(`${id}/`) ? 'location' : undefined}
            aria-disabled={busy || undefined}
            onClick={event => void follow(event, id, inDrawer)}>
            <Icon aria-hidden /><span>{title}</span>
          </a>)}
      </div>)}
    </nav>
  }

  return <div className="shell">
    <button className="skip-link" onClick={() => main.current?.focus()}>Skip to content</button>
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark"><ContactRound size={22} aria-hidden /></span>
        <span className="brand-copy"><strong>NCIS-AMS</strong><small>Attendance Management System</small></span>
      </div>
      {navigation(false)}
    </aside>
    <dialog ref={drawer} id="navigation-drawer" className="navigation-drawer" aria-label="Workspace navigation"
      onClose={event => {
        if (event.currentTarget.returnValue === 'navigate' || !narrowNavigation.current?.getClientRects().length) {
          main.current?.focus()
        } else {
          narrowNavigation.current.focus()
        }
      }}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
      <div className="drawer-body">
        <div className="drawer-header">
          <strong>NCIS-AMS</strong>
          <Button className="icon-button" variant="ghost" aria-label="Close navigation" onClick={() => drawer.current?.close()}><X aria-hidden /></Button>
        </div>
        {navigation(true)}
      </div>
    </dialog>
    <div className="workspace">
      <header className="topbar">
        <div className="header-location">
          <Button ref={narrowNavigation} className="icon-button navigation-toggle" variant="ghost"
            aria-label="Open navigation" aria-haspopup="dialog" aria-controls="navigation-drawer"
            onClick={() => {
              if (drawer.current) {
                drawer.current.returnValue = ''
                drawer.current.showModal()
              }
            }}>
            <PanelLeft aria-hidden />
          </Button>
          <span>{pageTitle(page)}</span>
        </div>
        <div className="header-actions">
          <span className="date"><CalendarDays size={16} aria-hidden />
            {today.toLocaleDateString('en-PH', { timeZone: attendanceTimeZone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
          </span>
          {hasReader && <a className="icon-button header-link" href={pageHref('reader')}
            aria-label="Reader diagnostics" title="Reader diagnostics" aria-current={page === 'reader' ? 'page' : undefined}
            aria-disabled={busy || undefined} onClick={event => void follow(event, 'reader')}><Usb aria-hidden /></a>}
          <Button variant="outline" className="icon-button theme-toggle"
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? <Sun aria-hidden /> : <Moon aria-hidden />}
          </Button>
          <Button variant="outline" disabled={busy} onClick={logout}>
            <LogOut aria-hidden /> Log out
          </Button>
        </div>
      </header>
      <main ref={main} className="content" tabIndex={-1}>{children}</main>
    </div>
  </div>
}
