export const attendanceTimeZone = 'Asia/Manila'

const localClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: attendanceTimeZone,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

export function attendanceClock(instant: Date) {
  const parts = Object.fromEntries(localClock.formatToParts(instant).map(({ type, value }) => [type, value]))
  return { date: `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}` }
}

export function formatAttendanceTime(value: string | Date | null | undefined, {
  fallback = 'N/A', seconds = false,
}: { fallback?: string; seconds?: boolean } = {}) {
  if (!value || (value instanceof Date && !Number.isFinite(+value))) return fallback
  const time = value instanceof Date ? attendanceClock(value).time : value
  const match = /^(\d{2}):([0-5]\d)(?::([0-5]\d))?$/.exec(time)
  if (!match || Number(match[1]) > 23) return fallback
  const [, hours, minutes, second = '00'] = match
  const hour = Number(hours)
  return `${hour % 12 || 12}:${minutes}${seconds ? `:${second}` : ''} ${hour < 12 ? 'AM' : 'PM'}`
}

export function parseAttendanceTime(value: string) {
  const match = /^(0?[1-9]|1[0-2]):([0-5]\d)(?::([0-5]\d))?\s*(AM|PM)$/i.exec(value.trim())
  if (!match) return null
  const [, hours, minutes, seconds = '00', period] = match
  const hour = Number(hours) % 12 + (period.toUpperCase() === 'PM' ? 12 : 0)
  return `${String(hour).padStart(2, '0')}:${minutes}:${seconds}`
}

export const calendarDate = (date: string) => new Date(`${date}T00:00:00Z`)

export function shiftDate(date: string, days: number) {
  const calendar = calendarDate(date)
  calendar.setUTCDate(calendar.getUTCDate() + days)
  return calendar.toISOString().split('T')[0]
}

export function mondayOf(date: string) {
  return shiftDate(date, -((calendarDate(date).getUTCDay() + 6) % 7))
}
