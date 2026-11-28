import { formatAttendanceTime } from './attendance-time'
import { dailyTime } from './schedule'

export const eventTypes = ['Holiday', 'Special Event'] as const
export type EventType = typeof eventTypes[number]
export type CalendarEvent = {
  id: number
  name: string
  type: EventType
  startDate: string
  endDate: string
  startTime: string | null
  endTime: string | null
  isTest: boolean
}
export type CalendarEventInput = Omit<CalendarEvent, 'id' | 'isTest'> & { id?: number }
export type AttendanceExcuse = {
  events: CalendarEvent[]
  requiredSeconds: number
  excusedSeconds: number
  periods: { from: string; to: string }[]
}

function validDate(value: string) {
  const instant = new Date(value + 'T00:00:00Z')
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(+instant) && instant.toISOString().slice(0, 10) === value
}

export function eventError(event: CalendarEventInput) {
  if (!event.name.trim() || event.name.trim().length > 100 || /[\x00-\x1f\x7f]/.test(event.name)) {
    return 'Enter an event name of up to 100 characters.'
  }
  if (!eventTypes.includes(event.type)) return 'Choose an event type.'
  if (!validDate(event.startDate) || !validDate(event.endDate)) return 'Enter valid start and end dates.'
  if (event.endDate < event.startDate) return 'The end date must be on or after the start date.'
  if (event.startTime !== null || event.endTime !== null) {
    if (!event.startTime || !event.endTime || !dailyTime.test(event.startTime) || !dailyTime.test(event.endTime)) {
      return 'Enter both times in AM/PM format, such as 8:00 AM.'
    }
    if (event.endTime <= event.startTime) return 'The end time must be after the start time.'
  }
}

export function eventTimeLabel(event: Pick<CalendarEvent, 'startTime' | 'endTime'>) {
  const seconds = [event.startTime, event.endTime].some(time => time && time.slice(6) !== '00')
  return event.startTime === null ? 'Full day' :
    `${formatAttendanceTime(event.startTime, { seconds })}–${formatAttendanceTime(event.endTime, { seconds })}`
}

export function excuseLabel(excuse: AttendanceExcuse) {
  const events = excuse.events.map(event => `${event.type} · ${event.name}`).join(', ')
  const periods = excuse.periods.map(({ from, to }) => eventTimeLabel({ startTime: from, endTime: to })).join(', ')
  return `${events} (${periods})`
}
