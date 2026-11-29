import { useRef, useState, type FormEvent } from 'react'
import { CircleAlert } from 'lucide-react'
import logo from '@/assets/ncis-ams.png'
import type { AttendanceApi } from '../shared/attendance'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorText } from '@/lib/utils'
const attendanceHero = new URL('./assets/rfid-attendance.svg', import.meta.url).href

export function Login({ api, checking, serviceError, notice, signedIn }: {
  api: AttendanceApi | undefined
  checking: boolean
  serviceError: string | null
  notice: string | null
  signedIn: (rememberUnavailable: boolean) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pending = useRef(false)
  const password = useRef<HTMLInputElement>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!api || pending.current) return
    const values = new FormData(event.currentTarget)
    const remember = values.has('remember')
    pending.current = true
    setBusy(true)
    setError(null)
    try {
      const status = await api.login({
        username: String(values.get('username')),
        password: String(values.get('password')),
        remember,
      })
      if (status.authenticated) {
        signedIn(remember && !status.remembered)
      } else {
        setError('Incorrect username or password.')
        password.current?.select()
      }
    } catch (error) {
      setError(errorText(error))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  const message = serviceError ?? error
  return <main className="login-page">
    <section className="login-panel" aria-labelledby="login-title">
      <div className="login-content">
        <div className="brand login-brand">
          <img className="brand-mark" src={logo} alt="" />
          <span className="brand-copy"><strong>NCIS-AMS</strong><small>Attendance Management System</small></span>
        </div>
        <header className="login-heading">
          <h1 id="login-title">Sign in</h1>
          <p>Use your administrator account to manage attendance.</p>
        </header>
        {notice && <p className="login-status" role="status">{notice}</p>}
        {checking ? <p className="login-status" role="status">Checking your session…</p> :
          <form className="login-form" onSubmit={submit} aria-busy={busy}>
            <label className="login-field" htmlFor="login-username">
              Username
              <Input id="login-username" name="username" type="text" autoComplete="username" autoCapitalize="none"
                maxLength={160} spellCheck={false} autoFocus required readOnly={busy} />
            </label>
            <label className="login-field" htmlFor="login-password">
              Password
              <Input ref={password} id="login-password" name="password" type="password" autoComplete="current-password"
                maxLength={1024} required readOnly={busy} />
            </label>
            <label className="login-remember">
              <input name="remember" type="checkbox" disabled={busy || !api} />
              Remember me
            </label>
            {message && <p className="login-error" role="alert"><CircleAlert size={17} aria-hidden />{message}</p>}
            <Button type="submit" className="login-submit" disabled={busy || !api}>{busy ? 'Signing in…' : 'Login'}</Button>
          </form>}
      </div>
    </section>
    <div className="login-visual" aria-hidden="true">
      <img src={attendanceHero} width="640" height="640" alt="" />
    </div>
  </main>
}
