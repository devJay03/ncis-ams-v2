import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { ChevronDown, DatabaseBackup, Download, FlaskConical, LockKeyhole, Search, Upload } from 'lucide-react'
import { attendanceClock } from '../shared/attendance-time'
import { passwordChangeError, passwordRequirements, type BackupSelection } from '../shared/settings'
import { PageBanner } from '@/components/desktop-layout'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import type { PageProps } from './app'

type SettingsProps = PageProps & { onRestoreSignOut: () => void }

const sections = [
  { title: 'Database Backup & Restore', description: 'Download a SQL backup or restore a saved snapshot.',
    keywords: 'backup recovery export import database SQL archived records', icon: DatabaseBackup, content: BackupSettings },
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
    <PageBanner title="Settings" subtitle="Manage database backups, Developer Mode, and your account." />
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

function Confirmation({ title, children, action, busy, close, confirm }: {
  title: string; children: ReactNode; action: string; busy: boolean; close: () => void; confirm: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return <dialog ref={dialog} className="settings-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <h2 id={titleId}>{title}</h2>
    <p className="subtle">{children}</p>
    <div className="settings-actions">
      <Button variant="outline" autoFocus disabled={busy} onClick={close}>Cancel</Button>
      <Button variant="destructive" disabled={busy} onClick={confirm}>{busy ? 'Working…' : action}</Button>
    </div>
  </dialog>
}

function BackupSettings({ api, run, busy, state, onRestoreSignOut }: SettingsProps) {
  const [selection, setSelection] = useState<BackupSelection | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [downloaded, setDownloaded] = useState('')
  const [operation, setOperation] = useState<'download' | 'select' | null>(null)
  const developerMode = state.clock.unlocked

  useEffect(() => {
    if (developerMode) {
      setSelection(null)
      setConfirming(false)
    }
  }, [developerMode])

  async function download() {
    setDownloaded('')
    setOperation('download')
    await run(async () => setDownloaded(await api.downloadSqlBackup() ?? ''), undefined, { refresh: false })
    setOperation(null)
  }

  async function select() {
    setSelection(null)
    setOperation('select')
    await run(async () => {
      const file = await api.selectSqlBackup()
      setSelection(file)
      setConfirming(file !== null)
    }, undefined, { refresh: false })
    setOperation(null)
  }

  async function restore() {
    if (!selection) return
    await run(async () => {
      const result = await api.restoreSqlBackup(selection.token)
      if (!result.authenticated) onRestoreSignOut()
    }, 'Database restored. A recovery backup was saved in the app data folder.', { refresh: false })
    setConfirming(false)
    setSelection(null)
    setDownloaded('')
  }

  return <div className="settings-backup grid gap-3">
    <p className="subtle max-w-[400px]">SQL backups contain attendance records, personal data, and password hashes. Store them securely.</p>
    <div className="flex flex-row flex-nowrap items-center gap-3">
      <Button className="w-auto shrink-0" disabled={busy} onClick={() => void download()}><Download aria-hidden />
        {operation === 'download' ? 'Saving backup…' : 'Download SQL Backup'}
      </Button>
      <Button className="w-auto shrink-0" variant="outline" disabled={busy || developerMode} onClick={() => void select()}><Upload aria-hidden />
        {operation === 'select' ? 'Selecting and validating…' : 'Restore SQL Backup'}
      </Button>
    </div>
    {developerMode && <p className="subtle">Disable Developer Mode to restore a backup.</p>}
    {downloaded && <p className="subtle" role="status">Saved <strong>{downloaded}</strong>.</p>}
    {selection && !developerMode && <div className="settings-actions">
      <p className="subtle">Selected backup <strong>{selection.filename}</strong></p>
      <Button variant="ghost" disabled={busy} onClick={() => setConfirming(true)}>Review restore</Button>
    </div>}
    {confirming && selection && <Confirmation title="Restore database backup?" action="Replace database" busy={busy}
      close={() => setConfirming(false)} confirm={() => void restore()}>
      Restoring <strong>{selection.filename}</strong> replaces current data with the saved snapshot.
      The app will save a recovery backup first. If the snapshot uses different credentials, sign in with those credentials.
    </Confirmation>}
  </div>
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
  const [value, setValue] = useState(() => attendanceClock(new Date(Date.now() + (state.clock.offsetMs ?? 0))))
  const [cleanup, setCleanup] = useState<'reset' | 'disable' | null>(null)

  async function reset() {
    await run(api.resetClock, 'Developer Mode disabled. Test attendance was cleared and the real clock was restored.')
    setCleanup(null)
  }

  return <form className="settings-form" onSubmit={event => {
    event.preventDefault()
    const time = value.time.length === 5 ? `${value.time}:00` : value.time
    void run(() => api.applyClock({ date: value.date, time }), 'Simulated clock applied.')
  }}>
    <p className="subtle">Time runs from the selected date and time in Asia/Manila. Attendance scanned while the simulation is active is saved as test data.</p>
    <div className="settings-fields">
      <SettingField label="Simulated date" type="date" min="0001-01-01" max="9999-12-31" required disabled={busy} value={value.date}
        onChange={event => setValue({ ...value, date: event.target.value })} />
      <SettingField label="Simulated time" type="time" step={1} required disabled={busy} value={value.time}
        onChange={event => setValue({ ...value, time: event.target.value })} />
    </div>
    <div className="settings-actions">
      <Button type="submit" disabled={busy}>{busy ? 'Please wait…' : 'Apply simulated time'}</Button>
      <Button variant="outline" disabled={busy} onClick={() => setCleanup('reset')}>
        Reset to Current Time
      </Button>
      <Button variant="outline" disabled={busy} onClick={() => setCleanup('disable')}>Disable Developer Mode</Button>
    </div>
    {cleanup && <Confirmation title={cleanup === 'reset' ? 'Reset to current time?' : 'Disable Developer Mode?'}
      action="Delete test attendance" busy={busy} close={() => setCleanup(null)} confirm={() => void reset()}>
      This permanently deletes all Developer Mode attendance records, disables Developer Mode, and restores the real application clock.
    </Confirmation>}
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
