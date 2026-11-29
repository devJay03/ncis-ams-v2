import { useEffect, useId, useRef, useState, type ComponentProps } from 'react'
import { ChevronDown, Clock, DatabaseBackup, FileText, FlaskConical, LockKeyhole, Monitor, Power, RotateCcw, Search } from 'lucide-react'
import { attendanceClock } from '../shared/attendance-time'
import { passwordChangeError, passwordRequirements, windowPresets,
  type DisplaySettings, type ReportGenerationSettings, type WindowMode } from '../shared/settings'
import { PageBanner } from '@/components/desktop-layout'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { TimePicker } from '@/components/ui/time-picker'
import { DatabaseConfirmation } from '@/components/database-confirmation'
import { DatabaseSettings } from './database-settings'
import type { PageProps } from './app'

type SettingsProps = PageProps & { onRestoreSignOut: () => void }

const sections = [
  { title: 'Database Management', description: 'Set the backup folder, restore a backup, or reset records.',
    keywords: 'backup location folder recovery restore import database SQL attendance records reset system logs', icon: DatabaseBackup, content: DatabaseSettings },
  { title: 'Display Settings', description: 'Select the desktop window size or use fullscreen.',
    keywords: 'window resolution monitor size fullscreen display', icon: Monitor, content: DisplaySection },
  { title: 'Report Generation', description: 'Set the earliest attendance date for each report type.',
    keywords: 'OJT faculty staff cutoff weekly PDF download start date', icon: FileText, content: ReportGenerationSection },
  { title: 'Developer Mode', description: 'Simulate Manila time and test attendance calculations.',
    keywords: 'clock date time simulation rfid reset unlock', icon: FlaskConical, content: DeveloperSettings },
  { title: 'Password & Authentication', description: 'Change the administrator login password.',
    keywords: 'security credentials sign in password', icon: LockKeyhole, content: PasswordSettings },
]

export function SettingsPage(props: SettingsProps) {
  const [search, setSearch] = useState('')
  const terms = search.trim().toLowerCase().split(/\s+/)
  const matches = sections.filter(section => {
    const text = `${section.title} ${section.description} ${section.keywords}`.toLowerCase()
    return terms.every(term => text.includes(term))
  })
  return <>
    <PageBanner title="Settings" subtitle="Manage the database, display, reports, Developer Mode, and your account." />
    <label className="search-box settings-search">
      <Search size={16} aria-hidden />
      <Input type="search" placeholder="Search settings" aria-label="Search settings"
        value={search} onChange={event => setSearch(event.target.value)} />
    </label>
    <Card className="settings-sections" aria-label="Settings sections">
      {sections.map(section => <details key={section.title} hidden={!matches.includes(section)}>
        <summary>
          <span className="settings-icon"><section.icon size={19} aria-hidden /></span>
          <span className="settings-summary-copy"><strong>{section.title}</strong><small>{section.description}</small></span>
          <ChevronDown className="settings-chevron" size={18} aria-hidden />
        </summary>
        <div className="settings-section"><section.content {...props} /></div>
      </details>)}
      {matches.length === 0 && <p className="settings-empty subtle" role="status">No settings match your search.</p>}
    </Card>
  </>
}

function SettingField({ label, ...input }: ComponentProps<typeof Input> & { label: string }) {
  return <label className="form-label">{label}<Input {...input} /></label>
}

function windowModeLabel(mode: WindowMode) {
  if (mode === 'fit') return 'Fit to screen'
  if (mode === 'fullscreen') return 'Fullscreen'
  return windowPresets[mode].join(' × ')
}

function DisplaySection({ api, run, busy }: PageProps) {
  const [display, setDisplay] = useState<DisplaySettings>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    const load = () => {
      void api.getDisplaySettings().then(value => {
        if (active) { setDisplay(value); setError('') }
      }).catch(cause => { if (active) setError(cause.message) })
    }
    load()
    const unsubscribe = api.onChange(load)
    return () => { active = false; unsubscribe() }
  }, [api])

  return <div className="settings-form">
    <label className="form-label" id="window-size-label">Window size</label>
    <Select value={display?.current ?? ''} disabled={busy || !display} onValueChange={value => {
      void run(async () => setDisplay(await api.setDisplaySettings(value as WindowMode)), 'Window size saved.', { refresh: false })
    }}>
      <SelectTrigger aria-labelledby="window-size-label"><SelectValue placeholder="Loading window sizes…" /></SelectTrigger>
      <SelectContent>{display?.options.map(mode =>
        <SelectItem key={mode} value={mode}>{windowModeLabel(mode)}</SelectItem>)}</SelectContent>
    </Select>
    {error && <p className="settings-error" role="alert">{error}</p>}
    {display?.options.includes('fit') && <p className="subtle">Fit to screen uses the available work area on smaller displays.</p>}
  </div>
}

function ReportGenerationSection({ api, run, busy }: PageProps) {
  const [dates, setDates] = useState<ReportGenerationSettings>()
  const [error, setError] = useState('')
  const helpId = useId()
  useEffect(() => {
    let active = true
    void api.getReportGenerationSettings().then(value => {
      if (active) setDates(value)
    }).catch(cause => {
      if (active) setError(cause.message)
    })
    return () => { active = false }
  }, [api])

  return <form className="settings-form" onSubmit={event => {
    event.preventDefault()
    if (dates && !busy) void run(async () => {
      setDates(await api.setReportGenerationSettings(dates))
    }, 'Report generation settings saved.', { refresh: false })
  }}>
    <div className="settings-fields">
      <SettingField label="OJT start date" type="date" min="0001-01-01" max="9999-12-31" aria-describedby={helpId}
        disabled={busy || !dates} value={dates?.ojtStartDate ?? ''}
        onChange={event => { if (dates) setDates({ ...dates, ojtStartDate: event.target.value || null }) }} />
      <SettingField label="Faculty & Staff start date" type="date" min="0001-01-01" max="9999-12-31" aria-describedby={helpId}
        disabled={busy || !dates} value={dates?.cutoffStartDate ?? ''}
        onChange={event => { if (dates) setDates({ ...dates, cutoffStartDate: event.target.value || null }) }} />
    </div>
    <p id={helpId} className="subtle">Leave a date blank to use the default report history.</p>
    {error && <p className="settings-error" role="alert">{error}</p>}
    <div className="settings-actions">
      <Button type="submit" disabled={busy || !dates}>Save report settings</Button>
    </div>
  </form>
}

