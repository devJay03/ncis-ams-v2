import { useState } from 'react'
import { BookOpen, CreditCard, Nfc, Pencil, Plus, Search, Users, X } from 'lucide-react'
import type { ClassGroup, Student } from '../shared/attendance'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import type { PageProps } from './app'
import { EmptyState, PageHeading } from './session'

export function StudentsPage({ state, run, busy }: PageProps) {
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Student | 'new' | null>(null)
  const [removing, setRemoving] = useState<number | null>(null)
  const { registration, session } = state
  const target = state.students.find(student => student.id === registration?.studentId)
  const search = query.trim().toLocaleLowerCase()
  const students = state.students.filter(student => `${student.name} ${student.number}`.toLocaleLowerCase().includes(search))
  const newStudent = editing === 'new'
  const edited = editing && editing !== 'new' ? editing : null

  return <>
    <PageHeading title="Students" subtitle="Manage student records and assign attendance cards."
      action={<Button disabled={busy || !!registration} onClick={() => { setRemoving(null); setEditing('new') }}><Plus aria-hidden /> Add student</Button>} />
    {editing && <Card className="editor">
      <div className="editor-heading"><h2>{newStudent ? 'Add student' : 'Edit student'}</h2><Button variant="ghost" aria-label="Close student editor" onClick={() => setEditing(null)}><X aria-hidden /></Button></div>
      <form key={edited?.id ?? 'new'} onSubmit={async event => {
        event.preventDefault()
        const fields = new FormData(event.currentTarget)
        const saved = await run(() => window.attendance.saveStudent({
          id: edited?.id, number: String(fields.get('number')), name: String(fields.get('name')),
        }), newStudent ? 'Student added.' : 'Student updated.')
        if (saved) setEditing(null)
      }}>
        <div className="form-grid">
          <label className="form-label">Student number<Input name="number" defaultValue={edited?.number} required maxLength={60} placeholder="e.g. 2026-00142" autoFocus /></label>
          <label className="form-label">Full name<Input name="name" defaultValue={edited?.name} required maxLength={160} placeholder="e.g. Maria Santos" /></label>
        </div>
        <div className="editor-actions"><Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button><Button type="submit" disabled={busy}>Save student</Button></div>
      </form>
    </Card>}
    {registration && target && <Card className="editor registration-card">
      <div className="panel-heading">
        <span className="panel-icon"><Nfc size={22} aria-hidden /></span>
        <div><h2>{target.uid ? 'Replace card' : 'Register card'}</h2><p>{target.name} · {target.number}</p></div>
      </div>
      <div className="registration-message" role="status">
        {registration.uid
          ? <><p>Card captured</p><code>{registration.uid}</code></>
          : <p>{state.scan?.kind === 'error' ? state.scan.message : state.reader.names.length ? 'Tap the student’s ID on the reader.' : 'Connect the ACR122U, then tap the student’s ID.'}</p>}
      </div>
      {target.uid && <p className="subtle">Saving a new card removes the current assignment.</p>}
      <div className="editor-actions">
        <Button variant="outline" disabled={busy} onClick={() => void run(() => window.attendance.cancelRegistration())}>Cancel</Button>
        {registration.uid && <Button variant="outline" disabled={busy} onClick={() => void run(() => window.attendance.startRegistration(target.id))}>Scan again</Button>}
        <Button disabled={busy || !registration.uid} onClick={() => {
          if (registration.uid) void run(() => window.attendance.confirmRegistration({ studentId: target.id, uid: registration.uid! }), 'Card assigned.')
        }}>Confirm assignment</Button>
      </div>
    </Card>}
    {removing !== null && <Card className="editor">
      <h2>Remove card assignment</h2>
      <p className="subtle">Remove the active card for {state.students.find(student => student.id === removing)?.name}?</p>
      <div className="editor-actions">
        <Button variant="outline" onClick={() => setRemoving(null)}>Cancel</Button>
        <Button variant="destructive" disabled={busy || !!session} onClick={async () => {
          if (await run(() => window.attendance.revokeCard(removing), 'Card removed.')) setRemoving(null)
        }}>Remove card</Button>
      </div>
    </Card>}
    <Card>
      <div className="table-toolbar">
        <div><h2>Student directory</h2><p>{state.students.length} {state.students.length === 1 ? 'student' : 'students'}</p></div>
        <label className="search-box"><Search size={17} aria-hidden /><Input aria-label="Search students" placeholder="Search name or number" value={query} onChange={event => setQuery(event.target.value)} /></label>
      </div>
      {session && <p className="table-note">End the active session before changing card assignments.</p>}
      {students.length ? <div className="table-scroll"><table>
        <thead><tr><th>Student</th><th>Student number</th><th>Attendance card</th><th className="right">Actions</th></tr></thead>
        <tbody>{students.map(student => <tr key={student.id}>
          <td><strong>{student.name}</strong></td>
          <td>{student.number}</td>
          <td>{student.uid ? <span className="pill pill-green"><CreditCard size={13} aria-hidden /> <code>{student.uid}</code></span> : <span className="subtle">Unassigned</span>}</td>
          <td><div className="row-actions">
            <Button variant="ghost" disabled={busy || !!registration} onClick={() => { setRemoving(null); setEditing(student) }}><Pencil aria-hidden /> Edit</Button>
            <Button variant="outline" disabled={busy || !!session || !!registration} onClick={() => {
              setEditing(null)
              setRemoving(null)
              void run(async () => {
                await window.attendance.startRegistration(student.id)
                window.scrollTo({ top: 0 })
              })
            }}>{student.uid ? 'Replace card' : 'Register card'}</Button>
            {student.uid && <Button variant="ghost" disabled={busy || !!session || !!registration} onClick={() => { setEditing(null); setRemoving(student.id); window.scrollTo({ top: 0 }) }}>Remove</Button>}
          </div></td>
        </tr>)}</tbody>
      </table></div> : <EmptyState icon={<Users size={22} aria-hidden />} title={search ? 'No matching students' : 'No students yet'}
        description={search ? 'Try another name or student number.' : 'Add a student to start building class rosters.'} />}
    </Card>
  </>
}

