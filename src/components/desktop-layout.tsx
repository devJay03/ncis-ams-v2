import { Fragment, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import {
  CalendarClock, CalendarDays, ChartNoAxesColumn, ChevronRight, DatabaseBackup, LayoutDashboard,
  ListChecks, LogOut, Moon, PanelLeftClose, PanelLeftOpen, ScanLine, Settings, Sun, Usb, Users,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import logo from '@/assets/ncis-ams.png'
import { ScrollControls } from '@/components/scroll-controls'
import { attendanceTimeZone } from '../../shared/attendance-time'
import { isLiveAttendanceHash } from '../../shared/attendance'
import { DeveloperClock, useApplicationTime } from '@/components/developer-clock'

const reportsMenu = { title: 'Reports', icon: ChartNoAxesColumn, items: [
  { id: 'reports/ojt-weekly', title: 'OJT Report' },
  { id: 'reports/faculty-staff', title: 'Faculty & Staff Report' },
] } as const

const groups = [
  { title: 'Overview', items: [{ id: 'dashboard', title: 'Dashboard', icon: LayoutDashboard }] },
  { title: 'Directory', items: [
    { id: 'attendees', title: 'Attendees', icon: Users },
    { id: 'schedules', title: 'Schedules', icon: CalendarClock },
  ] },
  { title: 'Attendance', items: [
    { id: 'holiday-events', title: 'Holiday & Events', icon: CalendarDays },
    reportsMenu,
  ] },
  { title: 'System', items: [
    { id: 'backups', title: 'Backups', icon: DatabaseBackup },
    { id: 'logs', title: 'Logs', icon: ListChecks },
    { id: 'settings', title: 'Settings', icon: Settings },
  ] },
] as const

type NavigationItem = typeof groups[number]['items'][number]
type NavigationLink = Extract<NavigationItem, { id: string }> | typeof reportsMenu.items[number]
const navigationItems: NavigationItem[] = groups.flatMap(group => [...group.items])
const destinations = [
  ...navigationItems.flatMap<NavigationLink>(item => 'items' in item ? item.items : [item]),
  { id: 'attendance', title: 'Attendance', icon: ScanLine },
  { id: 'reader', title: 'Reader diagnostics', icon: Usb },
] as const
type ScheduleEditPage = `schedules/${number}/edit`
type AttendeeRecordsPage = `attendees/${number}/records`
type WeeklyDetailPage = `reports/ojt-weekly/${string}`
type CutoffDetailPage = `reports/faculty-staff/${string}`
export type Page = typeof destinations[number]['id'] | 'schedules/new' | ScheduleEditPage | AttendeeRecordsPage | WeeklyDetailPage | CutoffDetailPage
type Theme = 'dark' | 'light'
const themeKey = 'ncis-ams-theme'
const sidebarKey = 'ncis-ams-sidebar'

export function readTheme(): Theme {
  return localStorage.getItem(themeKey) === 'light' ? 'light' : 'dark'
}

export function pageHref(page: Page) {
  return page === 'dashboard' ? '#/' : `#/${page}`
}

export function isScheduleEditPage(page: string): page is ScheduleEditPage {
  return /^schedules\/[1-9]\d*\/edit$/.test(page)
}

export function isAttendeeRecordsPage(page: string): page is AttendeeRecordsPage {
  return /^attendees\/[1-9]\d*\/records$/.test(page)
}

export function isWeeklyDetailPage(page: string): page is WeeklyDetailPage {
  return /^reports\/ojt-weekly\/\d{4}-\d{2}-\d{2}$/.test(page)
}

export function isCutoffDetailPage(page: string): page is CutoffDetailPage {
  return /^reports\/faculty-staff\/\d{4}-\d{2}-\d{2}$/.test(page)
}

export function legacyReportDestination(hash: string): Page | undefined {
  if (hash === '#/reports') return 'reports/ojt-weekly'
  if (/^#\/reports\/(faculty|staff)(\/\d{4}-\d{2}-\d{2})?$/.test(hash)) return 'reports/faculty-staff'
}

export function pageFromLocation(): Page {
  const page = window.location.hash.slice(2)
  const legacy = legacyReportDestination(window.location.hash)
  if (legacy) return legacy
  if (isLiveAttendanceHash(window.location.hash)) return 'attendance'
  if (pageHref('schedules/new') === window.location.hash) return 'schedules/new'
  if ((isScheduleEditPage(page) || isAttendeeRecordsPage(page) || isWeeklyDetailPage(page) || isCutoffDetailPage(page)) &&
      pageHref(page) === window.location.hash) return page
  return destinations.find(item => pageHref(item.id) === window.location.hash)?.id ?? 'dashboard'
}

export function pageTitle(page: Page) {
  if (page === 'schedules/new') return 'Add Schedule'
  if (isScheduleEditPage(page)) return 'Edit Schedule'
  if (isAttendeeRecordsPage(page)) return 'Attendance History'
  if (page === 'reports/ojt-weekly') return 'OJT Weekly Reports'
  if (isWeeklyDetailPage(page)) return 'OJT Weekly Report'
  if (isCutoffDetailPage(page)) return 'Faculty & Staff Cutoff Report'
  return destinations.find(item => item.id === page)!.title
}

export function PageBanner({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return <div className="page-banner">
    <div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
    {action}
  </div>
}

export function DesktopLayout({ page, navigate, hasReader, busy, logout, clockOffset, theme, toggleTheme, children }: {
  page: Page
  navigate: (page: Page) => Promise<boolean>
  hasReader: boolean
  busy: boolean
  logout: () => void
  clockOffset: number | null
  theme: Theme
  toggleTheme: () => void
  children: ReactNode
}) {
  const [sidebarExpanded, setSidebarExpanded] = useState(() => {
    const saved = localStorage.getItem(sidebarKey)
    return saved === null ? window.matchMedia('(min-width: 761px)').matches : saved === 'expanded'
  })
  const reportActive = page.startsWith('reports/')
  const [reportsOpen, setReportsOpen] = useState(reportActive)
  const today = useApplicationTime(null, 30_000)
  const navigationToggle = useRef<HTMLButtonElement>(null)
  const main = useRef<HTMLElement>(null)
  useLayoutEffect(() => { main.current?.scrollTo({ top: 0 }) }, [page])
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem(themeKey, theme)
  }, [theme])

  useLayoutEffect(() => {
    if (reportActive) setReportsOpen(true)
  }, [page, reportActive])

  function toggleSidebar() {
    const expanded = !sidebarExpanded
    localStorage.setItem(sidebarKey, expanded ? 'expanded' : 'collapsed')
    setSidebarExpanded(expanded)
  }

  async function follow(event: MouseEvent<HTMLAnchorElement>, next: Page) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (busy || !await navigate(next)) return
    main.current?.focus()
  }

  function navigationLink(item: NavigationLink) {
    const { id, title } = item
    const Icon = 'icon' in item ? item.icon : null
    return <a key={id} className="nav-item" href={pageHref(id)} title={title}
      aria-current={page === id ? 'page' : page.startsWith(`${id}/`) ? 'location' : undefined}
      aria-disabled={busy || undefined}
      onClick={event => void follow(event, id)}>
      {Icon && <Icon aria-hidden />}<span>{title}</span>
    </a>
  }

  function navigation() {
    return <nav className="navigation" aria-label="Workspace" tabIndex={0}>
      {groups.map(group => <div className="nav-group" key={group.title}>
        <p className="nav-group-label">{group.title}</p>
        {group.items.map(item => 'items' in item ? <Fragment key={item.title}>
          <Button variant="ghost" className="nav-item nav-trigger" title={item.title}
            aria-expanded={reportsOpen} aria-controls="sidebar-reports-menu" data-active={reportActive || undefined}
            onClick={() => setReportsOpen(open => !open)}>
            <item.icon aria-hidden /><span>{item.title}</span><ChevronRight className="nav-chevron" aria-hidden />
          </Button>
          <ul className="nav-submenu" id="sidebar-reports-menu" hidden={!reportsOpen}>
            {item.items.map(child => <li key={child.id}>{navigationLink(child)}</li>)}
          </ul>
        </Fragment> : navigationLink(item))}
      </div>)}
    </nav>
  }

  const sidebarToggleLabel = sidebarExpanded ? 'Collapse sidebar' : 'Expand sidebar'
  return <div className="shell" data-sidebar-expanded={sidebarExpanded}>
    <button className="skip-link" onClick={() => main.current?.focus()}>Skip to content</button>
    <aside id="workspace-sidebar" className="sidebar" hidden={!sidebarExpanded}>
      <div className="brand" onDoubleClick={() => { toggleSidebar(); navigationToggle.current?.focus() }}>
        <img className="brand-mark" src={logo} alt="" />
        <span className="brand-copy"><strong>NCIS-AMS</strong><small>Attendance Management System</small></span>
      </div>
      {navigation()}
      <footer className="sidebar-footer">
        <Button variant="destructive" className="sidebar-logout" disabled={busy} onClick={logout}>
          <LogOut aria-hidden /> <span>Log out</span>
        </Button>
      </footer>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <div className="header-location">
          <Button ref={navigationToggle} className="icon-button" variant="ghost"
            aria-label={sidebarToggleLabel} title={sidebarToggleLabel} aria-expanded={sidebarExpanded}
            aria-controls="workspace-sidebar" onClick={toggleSidebar}>
            {sidebarExpanded ? <PanelLeftClose aria-hidden /> : <PanelLeftOpen aria-hidden />}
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
            disabled={busy} onClick={toggleTheme}>
            {theme === 'dark' ? <Sun aria-hidden /> : <Moon aria-hidden />}
          </Button>
          <Button disabled={busy} onClick={() => void navigate('attendance')}>
            <ScanLine aria-hidden /> Attendance
          </Button>
        </div>
      </header>
      <div className="scroll-controls-frame">
        <main ref={main} className="content" tabIndex={0}>{children}</main>
        <ScrollControls target={main} />
      </div>
    </div>
  </div>
}
