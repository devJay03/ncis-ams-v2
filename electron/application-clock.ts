import type { ClockInput, ClockState } from '../shared/settings'
import { attendanceClock } from '../shared/attendance-time'
import { matchesLocalPassword } from './password'

const developerPasswordHash = 'scrypt$bc9216acc55bb0a70bf82d9bd2d92e5095f00161a05cb981642b05b4f049c460$ffae8c08810c7dd7c767bf7793cbf3e8944af1b956f89f900979a701316f593a22120396f8c39523504cabbcb1f845f9be85d08335fa67713082f2142a313ba1'

export function confirmDeveloperPassword(password: string) {
  if (!matchesLocalPassword(password, developerPasswordHash)) throw new Error('The developer password is incorrect.')
}

export class ApplicationClock {
  private unlocked = false
  private offsetMs: number | null = null

  constructor(private readonly realNow = Date.now) {}

  get state(): ClockState {
    return { unlocked: this.unlocked, offsetMs: this.offsetMs }
  }

  now() {
    return new Date(this.realNow() + (this.offsetMs ?? 0))
  }

  unlock(password: string) {
    confirmDeveloperPassword(password)
    this.unlocked = true
  }

  apply({ date, time }: ClockInput) {
    if (!this.unlocked) throw new Error('Unlock Developer Mode first.')
    // Resolve Manila wall time with the same timezone rules used by attendance.
    const wallTime = Date.parse(`${date}T${time}Z`)
    if (!Number.isFinite(wallTime) || date < '0001-01-01') throw new Error('Enter a valid simulation date and time.')
    const guess = new Date(wallTime - 8 * 60 * 60_000)
    const guessedLocal = attendanceClock(guess)
    const difference = wallTime - Date.parse(`${guessedLocal.date}T${guessedLocal.time}Z`)
    const instant = new Date(+guess + difference)
    const local = attendanceClock(instant)
    if (local.date !== date || local.time !== time) throw new Error('Enter a valid simulation date and time.')
    this.offsetMs = +instant - this.realNow()
  }

  reset() {
    this.offsetMs = null
    this.unlocked = false
  }
}
