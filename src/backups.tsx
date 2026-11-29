import { useRef, useState } from 'react'
import { DatabaseBackup, Download, Search, Trash2 } from 'lucide-react'
import { attendanceTimeZone } from '../shared/attendance-time'
import type { BackupOperation } from '../shared/settings'
import { DatabaseConfirmation } from '@/components/database-confirmation'
import { PageBanner } from '@/components/desktop-layout'
import { EmptyState } from '@/components/empty-state'
import { TablePagination } from '@/components/table-pagination'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { useSortedTablePage } from '@/lib/use-table-pagination'
import { TableSortHeader } from '@/components/table-sort-header'
import { TablePageSizeSelect } from '@/components/table-page-size-select'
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
  const [query, setQuery] = useState('')
  const [downloaded, setDownloaded] = useState('')
  const [pendingDelete, setPendingDelete] = useState<{ filename: string; trigger: HTMLButtonElement } | null>(null)
  const createButton = useRef<HTMLButtonElement>(null)
  const tableRegion = useRef<HTMLDivElement>(null)
  const search = query.trim().toLocaleLowerCase()
  const backups = management?.backups.filter(({ filename }) =>
    [displayFilename(filename), filename].some(name => name.toLocaleLowerCase().includes(search))) ?? []
  const error = loadError || management?.folderError
  const { rows, sizeSelect, resetPage, pagination, sortHeader } = useSortedTablePage(backups, {
    filename: backup => displayFilename(backup.filename),
    date: backup => Date.parse(backup.date),
    operation: backup => operations[backup.operation],
  }, { field: 'date', direction: 'descending' })

  async function create() {
    await run(async () => {
      await api.createDatabaseBackup()
      await reload()
      resetPage()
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
      <div className="table-toolbar directory-toolbar paged-table-toolbar backup-toolbar"
        role="region" aria-label="Backup filters and actions" tabIndex={0}>
        <TablePageSizeSelect {...sizeSelect} />
        <label className="search-box"><Search size={17} aria-hidden />
          <Input type="search" aria-label="Search backup filenames" placeholder="Search backup filenames" value={query}
            onChange={event => { setQuery(event.target.value); resetPage() }} />
        </label>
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
        : rows.length ? <div className="table-scroll" ref={tableRegion} role="region" aria-label="Backup files" tabIndex={0}>
          <table className="backup-table">
            <thead><tr>
              <TableSortHeader {...sortHeader('filename', 'Filename')} />
              <TableSortHeader {...sortHeader('date', 'Date')} />
              <TableSortHeader {...sortHeader('operation', 'Operation')} />
              <th scope="col" className="right">Actions</th>
            </tr></thead>
            <tbody>{rows.map(backup => {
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
        </div> : <EmptyState icon={<DatabaseBackup size={22} aria-hidden />}
          title={search ? 'No matching backups' : 'No SQLite backups'}
          description={search ? 'Try a different filename.' : 'Create a backup to save a snapshot in the configured folder.'} />}
      {management && !error && <TablePagination {...pagination} label="backups" singular="backup" />}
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
