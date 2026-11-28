import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Archive, ArchiveRestore, ClipboardList, CreditCard, Pencil, Plus, RotateCw, Save, Search, Trash2, Users } from 'lucide-react'
import {
  attendeeStatuses, attendeeTypes, duplicateAttendeeCard, duplicateAttendeeNumber, invalidAttendeeSchedule, missingAttendeeCard, validateAttendeeFields,
  type AttendeeErrors, type AttendeeFields, type AttendeeRow, type AttendeeSaveResult, type AttendeeStatus, type AttendeeType,
} from '../shared/attendee'
import { PageBanner, type Page } from '@/components/desktop-layout'
import { ScannerAlert } from '@/components/scanner-alert'
import { TablePagination } from '@/components/table-pagination'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errorText } from '@/lib/utils'
import type { PageProps } from './app'
import { EmptyState } from '@/components/empty-state'

type ReaderControls = { retrying: boolean; retry: () => void }
const pageSize = 15
const filterTypes: AttendeeType[] = ['Faculty', 'Staff', 'OJT', 'Officer']
// Match the database's SQLite NOCASE collation for ID numbers.
const foldId = (value: string) => value.replace(/[A-Z]/g, letter => letter.toLowerCase())

export function AttendeesPage({ api, state, run, busy, navigate, retrying, retry, notifySaved }: PageProps & ReaderControls & {
  navigate: (page: Page) => Promise<boolean>
  notifySaved: (message: string) => void
}) {
  const [query, setQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const [page, setPage] = useState(1)
  const [removing, setRemoving] = useState<number[] | null>(null)
  const [archiving, setArchiving] = useState<number[] | null>(null)
  const [editor, setEditor] = useState<{ attendee?: AttendeeRow; trigger: HTMLButtonElement } | null>(null)
  const confirmation = useRef<HTMLDialogElement>(null)
  const archiveConfirmation = useRef<HTMLDialogElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const selectAll = useRef<HTMLInputElement>(null)
  const scheduleTitles = new Map(state.schedules.map(schedule => [schedule.id, schedule.title]))
  const scheduleTitle = (id: number | null) => id === null ? 'Unassigned' : scheduleTitles.get(id) ?? 'Unavailable'
  const search = query.trim().toLocaleLowerCase()
  const filtering = Boolean(search || typeFilter !== 'all' || statusFilter !== 'all')
  const matches = state.attendees.filter(row =>
    (typeFilter === 'all' || row.attendeeType === typeFilter) &&
    (statusFilter === 'all' || row.status === statusFilter) &&
    [row.number, row.name, row.attendeeType, row.uid, scheduleTitle(row.scheduleId)]
      .some(value => value?.toLocaleLowerCase().includes(search)))
  const pageCount = Math.max(1, Math.ceil(matches.length / pageSize))
  const currentPage = Math.min(page, pageCount)
  const rows = matches.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const selectedOnPage = rows.filter(row => selected.has(row.id)).length
  const allOnPage = rows.length > 0 && selectedOnPage === rows.length
  const partiallySelected = selectedOnPage > 0 && !allOnPage
  const archiveIds = matches.filter(row => selected.has(row.id) && row.status === 'Active').map(row => row.id)
  const restoreIds = matches.filter(row => selected.has(row.id) && row.status === 'Archived').map(row => row.id)

  useLayoutEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = partiallySelected
  }, [partiallySelected])

  useEffect(() => {
    if (removing) confirmation.current?.showModal()
  }, [removing])

  useEffect(() => {
    if (archiving) archiveConfirmation.current?.showModal()
  }, [archiving])

  function resetSelection() {
    setPage(1)
    setSelected(new Set())
  }

  function selectRows(ids: number[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous)
      for (const id of ids) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  async function changeStatus(ids: number[], status: AttendeeStatus) {
    const message = status === 'Archived' ? 'Attendees archived.' : 'Attendees restored.'
    if (await run(() => api.setAttendeeStatus({ ids, status }), message)) {
      selectRows(ids, false)
      requestAnimationFrame(() => addButton.current?.focus())
    }
  }

  function closeArchiveConfirmation() {
    archiveConfirmation.current?.close()
    setArchiving(null)
  }

  function closeConfirmation() {
    confirmation.current?.close()
    setRemoving(null)
  }

  return <>
    <PageBanner title="Attendees" />
    <Card>
      <div className="table-toolbar directory-toolbar">
        <div className="directory-filters">
          <label className="search-box"><Search size={17} aria-hidden />
            <Input type="search" aria-label="Search attendees" placeholder="Search attendees" value={query}
              onChange={event => { setQuery(event.target.value); resetSelection() }} />
          </label>
          <Select value={typeFilter} onValueChange={value => { setTypeFilter(value); resetSelection() }}>
            <SelectTrigger aria-label="Filter by attendee type"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Types</SelectItem>
              {filterTypes.map(type => <SelectItem key={type} value={type}>{type}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={statusFilter} onValueChange={value => { setStatusFilter(value); resetSelection() }}>
            <SelectTrigger aria-label="Filter by status"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              {attendeeStatuses.map(status => <SelectItem key={status} value={status}>{status}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="directory-toolbar-actions">
          {restoreIds.length > 0 && <Button variant="destructive" disabled={busy}
            onClick={() => setRemoving(restoreIds)}><Trash2 aria-hidden /> Delete ({restoreIds.length})</Button>}
          {restoreIds.length > 0 && <Button variant="success" disabled={busy}
            onClick={() => void changeStatus(restoreIds, 'Active')}><ArchiveRestore aria-hidden /> Restore ({restoreIds.length})</Button>}
          {archiveIds.length > 0 && <Button variant="warning" disabled={busy}
            onClick={() => setArchiving(archiveIds)}><Archive aria-hidden /> Archive ({archiveIds.length})</Button>}
          <Button ref={addButton} variant="success" aria-haspopup="dialog" disabled={busy}
            onClick={event => setEditor({ trigger: event.currentTarget })}><Plus aria-hidden /> Add Attendee</Button>
        </div>
      </div>
      {rows.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Attendees table">
        <table className="directory-table attendee-table">
          <thead><tr>
            <th scope="col" className="attendee-selection">
              <input ref={selectAll} type="checkbox" aria-label="Select all attendees on this page" checked={allOnPage} disabled={busy}
                onChange={event => selectRows(rows.map(row => row.id), event.target.checked)} />
            </th>
            <th scope="col">ID number</th><th scope="col">Name</th><th scope="col">Attendee type</th>
            <th scope="col">Assigned schedule</th><th scope="col">Status</th><th scope="col" className="right">Actions</th>
          </tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}>
            <td className="attendee-selection">
              <input type="checkbox" aria-label={`Select ${row.name} (${row.number})`} checked={selected.has(row.id)} disabled={busy}
                onChange={event => selectRows([row.id], event.target.checked)} />
            </td>
            <td>{row.number}</td><td><strong>{row.name}</strong></td><td>{row.attendeeType ?? 'Unassigned'}</td>
            <td>{scheduleTitle(row.scheduleId)}</td>
            <td><span className={row.status === 'Active' ? 'pill pill-green' : 'pill'}>{row.status}</span></td>
            <td><div className="row-actions">
              <Button aria-label={`Records for ${row.name}`} disabled={busy}
                onClick={() => void navigate(`attendees/${row.id}/records`)}><ClipboardList aria-hidden /> Records</Button>
              <Button variant="success" aria-label={`Edit ${row.name}`} aria-haspopup="dialog" disabled={busy}
                onClick={event => setEditor({ attendee: row, trigger: event.currentTarget })}><Pencil aria-hidden /> Edit</Button>
              {row.status === 'Archived' && <Button variant="destructive" aria-label={`Delete ${row.name}`} disabled={busy}
                onClick={() => setRemoving([row.id])}><Trash2 aria-hidden /> Delete</Button>}
            </div></td>
          </tr>)}</tbody>
        </table>
      </div> : <EmptyState icon={<Users size={22} aria-hidden />} title={filtering ? 'No matching attendees' : 'No attendees yet'}
        description={filtering ? 'Try a different search or filter.' : 'Add an attendee to register their RFID card and assign a schedule.'} />}
      <TablePagination page={currentPage} pageCount={pageCount} total={matches.length} label="attendees" onPage={setPage} />
    </Card>
    <dialog ref={archiveConfirmation} className="delete-confirmation" aria-labelledby="attendee-archive-title"
      aria-describedby="attendee-archive-description" onCancel={event => { event.preventDefault(); closeArchiveConfirmation() }}>
      <h2 id="attendee-archive-title">Archive {archiving?.length} {archiving?.length === 1 ? 'attendee' : 'attendees'}?</h2>
      <p id="attendee-archive-description" className="subtle">
        Archiving pauses RFID attendance and excludes these attendees from new reports until you restore them.
        Their profiles and saved attendance will still be available in Attendees.
      </p>
      <div className="editor-actions">
        <Button variant="secondary" autoFocus onClick={closeArchiveConfirmation}>Cancel</Button>
        <Button variant="warning" disabled={busy} onClick={() => {
          if (!archiving) return
          closeArchiveConfirmation()
          void changeStatus(archiving, 'Archived')
        }}><Archive aria-hidden /> Archive</Button>
      </div>
    </dialog>
    <dialog ref={confirmation} className="delete-confirmation" aria-labelledby="attendee-delete-title"
      aria-describedby="attendee-delete-description" onCancel={event => { event.preventDefault(); closeConfirmation() }}>
      <h2 id="attendee-delete-title">Delete {removing?.length} {removing?.length === 1 ? 'attendee' : 'attendees'}?</h2>
      <p id="attendee-delete-description" className="subtle">
        Permanently delete the selected attendee(s) and all their attendance history? This action cannot be undone.
      </p>
      <div className="editor-actions">
        <Button variant="secondary" autoFocus onClick={closeConfirmation}>Cancel</Button>
        <Button variant="destructive" disabled={busy} onClick={async () => {
          if (!removing) return
          closeConfirmation()
          if (await run(() => api.deleteAttendees(removing), 'Attendees permanently deleted.')) {
            selectRows(removing, false)
            requestAnimationFrame(() => addButton.current?.focus())
          }
        }}><Trash2 aria-hidden /> Delete permanently</Button>
      </div>
    </dialog>
    {editor && <AttendeeDialog api={api} state={state} run={run} busy={busy} retrying={retrying} retry={retry}
      attendee={editor.attendee} close={() => setEditor(null)} notifySaved={notifySaved}
      restoreFocus={() => (editor.trigger.isConnected ? editor.trigger : addButton.current)?.focus({ preventScroll: true })} />}
  </>
}

function AttendeeDialog({ attendee, api, state, run, busy, retrying, retry, close, notifySaved, restoreFocus }: PageProps & ReaderControls & {
  attendee?: AttendeeRow
  close: () => void
  notifySaved: (message: string) => void
  restoreFocus: () => void
}) {
  const [draft, setDraft] = useState<AttendeeFields>(() => ({
    number: attendee?.number ?? '',
    firstName: attendee?.firstName ?? '',
    middleInitial: attendee?.middleInitial ?? '',
    lastName: attendee?.lastName ?? '',
    suffix: attendee?.suffix ?? '',
    scheduleId: attendee?.scheduleId ?? 0,
    attendeeType: attendee?.attendeeType ?? '',
    phoneNumber: attendee?.phoneNumber ?? '',
    email: attendee?.email ?? '',
  }))
  const [key] = useState(() => crypto.randomUUID())
  const [attempt, setAttempt] = useState<string | null>(() => attendee ? null : crypto.randomUUID())
  const [capturedUid, setCapturedUid] = useState<string | null>(null)
  const [errors, setErrors] = useState<AttendeeErrors>({})
  const [scanFailure, setScanFailure] = useState<{ attempt: string; message: string } | null>(null)
  const [canceling, setCanceling] = useState(false)
  const [saveError, setSaveError] = useState('')
  const cancelPending = useRef(false)
  const id = attendee?.id
  const registration = state.registration?.key === key && state.registration.attempt === attempt ? state.registration : null
  const scanError = scanFailure && scanFailure.attempt === attempt ? scanFailure.message : null
  const uid = capturedUid ?? attendee?.uid ?? ''
  const rescanning = !!attendee || !!capturedUid

  useLayoutEffect(() => () => {
    void api.cancelRegistration(key).catch(() => {})
  }, [api, key])

  useLayoutEffect(() => {
    if (!attempt) return
    let current = true
    void api.startRegistration({ key, attempt, attendeeId: id }).catch(error => {
      if (current) setScanFailure({ attempt, message: errorText(error) })
    })
    return () => { current = false }
  }, [api, key, id, attempt])

  useLayoutEffect(() => {
    if (registration?.uid && !cancelPending.current) {
      setCapturedUid(registration.uid)
      setAttempt(null)
    }
  }, [registration?.uid])

  function startScan() {
    setErrors(current => ({ ...current, uid: undefined }))
    setAttempt(crypto.randomUUID())
  }

  async function cancelRescan() {
    if (!attempt || cancelPending.current) return
    cancelPending.current = true
    setCanceling(true)
    try {
      await api.cancelRescan({ key, attempt })
      setAttempt(null)
    } catch (error) {
      setScanFailure({ attempt, message: errorText(error) })
    } finally {
      cancelPending.current = false
      setCanceling(false)
    }
  }

  function fieldError(field: keyof AttendeeErrors) {
    return {
      'aria-invalid': !!errors[field] || undefined,
      'aria-describedby': errors[field] ? `attendee-${field}-error` : undefined,
    }
  }

  function errorMessage(field: keyof AttendeeErrors) {
    return errors[field] && <p className="inline-error" id={`attendee-${field}-error`} role="alert">{errors[field]}</p>
  }

  function setField<Field extends keyof AttendeeFields>(field: Field, value: AttendeeFields[Field]) {
    setDraft(current => ({ ...current, [field]: value }))
    if (errors[field]) setErrors(current => ({ ...current, [field]: undefined }))
  }

  function showErrors(nextErrors: AttendeeErrors) {
    setErrors(nextErrors)
    const first = Object.keys(nextErrors)[0]
    window.requestAnimationFrame(() => document.getElementById(`attendee-${first}`)?.focus())
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || attempt) return
    setSaveError('')
    const number = draft.number.trim()
    const nextErrors = validateAttendeeFields(draft)
    if (!state.schedules.some(schedule => schedule.id === draft.scheduleId)) nextErrors.scheduleId = invalidAttendeeSchedule
    if (state.attendees.some(row => row.id !== id && foldId(row.number) === foldId(number))) {
      nextErrors.number = duplicateAttendeeNumber
    }
    const card = capturedUid ? { key, uid: capturedUid } : undefined
    if (!attendee && !card) nextErrors.uid = missingAttendeeCard
    if (card && state.attendees.some(row => row.id !== id && row.uid?.trim().toUpperCase() === card.uid)) {
      nextErrors.uid = duplicateAttendeeCard
    }
    if (Object.keys(nextErrors).length) return showErrors(nextErrors)
    setErrors({})

    const result: { value?: AttendeeSaveResult } = {}
    const refreshed = await run(async () => {
      try {
        result.value = await api.saveAttendee({ ...draft, number, id, card })
      } catch (error) {
        setSaveError(errorText(error))
        throw error
      }
    })
    if (result.value?.ok) {
      if (refreshed) notifySaved(attendee ? 'Attendee updated.' : 'Attendee added.')
      close()
    } else if (result.value) {
      showErrors(result.value.errors)
    }
  }

  function textField(field: Exclude<keyof AttendeeFields, 'scheduleId' | 'attendeeType'>, label: string,
    options: { required?: boolean; type?: 'tel' | 'email'; maxLength?: number } = {}) {
    return <div>
      <label className="form-label" htmlFor={`attendee-${field}`}>{label}</label>
      <Input id={`attendee-${field}`} name={field} value={draft[field]} readOnly={busy}
        autoFocus={field === 'number'} {...options} {...fieldError(field)} onChange={event => setField(field, event.target.value)} />
      {errorMessage(field)}
    </div>
  }

  const availableSchedule = state.schedules.some(schedule => schedule.id === draft.scheduleId)
  return <Dialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent className="settings-dialog attendee-dialog" aria-describedby={undefined}
      onPointerDownOutside={event => event.preventDefault()}
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus() }}>
      <DialogTitle>{attendee ? 'Edit Attendee' : 'Add Attendee'}</DialogTitle>
      <form className="attendee-dialog-form" noValidate onSubmit={event => void save(event)}>
        <div className="attendee-dialog-body">
          {attempt ? (state.reader.state !== 'ready'
            ? <ScannerAlert status={state.reader} retrying={retrying} retry={retry} />
            : <Card className="scanner-card attendee-scan">
              <div className="scanner-body" role="status">
                <div className={`scanner-symbol${registration ? ' attendee-tap' : ''}`}><CreditCard size={32} aria-hidden /></div>
                <h3>{registration ? 'Tap your RFID card on the reader to continue.'
                    : scanError ? 'Registration could not start.' : 'Preparing the reader…'}</h3>
                {registration?.error && <p className="inline-error">{registration.error}</p>}
                {registration && rescanning && <p>Remove any card on the reader before tapping again.</p>}
                {scanError && <p className="inline-error">{scanError}</p>}
                {scanError && <Button variant="outline" onClick={startScan}>Retry registration</Button>}
              </div>
            </Card>)
          : <div className="attendee-fields">
            <div className="attendee-field-row">
              <div>
                <label className="form-label" htmlFor="attendee-uid">Scanned RFID UID</label>
                <Input id="attendee-uid" name="uid" value={uid} readOnly placeholder="Unassigned" {...fieldError('uid')} />
                {errorMessage('uid')}
              </div>
              {textField('number', 'ID Number', { required: true })}
            </div>
            <div className="attendee-field-row attendee-name-row">
              {textField('firstName', 'First Name', { required: true })}
              {textField('middleInitial', 'M.I. (optional)')}
              {textField('lastName', 'Last Name', { required: true })}
              {textField('suffix', 'Suffix (optional)', { maxLength: 30 })}
            </div>
            <div className="attendee-field-row">
              <div>
                <label className="form-label" htmlFor="attendee-scheduleId">Schedule</label>
                <Select name="scheduleId" required disabled={busy || !state.schedules.length}
                  value={availableSchedule ? String(draft.scheduleId) : ''} onValueChange={value => setField('scheduleId', Number(value))}>
                  <SelectTrigger id="attendee-scheduleId" {...fieldError('scheduleId')}>
                    <SelectValue placeholder="Choose a schedule" />
                  </SelectTrigger>
                  <SelectContent>
                    {state.schedules.map(schedule => <SelectItem key={schedule.id} value={String(schedule.id)}>{schedule.title}</SelectItem>)}
                  </SelectContent>
                </Select>
                {errorMessage('scheduleId')}
                {!state.schedules.length && <p className="subtle">Add a schedule in Schedules before saving.</p>}
              </div>
              <div>
                <label className="form-label" htmlFor="attendee-attendeeType">Attendee Type</label>
                <Select name="attendeeType" required disabled={busy}
                  value={draft.attendeeType} onValueChange={value => setField('attendeeType', value)}>
                  <SelectTrigger id="attendee-attendeeType" {...fieldError('attendeeType')}>
                    <SelectValue placeholder="Choose an attendee type" />
                  </SelectTrigger>
                  <SelectContent>
                    {attendeeTypes.map(type => <SelectItem key={type} value={type}>{type}</SelectItem>)}
                  </SelectContent>
                </Select>
                {errorMessage('attendeeType')}
              </div>
            </div>
            <div className="attendee-field-row">
              {textField('phoneNumber', 'Phone Number (optional)', { type: 'tel' })}
              {textField('email', 'Email Address (optional)', { type: 'email' })}
            </div>
          </div>}
          {!attempt && saveError && <p className="inline-error" role="alert">{saveError}</p>}
        </div>
        <div className="settings-actions attendee-form-actions">
          {attempt
            ? <Button key="scan-cancel" variant="outline" autoFocus disabled={canceling}
                onClick={() => rescanning ? void cancelRescan() : close()}>{rescanning ? 'Cancel Rescan' : 'Cancel'}</Button>
            : <>
              <Button variant="outline" disabled={busy} onClick={close}>Cancel</Button>
              <Button variant="outline" disabled={busy} onClick={startScan}><RotateCw aria-hidden /> Rescan RFID</Button>
              <Button variant="success" type="submit" disabled={busy}>
                <Save aria-hidden /> {busy ? 'Saving…' : attendee ? 'Save Changes' : 'Save Attendee'}
              </Button>
            </>}
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