function DeveloperSettings({ state, api, run, busy }: PageProps) {
  const [password, setPassword] = useState('')
  return state.clock.unlocked ? <ClockForm {...{ state, api, run, busy }} />
    : <form className="settings-form" onSubmit={async event => {
      event.preventDefault()
      const value = password
      setPassword('')
      await run(() => api.unlockDeveloper(value), 'Developer controls unlocked.')
    }}>
      <SettingField label="Developer password" type="password" autoComplete="off" value={password} required maxLength={1024}
        disabled={busy} onChange={event => setPassword(event.target.value)} />
      <div className="settings-actions"><Button type="submit" disabled={busy || !password}>
        {busy ? 'Please wait…' : 'Unlock Developer Mode'}
      </Button></div>
    </form>
}

function ClockForm({ state, api, run, busy }: PageProps) {
  const [initial] = useState(() => attendanceClock(new Date(Date.now() + (state.clock.offsetMs ?? 0))))
  const [cleanup, setCleanup] = useState<'reset' | 'disable' | null>(null)

  const cleanupTrigger = useRef<HTMLElement | null>(null)
  async function reset(password: string) {
    let failure: unknown
    const saved = await run(async () => {
      try { await api.resetClock(password) } catch (error) { failure = error; throw error }
    }, 'Developer Mode disabled. Test attendance was cleared and a recovery backup was saved.', { refresh: false })
    if (failure) throw failure
    if (saved) setCleanup(null)
  }

  return <form className="grid min-w-0 gap-3" onSubmit={event => {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const date = String(fields.get('date') ?? '')
    const time = String(fields.get('time') ?? '')
    if (date && time && !busy) void run(() => api.applyClock({ date, time }), 'Simulated clock applied.')
  }}>
    <p className="subtle max-w-[400px]">Time runs from the selected date and time in Asia/Manila. Attendance scanned while the simulation is active is saved as test data.</p>
    <div className="settings-fields max-w-[400px]">
      <SettingField label="Simulated date" name="date" type="date" min="0001-01-01" max="9999-12-31" required disabled={busy} defaultValue={initial.date} />
      <TimePicker label="Simulated time" name="time" defaultValue={initial.time} disabled={busy} showSeconds />
    </div>
    <div className="-m-1.5 flex flex-nowrap items-center gap-2.5 overflow-x-auto p-1.5 whitespace-nowrap">
      <Button type="submit" disabled={busy}><Clock aria-hidden />{busy ? 'Please wait…' : 'Apply simulated time'}</Button>
      <Button variant="warning" disabled={busy} onClick={event => { cleanupTrigger.current = event.currentTarget; setCleanup('reset') }}>
        <RotateCcw aria-hidden /> Reset to Current Time
      </Button>
      <Button variant="destructive" disabled={busy} onClick={event => { cleanupTrigger.current = event.currentTarget; setCleanup('disable') }}>
        <Power aria-hidden /> Disable Developer Mode
      </Button>
    </div>
    {cleanup && <DatabaseConfirmation title={cleanup === 'reset' ? 'Reset to current time?' : 'Disable Developer Mode?'}
      description="This clears Developer Mode attendance and calendar events, disables Developer Mode, and restores the real clock. A recovery backup is required."
      action="Delete test attendance" busy={busy} close={() => setCleanup(null)} confirm={reset}
      restoreFocus={() => cleanupTrigger.current?.focus()} />}
  </form>
}

const emptyPasswordChange = { currentPassword: '', newPassword: '', confirmation: '' }

function PasswordSettings({ api, run, busy }: PageProps) {
  const [values, setValues] = useState(emptyPasswordChange)
  const [error, setError] = useState('')
  const helpId = useId()
  const fields = [
    { key: 'currentPassword', label: 'Current password', autoComplete: 'current-password', maxLength: 1024 },
    { key: 'newPassword', label: 'New password', autoComplete: 'new-password', maxLength: 128, 'aria-describedby': helpId },
    { key: 'confirmation', label: 'Confirm new password', autoComplete: 'new-password', maxLength: 128 },
  ] as const
  return <form className="settings-form" onSubmit={async event => {
    event.preventDefault()
    const message = passwordChangeError(values)
    setError(message ?? '')
    if (message) return
    const saved = await run(() => api.changePassword(values), 'Password changed. Use your new password the next time you sign in.')
    if (saved) setValues(emptyPasswordChange)
  }}>
    {fields.map(({ key, ...field }) => <SettingField key={key} {...field} type="password" required disabled={busy}
      value={values[key]} onChange={event => { setValues({ ...values, [key]: event.target.value }); setError('') }} />)}
    <p id={helpId} className="subtle">{passwordRequirements}</p>
    {error && <p className="settings-error" role="alert">{error}</p>}
    <div className="settings-actions">
      <Button type="submit" disabled={busy}>{busy ? 'Please wait…' : 'Change password'}</Button>
    </div>
  </form>
}
