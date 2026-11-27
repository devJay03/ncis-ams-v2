import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { CreditCard, Pencil, Plus, RotateCw, Search, Trash2, Users } from 'lucide-react'
import {
  attendeeTypes, duplicateAttendeeCard, duplicateAttendeeNumber, invalidAttendeeSchedule, missingAttendeeCard, validateAttendeeFields,
  type AttendeeErrors, type AttendeeFields, type AttendeeRow, type AttendeeSaveResult,
} from '../shared/attendee'
import { PageBanner, type Page } from '@/components/desktop-layout'
import { ScannerAlert } from '@/components/scanner-alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errorText } from '@/lib/utils'
import type { PageProps } from './app'
import { EmptyState } from '@/components/empty-state'

type Navigate = (page: Page, success?: string) => Promise<boolean>
const pageSize = 15
// Match the database's SQLite NOCASE collation for ID numbers.
const foldId = (value: string) => value.replace(/[A-Z]/g, letter => letter.toLowerCase())

export function AttendeesPage({ api, state, run, busy, navigate }: PageProps & { navigate: Navigate }) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [removing, setRemoving] = useState<AttendeeRow | null>(null)
  const confirmation = useRef<HTMLDialogElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const scheduleTitles = new Map(state.schedules.map(schedule => [schedule.id, schedule.title]))
  const scheduleTitle = (id: number | null) => id === null ? 'Unassigned' : scheduleTitles.get(id) ?? 'Unavailable'
  const search = query.trim().toLocaleLowerCase()
  const matches = state.attendees.filter(row => [row.number, row.name, row.attendeeType, row.uid, scheduleTitle(row.scheduleId)]
    .some(value => value?.toLocaleLowerCase().includes(search)))
  const pageCount = Math.max(1, Math.ceil(matches.length / pageSize))
  const currentPage = Math.min(page, pageCount)
  const rows = matches.slice((currentPage - 1) * pageSize, currentPage * pageSize)

  useEffect(() => {
    if (removing) confirmation.current?.showModal()
  }, [removing])

  function closeConfirmation() {
    confirmation.current?.close()
    setRemoving(null)
  }

  return <>
    <PageBanner title="Attendees" />
    <Card>
      <div className="table-toolbar">
        <label className="search-box"><Search size={17} aria-hidden />
          <Input type="search" aria-label="Search attendees" placeholder="Search attendees" value={query}
            onChange={event => { setQuery(event.target.value); setPage(1) }} />
        </label>
        <Button ref={addButton} disabled={busy} onClick={() => void navigate('attendees/new')}><Plus aria-hidden /> Add Attendee</Button>
      </div>
      {rows.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Attendees table">
        <table className="attendee-table">
          <thead><tr>
            <th scope="col">ID number</th><th scope="col">Name</th><th scope="col">Attendee type</th><th scope="col">RFID UID</th>
            <th scope="col">Assigned schedule</th><th scope="col" className="right">Actions</th>
          </tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}>
            <td>{row.number}</td><td><strong>{row.name}</strong></td><td>{row.attendeeType ?? 'Unassigned'}</td>
            <td>{row.uid ? <code>{row.uid}</code> : 'Unassigned'}</td><td>{scheduleTitle(row.scheduleId)}</td>
            <td><div className="row-actions">
              <Button variant="ghost" aria-label={`Edit ${row.name}`} disabled={busy}
                onClick={() => void navigate(`attendees/${row.id}/edit`)}><Pencil aria-hidden /> Edit</Button>
              <Button variant="ghost" aria-label={`Delete ${row.name}`} disabled={busy}
                onClick={() => setRemoving(row)}><Trash2 aria-hidden /> Delete</Button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div> : <EmptyState icon={<Users size={22} aria-hidden />} title={search ? 'No matching attendees' : 'No attendees yet'}
        description={search ? 'Try a different search.' : 'Add an attendee to register their RFID card and assign a schedule.'} />}
      {pageCount > 1 && <div className="table-toolbar attendee-pagination">
        <p role="status">Page {currentPage} of {pageCount} · {matches.length} attendees</p>
        <div className="row-actions">
          <Button variant="outline" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</Button>
          <Button variant="outline" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>Next</Button>
        </div>
      </div>}
    </Card>
    <dialog ref={confirmation} className="delete-confirmation" aria-labelledby="attendee-delete-title"
      aria-describedby="attendee-delete-description" onCancel={event => { event.preventDefault(); closeConfirmation() }}>
      <h2 id="attendee-delete-title">Delete attendee?</h2>
      <p id="attendee-delete-description" className="subtle">Delete “{removing?.name}” ({removing?.number}) from Attendees?</p>
      <div className="editor-actions">
        <Button variant="outline" onClick={closeConfirmation}>Cancel</Button>
        <Button variant="destructive" disabled={busy} onClick={async () => {
          if (!removing) return
          closeConfirmation()
          if (await run(() => api.deleteAttendee(removing.id), 'Attendee deleted.')) addButton.current?.focus()
          window.scrollTo({ top: 0 })
        }}>Delete</Button>
      </div>
    </dialog>
  </>
}

