import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CalendarClock, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { dailyRangeError, dayLabel, scheduleDays, type ScheduleDay, type ScheduleRow, type ScheduleTimes } from '../shared/schedule'
import { PageBanner, type Page } from '@/components/desktop-layout'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import type { PageProps } from './app'
import { EmptyState } from '@/components/empty-state'

export function SchedulesPage({ state, api, run, busy, navigate }: PageProps & { navigate: (page: Page) => Promise<boolean> }) {
  const [query, setQuery] = useState('')
  const [removing, setRemoving] = useState<ScheduleRow | null>(null)
  const confirmation = useRef<HTMLDialogElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const search = query.trim().toLocaleLowerCase()
  const schedules = state.schedules.filter(schedule => schedule.title.toLocaleLowerCase().includes(search))

  useEffect(() => {
    if (removing) confirmation.current?.showModal()
  }, [removing])

  function closeConfirmation() {
    setRemoving(null)
    confirmation.current?.close()
  }

  return <>
    <PageBanner title="Schedules" subtitle="Manage weekly time-in and time-out schedules." />
    <Card>
      <div className="table-toolbar schedule-toolbar">
        <label className="search-box"><Search size={17} aria-hidden />
          <Input type="search" aria-label="Search schedules" placeholder="Search by title" value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <Button ref={addButton} disabled={busy} onClick={() => void navigate('schedules/new')}><Plus aria-hidden /> Add Schedule</Button>
      </div>
      {schedules.length ? <div className="table-scroll"><table aria-label="Schedules">
        <thead><tr><th scope="col">Title</th><th scope="col">Working days</th><th scope="col" className="right">Actions</th></tr></thead>
        <tbody>{schedules.map(schedule => {
          const workingDays = scheduleDays.filter(day => schedule[`${day}_in`] !== null)
          return <tr key={schedule.id}>
            <td><strong>{schedule.title}</strong></td>
            <td>{workingDays.map(day => dayLabel(day).slice(0, 3)).join(', ') || 'None'}</td>
            <td><div className="row-actions">
              <Button variant="ghost" aria-label={`Edit ${schedule.title}`} disabled={busy}
                onClick={() => void navigate(`schedules/${schedule.id}/edit`)}><Pencil aria-hidden /> Edit</Button>
              <Button variant="ghost" aria-label={`Delete ${schedule.title}`} disabled={busy}
                onClick={() => setRemoving(schedule)}><Trash2 aria-hidden /> Delete</Button>
            </div></td>
          </tr>
        })}</tbody>
      </table></div> : <EmptyState icon={<CalendarClock size={22} aria-hidden />}
        title={search ? 'No matching schedules' : 'No schedules yet'}
        description={search ? 'Try another title.' : 'Add a schedule to set weekly working hours.'} />}
    </Card>
    <dialog ref={confirmation} className="delete-confirmation" aria-labelledby="schedule-delete-title"
      aria-describedby="schedule-delete-description" onCancel={event => {
        event.preventDefault()
        closeConfirmation()
      }}>
      <h2 id="schedule-delete-title">Delete schedule?</h2>
      <p id="schedule-delete-description" className="subtle">Delete “{removing?.title}” from Schedules?</p>
      <div className="editor-actions">
        <Button variant="outline" onClick={closeConfirmation}>Cancel</Button>
        <Button variant="destructive" disabled={busy} onClick={async () => {
          if (!removing) return
          closeConfirmation()
          if (await run(() => api.deleteSchedule(removing.id), 'Schedule deleted.')) {
            window.requestAnimationFrame(() => addButton.current?.focus())
          }
          window.scrollTo({ top: 0 })
        }}>Delete</Button>
      </div>
    </dialog>
  </>
}

