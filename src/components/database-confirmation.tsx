import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

export function DatabaseConfirmation({ title, description, action, busy, requireReset, developerPassword, close, confirm, restoreFocus }: {
  title: string; description: string; action: string; busy: boolean; requireReset?: boolean
  developerPassword?: boolean
  close: () => void; confirm: (password: string, confirmation: string) => Promise<void>
  restoreFocus: () => void
}) {
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')
  const submitting = useRef(false)
  return <Dialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent className="settings-dialog" onInteractOutside={event => event.preventDefault()}
      onCloseAutoFocus={event => {
        event.preventDefault()
        restoreFocus()
      }}>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription className="subtle">{description}</DialogDescription>
      <form className="settings-form" onSubmit={async event => {
        event.preventDefault()
        event.stopPropagation()
        if (busy || submitting.current || !password || (requireReset && confirmation !== 'RESET')) return
        submitting.current = true
        setError('')
        try {
          await confirm(password, confirmation)
        } catch (cause) {
          setPassword('')
          setError(cause instanceof Error ? cause.message : 'The operation could not be completed.')
        } finally {
          submitting.current = false
        }
      }}>
        <label className="form-label">{developerPassword ? 'Developer password' : 'Administrator password'}
          <Input type="password" autoComplete={developerPassword ? 'off' : 'current-password'} value={password} required maxLength={1024}
            disabled={busy} onChange={event => setPassword(event.target.value)} />
        </label>
        {requireReset && <label className="form-label">Type RESET to confirm
          <Input value={confirmation} required maxLength={5} autoComplete="off"
            disabled={busy} onChange={event => setConfirmation(event.target.value)} />
        </label>}
        {error && <div className="settings-error" role="alert">{error}</div>}
        <div className="settings-actions">
          <Button variant="outline" disabled={busy} onClick={close}>Cancel</Button>
          <Button type="submit" variant="destructive" disabled={busy || !password || (requireReset && confirmation !== 'RESET')}>
            {busy ? 'Working…' : action}
          </Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