export function AttendeeEditor({ attendee, api, state, run, busy, retrying, retry, navigate }: PageProps & {
  attendee?: AttendeeRow
  retrying: boolean
  retry: () => void
  navigate: Navigate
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
  const [saved, setSaved] = useState(false)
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
    if (busy || saved || attempt) return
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
    await run(async () => {
      result.value = await api.saveAttendee({ ...draft, number, id, card })
    })
    if (result.value?.ok) {
      setSaved(true)
      await navigate('attendees', attendee ? 'Attendee updated.' : 'Attendee added.')
    } else if (result.value) {
      showErrors(result.value.errors)
    }
  }

  function textField(field: Exclude<keyof AttendeeFields, 'scheduleId' | 'attendeeType'>, label: string,
    options: { required?: boolean; type?: 'tel' | 'email'; maxLength?: number } = {}) {
    return <div>
      <label className="form-label" htmlFor={`attendee-${field}`}>{label}</label>
      <Input id={`attendee-${field}`} name={field} value={draft[field]} readOnly={busy || saved}
        autoFocus={field === 'number'} {...options} {...fieldError(field)} onChange={event => setField(field, event.target.value)} />
      {errorMessage(field)}
    </div>
  }

  const availableSchedule = state.schedules.some(schedule => schedule.id === draft.scheduleId)
  return <>
    <PageBanner title={attendee ? 'Edit Attendee' : 'Add Attendee'} action={attempt &&
      <Button variant="outline" autoFocus={rescanning} disabled={canceling}
        onClick={() => rescanning ? void cancelRescan() : void navigate('attendees')}>
        {rescanning ? 'Cancel Rescan' : 'Cancel'}
      </Button>} />
    {attempt ? (state.reader.state !== 'ready'
      ? <ScannerAlert status={state.reader} retrying={retrying} retry={retry} />
      : <Card className="scanner-card attendee-scan">
        <div className="scanner-body" role="status">
          <div className={`scanner-symbol${registration ? ' attendee-tap' : ''}`}><CreditCard size={32} aria-hidden /></div>
          <h2>{registration ? 'Tap your RFID card on the reader to continue.'
              : scanError ? 'Registration could not start.' : 'Preparing the reader…'}</h2>
          {registration?.error && <p className="inline-error">{registration.error}</p>}
          {registration && rescanning && <p>Remove any card on the reader before tapping again.</p>}
          {scanError && <p className="inline-error">{scanError}</p>}
          {scanError && <Button variant="outline" onClick={startScan}>Retry registration</Button>}
        </div>
      </Card>)
      : <form noValidate onSubmit={event => void save(event)}>
        <Card className="editor">
          <div className="attendee-fields">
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
                <Select name="scheduleId" required disabled={busy || saved || !state.schedules.length}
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
                <Select name="attendeeType" required disabled={busy || saved}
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
          </div>
          <div className="editor-actions attendee-form-actions">
            <Button variant="outline" disabled={busy} onClick={() => void navigate('attendees')}>{saved ? 'Back to Attendees' : 'Cancel'}</Button>
            <Button variant="outline" disabled={busy || saved} onClick={startScan}><RotateCw aria-hidden /> Rescan RFID</Button>
            <Button type="submit" disabled={busy || saved}>{saved ? 'Saved' : busy ? 'Saving…' : 'Save Attendee'}</Button>
          </div>
        </Card>
      </form>}
  </>
}