function ScheduleDayFields({ day, schedule, busy, error }: {
  day: ScheduleDay; schedule?: ScheduleRow; busy: boolean; error?: string
}) {
  const start = schedule?.[`${day}_in`]
  const [working, setWorking] = useState(start != null)
  const errorId = `${day}-time-error`

  return <div className="schedule-day" role="group" aria-labelledby={`${day}-label`}>
    <div>
      <strong id={`${day}-label`}>{dayLabel(day)}</strong>
      <label className="schedule-working">
        <input type="checkbox" name={day} checked={working} disabled={busy}
          onChange={event => setWorking(event.target.checked)} />
        Working day
      </label>
    </div>
    <label className="form-label">Time-in
      <Input name={`${day}_in`} type="time" step={1} defaultValue={start ?? ''} required={working} disabled={!working || busy}
        aria-invalid={working && !!error || undefined} aria-describedby={working && error ? errorId : undefined} />
    </label>
    <label className="form-label">Time-out
      <Input name={`${day}_out`} type="time" step={1} defaultValue={schedule?.[`${day}_out`] ?? ''} required={working} disabled={!working || busy}
        aria-invalid={working && !!error || undefined} aria-describedby={working && error ? errorId : undefined} />
    </label>
    {working && error && <p id={errorId} className="inline-error schedule-time-error">{error}</p>}
  </div>
}

function readTime(fields: FormData, field: keyof ScheduleTimes) {
  const value = fields.get(field)
  if (typeof value !== 'string' || !value) return null
  return value.length === 5 ? `${value}:00` : value
}

export function ScheduleEditor({ schedule, api, run, busy, close }: PageProps & { schedule?: ScheduleRow; close: (success?: string) => void }) {
  const [errors, setErrors] = useState<Partial<Record<'title' | ScheduleDay, string>>>({})

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const title = String(fields.get('title') ?? '').trim()
    const nextErrors: typeof errors = {}
    if (!title) nextErrors.title = 'Enter a schedule title.'

    const times = {} as ScheduleTimes
    for (const day of scheduleDays) {
      const timeIn = readTime(fields, `${day}_in`)
      const timeOut = readTime(fields, `${day}_out`)
      times[`${day}_in`] = timeIn
      times[`${day}_out`] = timeOut
      if (fields.has(day)) {
        const error = timeIn === null && timeOut === null ? 'Enter both time-in and time-out.' : dailyRangeError(timeIn, timeOut)
        if (error) nextErrors[day] = error
      }
    }
    setErrors(nextErrors)
    const firstDay = scheduleDays.find(day => nextErrors[day])
    if (nextErrors.title || firstDay) {
      const field = form.elements.namedItem(nextErrors.title ? 'title' : `${firstDay}_in`)
      if (field instanceof HTMLInputElement) field.focus()
      return
    }

    const saved = await run(() => api.saveSchedule({ id: schedule?.id, title, times }))
    if (saved) close(schedule ? 'Schedule updated.' : 'Schedule added.')
    else window.scrollTo({ top: 0 })
  }

  return <>
    <PageBanner title={schedule ? 'Edit Schedule' : 'Add Schedule'} />
    <form noValidate onSubmit={event => void save(event)}>
      <Card className="editor">
        <label className="form-label">Title
          <Input name="title" defaultValue={schedule?.title} required autoFocus disabled={busy}
            aria-invalid={!!errors.title || undefined} aria-describedby={errors.title ? 'schedule-title-error' : undefined} />
        </label>
        {errors.title && <p className="inline-error" id="schedule-title-error">{errors.title}</p>}
      </Card>
      <Card className="editor schedule-hours">
        <h2>Weekly hours</h2>
        <p className="subtle">Select each working day and enter its time-in and time-out.</p>
        {scheduleDays.map(day => <ScheduleDayFields key={day} day={day} schedule={schedule} busy={busy} error={errors[day]} />)}
        <div className="editor-actions">
          <Button variant="outline" disabled={busy} onClick={() => close()}>Cancel</Button>
          <Button type="submit" disabled={busy}>Save</Button>
        </div>
      </Card>
    </form>
  </>
}
