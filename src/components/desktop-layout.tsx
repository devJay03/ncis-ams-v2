import { Fragment, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import {
  BriefcaseBusiness, CalendarClock, CalendarDays, ChartNoAxesColumn, ChevronRight, ContactRound, FileText, GraduationCap, LayoutDashboard,
  LogOut, Moon, PanelLeft, ScanLine, Settings, Sun, Usb, Users, X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { attendanceTimeZone } from '../../shared/attendance-time'
import { isLiveAttendanceHash } from '../../shared/attendance'
import { DeveloperClock, useApplicationTime } from '@/components/developer-clock'

const reportsMenu = { title: 'Reports', icon: ChartNoAxesColumn, items: [
  { id: 'reports/ojt-weekly', title: 'OJT Report', icon: FileText },
  { id: 'reports/faculty', title: 'Faculty Report', icon: GraduationCap },
  { id: 'reports/staff', title: 'Staff Report', icon: BriefcaseBusiness },
] } as const

const groups = [
  { title: 'Overview', items: [{ id: 'dashboard', title: 'Dashboard', icon: LayoutDashboard }] },
  { title: 'Directory', items: [
    { id: 'attendees', title: 'Attendees', icon: Users },
    { id: 'schedules', title: 'Schedules', icon: CalendarClock },
  ] },
  { title: 'Attendance', items: [
    { id: 'attendance', title: 'Attendance', icon: ScanLine },
    reportsMenu,
  ] },
  { title: 'System', items: [{ id: 'settings', title: 'Settings', icon: Settings }] },
] as const

type NavigationItem = typeof groups[number]['items'][number]
type NavigationLink = Extract<NavigationItem, { id: string }> | typeof reportsMenu.items[number]
const navigationItems: NavigationItem[] = groups.flatMap(group => [...group.items])
const destinations = [
  ...navigationItems.flatMap<NavigationLink>(item => 'items' in item ? item.items : [item]),
  { id: 'reader', title: 'Reader diagnostics', icon: Usb },
] as const
type ScheduleEditPage = `schedules/${number}/edit`
type AttendeeEditPage = `attendees/${number}/edit`
type OjtWeeklyDetailPage = `reports/ojt-weekly/${string}`
export type Page = typeof destinations[number]['id'] | 'schedules/new' | ScheduleEditPage | 'attendees/new' | AttendeeEditPage | OjtWeeklyDetailPage
type Theme = 'dark' | 'light'
const themeKey = 'ncis-ams-theme'
export const legacyReportsHash = '#/reports'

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

export function isOjtWeeklyDetailPage(page: string): page is OjtWeeklyDetailPage {
  return /^reports\/ojt-weekly\/\d{4}-\d{2}-\d{2}$/.test(page)
}

export function pageFromLocation(): Page {
  const page = window.location.hash.slice(2)
  if (window.location.hash === legacyReportsHash) return 'reports/ojt-weekly'
  if (isLiveAttendanceHash(window.location.hash)) return 'attendance'
  if (pageHref('schedules/new') === window.location.hash) return 'schedules/new'
  if (pageHref('attendees/new') === window.location.hash) return 'attendees/new'
  if ((isScheduleEditPage(page) || isAttendeeEditPage(page) || isOjtWeeklyDetailPage(page)) &&
      pageHref(page) === window.location.hash) return page
  return destinations.find(item => pageHref(item.id) === window.location.hash)?.id ?? 'dashboard'
}

export function pageTitle(page: Page) {
  if (page === 'schedules/new') return 'Add Schedule'
  if (isScheduleEditPage(page)) return 'Edit Schedule'
  if (page === 'attendees/new') return 'Add Attendee'
  if (isAttendeeEditPage(page)) return 'Edit Attendee'
  if (page === 'reports/ojt-weekly') return 'OJT Weekly Reports'
  if (isOjtWeeklyDetailPage(page)) return 'OJT Weekly Report'
  return destinations.find(item => item.id === page)!.title
}

export function PageBanner({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return <div className="page-banner">
    <div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
    {action}
  </div>
}

export function DesktopLayout({ page, navigate, hasReader, busy, logout, clockOffset, children }: {
  page: Page
  navigate: (page: Page) => Promise<boolean>
  hasReader: boolean
  busy: boolean
  logout: () => void
  clockOffset: number | null
  children: ReactNode
}) {
  const [theme, setTheme] = useState(readTheme)
  const reportActive = page.startsWith('reports/')
  const [reportsOpen, setReportsOpen] = useState(reportActive)
  const today = useApplicationTime(null, 30_000)
  const drawer = useRef<HTMLDialogElement>(null)
  const narrowNavigation = useRef<HTMLButtonElement>(null)
  const main = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem(themeKey, theme)
  }, [theme])

  useLayoutEffect(() => {
    if (reportActive) setReportsOpen(true)
  }, [page, reportActive])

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

  function navigationLink({ id, title, icon: Icon }: NavigationLink, inDrawer: boolean) {
    return <a key={id} className="nav-item" href={pageHref(id)} title={title}
      aria-current={page === id ? 'page' : page.startsWith(`${id}/`) ? 'location' : undefined}
      aria-disabled={busy || undefined}
      onClick={event => void follow(event, id, inDrawer)}>
      <Icon aria-hidden /><span>{title}</span>
    </a>
  }

  function navigation(inDrawer: boolean) {
    const submenuId = inDrawer ? 'drawer-reports-menu' : 'sidebar-reports-menu'
    return <nav className="navigation" aria-label="Workspace">
      {groups.map(group => <div className="nav-group" key={group.title}>
        <p className="nav-group-label">{group.title}</p>
        {group.items.map(item => 'items' in item ? <Fragment key={item.title}>
          <Button variant="ghost" className="nav-item nav-trigger" title={item.title}
            aria-expanded={reportsOpen} aria-controls={submenuId} data-active={reportActive || undefined}
            onClick={() => setReportsOpen(open => !open)}>
            <item.icon aria-hidden /><span>{item.title}</span><ChevronRight className="nav-chevron" aria-hidden />
          </Button>
          <ul className="nav-submenu" id={submenuId} hidden={!reportsOpen}>
            {item.items.map(child => <li key={child.id}>{navigationLink(child, inDrawer)}</li>)}
          </ul>
        </Fragment> : navigationLink(item, inDrawer))}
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
          {clockOffset !== null ? <DeveloperClock offsetMs={clockOffset} /> : <span className="date"><CalendarDays size={16} aria-hidden />
            {today.toLocaleDateString('en-PH', { timeZone: attendanceTimeZone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
          </span>}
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
