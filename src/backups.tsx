import { useRef, useState } from 'react'
import { DatabaseBackup, Download, Trash2 } from 'lucide-react'
import { attendancePage } from '../shared/attendance-table'
import { attendanceTimeZone } from '../shared/attendance-time'
import type { BackupOperation } from '../shared/settings'
import { DatabaseConfirmation } from '@/components/database-confirmation'
import { PageBanner } from '@/components/desktop-layout'
import { EmptyState } from '@/components/empty-state'
import { TablePagination } from '@/components/table-pagination'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useDatabaseManagement } from '@/lib/use-database-management'
import type { PageProps } from './app'

const operations: Record<BackupOperation, string> = {
  manual: 'Manual backup', 'attendance-reset': 'Attendance reset', 'database-reset': 'Database reset',
  restore: 'SQLite restore', 'sql-import': 'SQL import', 'developer-reset': 'Developer Mode reset',
}
const backupDate = new Intl.DateTimeFormat('en-PH', {
  timeZone: attendanceTimeZone, dateStyle: 'medium', timeStyle: 'short',
})
const backupIdSuffix = /_[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?=\.sqlite3$)/i
const displayFilename = (filename: string) => filename.replace(backupIdSuffix, '')

export function BackupsPage({ api, busy, run }: Pick<PageProps, 'api' | 'busy' | 'run'>) {
  const { management, loadError, reload } = useDatabaseManagement(api)
  const [page, setPage] = useState(0)
  const [downloaded, setDownloaded] = useState('')
  const [pendingDelete, setPendingDelete] = useState<{ filename: string; trigger: HTMLButtonElement } | null>(null)
  const createButton = useRef<HTMLButtonElement>(null)
  const tableRegion = useRef<HTMLDivElement>(null)
  const backups = management?.backups ?? []
  const error = loadError || management?.folderError
  const selection = attendancePage(backups, page, 10)

  async function create() {
    await run(async () => {
      await api.createDatabaseBackup()
      await reload()
      setPage(0)
    }, 'SQLite backup saved.', { refresh: false })
  }

  async function remove(password: string) {
    if (!pendingDelete) return
    let failure: unknown
    const deleted = await run(async () => {
      try {
        await api.deleteDatabaseBackup({ filename: pendingDelete.filename, password })
      } catch (error) {
        failure = error
        throw error
      }
      await reload()
    }, 'Backup deleted.', { refresh: false })
    if (failure) throw failure
    if (deleted) setPendingDelete(null)
  }

  return <>
    <PageBanner title="Backups" subtitle="Create and download database backups. History dates are in Manila time." />
    <Card aria-label="Backup history">
      <div className="table-toolbar directory-toolbar">
        <div className="min-w-0">
          <h2>Backup History</h2>
          {management && <p>{management.folder}</p>}
        </div>
        <div className="directory-toolbar-actions">
          <Button disabled={busy || !management || Boolean(error)} ref={createButton} onClick={() => void create()}>
            <DatabaseBackup aria-hidden /> Create Backup
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void run(async () => {
            const filename = await api.downloadSqlBackup()
            if (filename) setDownloaded(filename)
          }, undefined, { refresh: false })}><Download aria-hidden /> Download SQL Backup</Button>
        </div>
      </div>
      {downloaded && <p className="backup-status subtle" role="status">Saved {downloaded}.</p>}
      {error ? <div className="backup-status settings-actions">
        <p className="settings-error" role="alert">{error}</p>
        <Button variant="outline" disabled={busy} onClick={() => void run(() => reload(), undefined, { refresh: false })}>Retry</Button>
      </div> : !management ? <p className="backup-status subtle" role="status">Loading backups…</p>
        : selection.rows.length ? <div className="table-scroll" ref={tableRegion} role="region" aria-label="Backup files" tabIndex={0}>
          <table className="backup-table">
            <thead><tr>
              <th scope="col">Filename</th><th scope="col">Date</th><th scope="col">Operation</th>
              <th scope="col" className="right">Actions</th>
            </tr></thead>
            <tbody>{selection.rows.map(backup => {
              const filename = displayFilename(backup.filename)
              return <tr key={backup.filename}>
                <td><span title={backup.filename}>{filename}</span></td>
                <td><time dateTime={backup.date}>{backupDate.format(new Date(backup.date))}</time></td>
                <td>{operations[backup.operation]}</td>
                <td><div className="row-actions">
                  <Button variant="outline" disabled={busy} aria-label={`Download ${filename}`} onClick={() => void run(async () => {
                    if (await api.downloadDatabaseBackup(backup.filename)) setDownloaded(filename)
                  }, undefined, { refresh: false })}><Download aria-hidden /> Download</Button>
                  <Button variant="destructive" disabled={busy} aria-label={`Delete ${filename}`}
                    onClick={event => setPendingDelete({ filename: backup.filename, trigger: event.currentTarget })}>
                    <Trash2 aria-hidden /> Delete
                  </Button>
                </div></td>
              </tr>
            })}</tbody>
          </table>
        </div> : <EmptyState icon={<DatabaseBackup size={22} aria-hidden />} title="No SQLite backups"
          description="Create a backup to save a snapshot in the configured folder." />}
      <TablePagination page={selection.page + 1} pageCount={selection.pageCount} total={backups.length}
        label="backups" onPage={next => setPage(next - 1)} />
    </Card>
    {pendingDelete && <DatabaseConfirmation title="Delete this backup?" action="Delete Backup"
      description={`This permanently deletes ${displayFilename(pendingDelete.filename)} from the current backup folder.`}
      busy={busy} close={() => setPendingDelete(null)} confirm={remove}
      restoreFocus={() => {
        if (pendingDelete.trigger.isConnected) pendingDelete.trigger.focus()
        else (tableRegion.current ?? createButton.current)?.focus()
      }} />}
  </>
}
