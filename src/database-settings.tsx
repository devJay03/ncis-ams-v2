import { useRef, useState } from 'react'
import { FolderOpen, Upload } from 'lucide-react'
import type { BackupSelection } from '../shared/settings'
import { Button } from '@/components/ui/button'
import { DatabaseConfirmation } from '@/components/database-confirmation'
import { useDatabaseManagement } from '@/lib/use-database-management'
import type { PageProps } from './app'

type Pending = { kind: 'attendance' | 'database' | 'logs' } |
  { kind: 'restore'; selection: BackupSelection }

export function DatabaseSettings({ api, busy, run, state, onRestoreSignOut }: PageProps & { onRestoreSignOut: () => void }) {
  const { management, loadError, reload } = useDatabaseManagement(api)
  const [pending, setPending] = useState<Pending | null>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const developerMode = state.clock.unlocked

  async function action<T>(work: () => Promise<T>, message?: string) {
    await run(async () => {
      await work()
      await reload()
    }, message, { refresh: false })
  }

  async function select(button: HTMLElement) {
    await run(async () => {
      const selection = await api.selectDatabaseBackup({})
      if (selection) review(button, { kind: 'restore', selection })
    }, undefined, { refresh: false })
  }

  function review(button: HTMLElement, operation: Pending) {
    trigger.current = button
    setPending(operation)
  }

  function close() {
    setPending(null)
  }

  function cancel() {
    if (pending?.kind === 'restore') void api.discardDatabaseBackup(pending.selection.token).catch(() => {})
    close()
  }

  async function confirm(password: string, confirmation: string) {
    if (!pending) return
    const { kind } = pending
    let failure: unknown
    let signOut = false
    const completed = await run(async () => {
      try {
        if (kind === 'restore') {
          const result = await api.restoreDatabaseBackup({ token: pending.selection.token, password })
          signOut = !result.authenticated
        } else if (kind === 'logs') await api.resetSystemLogs({ password, confirmation })
        else await api.resetDatabase({ kind, password, confirmation })
      } catch (error) {
        failure = error
        throw error
      }
    }, kind === 'restore' ? 'Database restored. A recovery backup was saved.'
      : kind === 'attendance' ? 'Attendance and report records cleared. A recovery backup was saved.'
        : kind === 'logs' ? 'System logs reset.' : 'Database reset. A recovery backup was saved.', { refresh: false })
    if (!completed) {
      if (kind !== 'logs') await reload()
      if (failure) throw failure
      return
    }
    close()
    if (signOut) onRestoreSignOut()
    else if (kind !== 'logs') await reload()
  }

  const folderError = management?.folderError
  const usable = Boolean(management && !folderError)
  return <div className="settings-backup grid gap-4">
    {loadError && <div className="settings-actions">
      <p className="settings-error" role="alert">{loadError}</p>
      <Button variant="outline" disabled={busy} onClick={() => void reload()}>Retry</Button>
    </div>}
    <div className="grid gap-2">
      <h2 className="settings-subtitle">Backup Location</h2>
      {management && <p className="subtle">{management.folder}</p>}
      {folderError && <p className="settings-error" role="alert">{folderError}</p>}
      <div className="settings-actions">
        <Button variant="outline" disabled={busy} onClick={() => void action(api.chooseBackupFolder)}>Choose Folder</Button>
        <Button variant="outline" disabled={busy || !management || management.defaultFolder}
          onClick={() => void action(api.resetBackupFolder, 'Default backup folder restored.')}>Use Default Folder</Button>
        <Button variant="ghost" disabled={busy || !usable}
          onClick={() => void run(api.openBackupFolder, undefined, { refresh: false })}><FolderOpen aria-hidden /> Open Backup Folder</Button>
      </div>
    </div>
    <div className="grid gap-2">
      <h2 className="settings-subtitle">Restore Database</h2>
      <p className="subtle">{developerMode
        ? 'Disable Developer Mode before restoring a backup.'
        : 'Select a SQLite or NCIS-AMS SQL backup to restore. The app saves a verified recovery backup first.'}</p>
      <div className="settings-actions">
        <Button variant="outline" disabled={busy || !usable || developerMode} onClick={event => void select(event.currentTarget)}>
          <Upload aria-hidden /> Restore from File
        </Button>
      </div>
    </div>
    <div className="grid gap-2">
      <h2 className="settings-subtitle">Reset Data</h2>
      <p className="subtle">Attendance and database resets require a verified recovery backup.</p>
      <div className="settings-actions">
        <Button variant="destructive" disabled={busy || !usable} onClick={event => review(event.currentTarget, { kind: 'attendance' })}>
          Reset Attendance Records
        </Button>
        <Button variant="destructive" disabled={busy || !usable} onClick={event => review(event.currentTarget, { kind: 'database' })}>
          Reset Database
        </Button>
        <Button variant="destructive" disabled={busy} onClick={event => review(event.currentTarget, { kind: 'logs' })}>
          Reset System Logs
        </Button>
      </div>
    </div>
    {pending && <DatabaseConfirmation {...confirmationDetails(pending)} busy={busy} close={cancel} confirm={confirm}
      restoreFocus={() => trigger.current?.focus()} />}
  </div>

  function confirmationDetails(operation: Pending) {
    switch (operation.kind) {
      case 'attendance': return { title: 'Reset attendance records?', action: 'Reset Attendance Records', requireReset: true,
        description: 'This clears attendance history, associated image records, and issued reports. Attendees, schedules, holidays, accounts, and settings are retained.' }
      case 'database': return { title: 'Reset the database?', action: 'Reset Database', requireReset: true,
        description: 'This clears attendees, cards, schedules, holidays, attendance, issued reports, and operational settings. Your current administrator account, backup files, and desktop preferences are retained.' }
      case 'logs': return { title: 'Reset system logs?', action: 'Reset System Logs', requireReset: true, developerPassword: true,
        description: 'All existing system logs will be permanently deleted and cannot be recovered through the application.' }
      case 'restore': return { title: 'Restore this backup?', action: 'Restore Database',
        description: `Restoring ${operation.selection.filename} replaces current operational data with its contents. ${operation.selection.complete ? 'Issued reports are restored from the snapshot.' : 'Existing issued reports are retained and combined with the backup.'} You may need to sign in with credentials from the backup.` }
    }
  }
}