function ClassEditor({ group, state, run, busy, close }: PageProps & { group: ClassGroup | null; close: () => void }) {
  const [studentIds, setStudentIds] = useState(() => new Set(group?.studentIds))
  const [query, setQuery] = useState('')
  const search = query.trim().toLocaleLowerCase()
  const students = state.students.filter(student => `${student.name} ${student.number}`.toLocaleLowerCase().includes(search))
  return <Card className="editor">
    <div className="editor-heading"><h2>{group ? 'Edit class and roster' : 'Add class'}</h2><Button variant="ghost" aria-label="Close class editor" onClick={close}><X aria-hidden /></Button></div>
    <form onSubmit={async event => {
      event.preventDefault()
      const fields = new FormData(event.currentTarget)
      if (await run(() => window.attendance.saveClass({
        id: group?.id, subject: String(fields.get('subject')), section: String(fields.get('section')), studentIds: [...studentIds],
      }), group ? 'Class roster saved.' : 'Class added.')) close()
    }}>
      <div className="form-grid">
        <label className="form-label">Subject<Input name="subject" defaultValue={group?.subject} placeholder="e.g. Mobile Programming" required maxLength={160} autoFocus /></label>
        <label className="form-label">Section<Input name="section" defaultValue={group?.section} placeholder="e.g. BSIT 3B" required maxLength={160} /></label>
      </div>
      <fieldset className="roster">
        <legend>Class roster</legend>
        <div className="roster-toolbar">
          <p className="subtle">{studentIds.size} selected. Roster changes apply to future sessions.</p>
          {state.students.length > 0 && <label className="search-box"><Search size={17} aria-hidden /><Input aria-label="Find a student for the roster" placeholder="Find a student" value={query} onChange={event => setQuery(event.target.value)} /></label>}
        </div>
        {students.length ? <div className="roster-list">{students.map(student =>
          <label className="roster-item" key={student.id}>
            <input type="checkbox" checked={studentIds.has(student.id)} onChange={event => {
              const next = new Set(studentIds)
              if (event.target.checked) next.add(student.id)
              else next.delete(student.id)
              setStudentIds(next)
            }} />
            <span>{student.name}</span><small>{student.number}</small>
          </label>)}</div> : <p className="subtle">{search ? 'No matching students.' : 'Add students in the student directory to enroll them.'}</p>}
      </fieldset>
      <div className="editor-actions"><Button variant="outline" onClick={close}>Cancel</Button><Button type="submit" disabled={busy}>Save class</Button></div>
    </form>
  </Card>
}

export function ClassesPage(props: PageProps) {
  const { state, busy } = props
  const [editing, setEditing] = useState<ClassGroup | 'new' | null>(null)
  return <>
    <PageHeading title="Classes" subtitle="Organize class rosters by subject and section."
      action={<Button disabled={busy} onClick={() => setEditing('new')}><Plus aria-hidden /> Add class</Button>} />
    {editing && <ClassEditor key={editing === 'new' ? 'new' : editing.id} {...props}
      group={editing === 'new' ? null : editing} close={() => setEditing(null)} />}
    {state.classes.length ? <div className="class-grid">{state.classes.map(group => <Card key={group.id} className="class-card">
      <div className="panel-heading">
        <span className="panel-icon"><BookOpen size={20} aria-hidden /></span>
        <div><h2>{group.subject}</h2><p>{group.section}</p></div>
      </div>
      <div className="class-footer"><span className="subtle"><Users size={16} aria-hidden />{group.studentIds.length} enrolled</span>
        <Button variant="outline" disabled={busy} onClick={() => { setEditing(group); window.scrollTo({ top: 0 }) }}>Edit roster</Button></div>
    </Card>)}</div> : <Card><EmptyState icon={<BookOpen size={22} aria-hidden />} title="No classes yet" description="Add a subject and section, then enroll students in its roster." /></Card>}
  </>
}
