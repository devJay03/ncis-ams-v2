import { weekdays, type ScheduleTimes } from '../shared/schedule'
import type { TimeInRemark, TimeOutRemark } from '../shared/attendance'
export { dailyTime } from '../shared/schedule'

export function expectedTimes(schedule: ScheduleTimes | null | undefined, date: string) {
  const calendarDay = new Date(`${date}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+calendarDay) ||
      calendarDay.toISOString().slice(0, 10) !== date) throw new Error('Invalid attendance date.')

  const weekday = weekdays[calendarDay.getUTCDay()]
  const timeIn = schedule?.[`${weekday}_in`]
  const timeOut = schedule?.[`${weekday}_out`]
  return timeIn && timeOut ? { scheduled: true as const, timeIn, timeOut } : { scheduled: false as const }
}

const graceMilliseconds = 15 * 60_000

export function millisecondsOfDay(time: string) {
  const [hours, minutes, seconds] = time.split(':').map(Number)
  return ((hours * 60 + minutes) * 60 + seconds) * 1000
}

export function timeInRemark(actual: string, scheduled: string, milliseconds = 0): TimeInRemark {
  return millisecondsOfDay(actual) + milliseconds > millisecondsOfDay(scheduled) + graceMilliseconds ? 'Late' : 'On Time'
}

export function timeOutRemark(actual: string, scheduled: string, milliseconds = 0): TimeOutRemark {
  const difference = millisecondsOfDay(actual) + milliseconds - millisecondsOfDay(scheduled)
  if (difference < 0) return 'Undertime'
  return difference > graceMilliseconds ? 'Overtime' : 'On Time'
}
