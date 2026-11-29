import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CalendarDays, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { eventError, eventTimeLabel, eventTypes, type CalendarEvent, type CalendarEventInput, type EventType } from '../shared/calendar-event'
import { timeSortKey } from '../shared/table-sort'
import { reportDateLabel } from '../shared/ojt-weekly'
import { PageBanner } from '@/components/desktop-layout'
import { EmptyState } from '@/components/empty-state'
import { TablePagination } from '@/components/table-pagination'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useSortedTablePage } from '@/lib/use-table-pagination'
import { TableSortHeader } from '@/components/table-sort-header'
import { TablePageSizeSelect } from '@/components/table-page-size-select'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { TimePicker } from '@/components/ui/time-picker'
import { errorText } from '@/lib/utils'
import type { PageProps } from './app'

type Editor = { mode: 'add' } | { mode: 'edit' | 'delete'; event: CalendarEvent }

export function HolidayEvents({ state, api, busy, run }: PageProps) {
  const [query, setQuery] = useState('')
  const [type, setType] = useState('all')
  const [date, setDate] = useState('')
  const [editor, setEditor] = useState<Editor | null>(null)
  const search = query.trim().toLocaleLowerCase()
  const matches = state.calendarEvents.filter(event => event.name.toLocaleLowerCase().includes(search) &&
    (type === 'all' || type === event.type) && (!date || (date >= event.startDate && date <= event.endDate)))
  const { rows, sizeSelect, resetPage, pagination, sortHeader } = useSortedTablePage(matches, {
    name: event => event.name,
    type: event => event.type,
    dates: event => [event.startDate, event.endDate],
    time: event => [timeSortKey(event.startTime), timeSortKey(event.endTime)],
  }, { field: 'dates', direction: 'descending' })
  const test = state.clock.unlocked
  const addButton = useRef<HTMLButtonElement>(null)

  return <>
    <PageBanner title="Holiday & Events" />
    <Card>
      <div className="table-toolbar directory-toolbar paged-table-toolbar">
        <div className="directory-filters calendar-filters">
          <TablePageSizeSelect {...sizeSelect} />
          <label className="search-box"><Search size={17} aria-hidden />
            <Input type="search" aria-label="Search events" placeholder="Search events" value={query}
              onChange={event => { setQuery(event.target.value); resetPage() }} />
          </label>
          <Select value={type} onValueChange={value => { setType(value); resetPage() }}>
            <SelectTrigger aria-label="Filter by event type"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Types</SelectItem>
              {eventTypes.map(value => <SelectItem key={value} value={value}>{value}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input className="calendar-date-filter" type="date" aria-label="Filter by date" value={date}
            onChange={event => { setDate(event.target.value); resetPage() }} />
          {date && <Button variant="outline" onClick={() => { setDate(''); resetPage() }}>Clear date</Button>}
        </div>
        <div className="directory-toolbar-actions">
          <Button ref={addButton} variant="success" disabled={busy} onClick={() => setEditor({ mode: 'add' })}>
            <Plus aria-hidden /> Add Event
          </Button>
        </div>
      </div>
      {rows.length ? (
        <div className="table-scroll" role="region" aria-label="Holidays and events table" tabIndex={0}>
          <table className="directory-table">
            <thead><tr>
              <TableSortHeader {...sortHeader('name', 'Name')} />
              <TableSortHeader {...sortHeader('type', 'Type')} />
              <TableSortHeader {...sortHeader('dates', 'Date(s)')} />
              <TableSortHeader {...sortHeader('time', 'Time')} />
              <th scope="col" className="right">Actions</th>
            </tr></thead>
            <tbody>{rows.map(event => <tr key={event.id}>
              <td><strong>{event.name}</strong>{event.isTest && <span className="subtle"> · Test</span>}</td>
              <td><span className={event.type === 'Holiday' ? 'pill pill-green' : 'pill'}>{event.type}</span></td>
              <td>{reportDateLabel(event.startDate)}{event.endDate !== event.startDate && ` – ${reportDateLabel(event.endDate)}`}</td>
              <td>{eventTimeLabel(event)}</td>
              <td><div className="row-actions">
                <Button variant="success" disabled={busy || test !== event.isTest} aria-label={`Edit ${event.name}`}
                  onClick={() => setEditor({ mode: 'edit', event })}><Pencil aria-hidden /> Edit</Button>
                <Button variant="destructive" disabled={busy || test !== event.isTest} aria-label={`Delete ${event.name}`}
                  onClick={() => setEditor({ mode: 'delete', event })}><Trash2 aria-hidden /> Delete</Button>
              </div></td>
            </tr>)}</tbody>
          </table>
        </div>
      ) : <EmptyState icon={<CalendarDays size={22} aria-hidden />} title={state.calendarEvents.length ? 'No matching events' : 'No holidays or events'}
        description={state.calendarEvents.length ? 'Try a different name, type, or date.' : 'Add an event to excuse scheduled attendance.'} />}
      <TablePagination {...pagination} label="events" singular="event" />
    </Card>
    {editor && <EventDialog editor={editor} today={state.attendanceDate} test={test} api={api} busy={busy} run={run}
      close={deleted => { setEditor(null); if (deleted) requestAnimationFrame(() => addButton.current?.focus()) }} />}
  </>
}

function EventDialog({ editor, today, test, api, busy, run, close }: Pick<PageProps, 'api' | 'busy' | 'run'> &
  { editor: Editor; today: string; test: boolean; close: (deleted?: boolean) => void }) {
  const current = editor.mode === 'add' ? undefined : editor.event
  const [name, setName] = useState(current?.name ?? '')
  const [type, setType] = useState<EventType>(current?.type ?? 'Holiday')
  const [startDate, setStartDate] = useState(current?.startDate ?? today)
  const [endDate, setEndDate] = useState(current?.endDate ?? today)
  const [fullDay, setFullDay] = useState(!current?.startTime)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const deleting = editor.mode === 'delete'
  const title = deleting ? 'Delete event' : current ? 'Edit event' : 'Add event'
  useEffect(() => {
    const modal = dialog.current
    const trigger = document.activeElement
    modal?.showModal()
    return () => {
      modal?.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) requestAnimationFrame(() => trigger.focus())
    }
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError('')
    const fields = new FormData(event.currentTarget)
    const input: CalendarEventInput = { id: current?.id, name, type, startDate, endDate,
      startTime: fullDay ? null : String(fields.get('startTime') ?? ''),
      endTime: fullDay ? null : String(fields.get('endTime') ?? '') }
    const validation = deleting ? undefined : eventError(input)
    if (validation) { setError(validation); return }
    const saved = await run(async () => {
      try {
        if (deleting) await api.deleteCalendarEvent(editor.event.id)
        else await api.saveCalendarEvent(input)
      } catch (cause) {
        setError(errorText(cause))
        throw cause
      }
    }, deleting ? 'Event deleted.' : 'Event saved.')
    if (saved) close(deleting)
  }

  return <dialog ref={dialog} className="settings-dialog calendar-dialog" aria-labelledby="event-dialog-title"
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <h2 id="event-dialog-title">{title}</h2>
    {test && <p className="subtle">Developer Mode · Changes apply to test events.</p>}
    <form className="calendar-form" onSubmit={submit}>
      {deleting ? <p>Delete <strong>{current?.name}</strong>? Attendance summaries will update for the affected dates.</p> : <>
        <label className="form-label">Name<Input required autoFocus disabled={busy} maxLength={100} value={name}
          onChange={event => setName(event.target.value)} /></label>
        <label className="form-label">Type<select className="field" disabled={busy} value={type}
          onChange={event => setType(event.target.value as EventType)}>
          {eventTypes.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <div className="settings-fields">
          <label className="form-label">Start Date<Input type="date" required disabled={busy} value={startDate}
            onChange={event => {
              const next = event.target.value
              setStartDate(next)
              if (endDate === startDate || endDate < next) setEndDate(next)
            }} /></label>
          <label className="form-label">End Date<Input type="date" required min={startDate} disabled={busy} value={endDate}
            onChange={event => setEndDate(event.target.value)} /></label>
        </div>
        <label className="calendar-checkbox"><input type="checkbox" checked={fullDay} disabled={busy}
          onChange={event => setFullDay(event.target.checked)} />Full Day</label>
        <div className="settings-fields" hidden={fullDay}>
          <TimePicker label="Start Time" name="startTime" defaultValue={current?.startTime} disabled={busy} unavailable={fullDay} showSeconds />
          <TimePicker label="End Time" name="endTime" defaultValue={current?.endTime} disabled={busy} unavailable={fullDay} showSeconds />
        </div>
      </>}
      {error && <div className="settings-error" role="alert">{error}</div>}
      <div className="settings-actions">
        <Button variant="outline" autoFocus={deleting} disabled={busy} onClick={() => close()}>Cancel</Button>
        <Button type="submit" variant={deleting ? 'destructive' : 'default'} disabled={busy}>{deleting ? 'Delete Event' : 'Save Event'}</Button>
      </div>
    </form>
  </dialog>
}
