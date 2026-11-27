export const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const
export const scheduleDays = [...weekdays.slice(1), weekdays[0]]
export type ScheduleDay = typeof weekdays[number]

export const scheduleTimeFields = weekdays.flatMap(day => [`${day}_in`, `${day}_out`] as const)
export type ScheduleTimes = Record<typeof scheduleTimeFields[number], string | null>
export type ScheduleInput = { id?: number; title: string; times: ScheduleTimes }
export type ScheduleRow = { id: number; title: string } & ScheduleTimes

export const dailyTime = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/

export function dayLabel(day: ScheduleDay) {
  return day[0].toUpperCase() + day.slice(1)
}

export function dailyRangeError(timeIn: string | null, timeOut: string | null) {
  if (timeIn === null && timeOut === null) return
  if (timeIn === null || timeOut === null) return 'Enter both time-in and time-out.'
  if (!dailyTime.test(timeIn) || !dailyTime.test(timeOut)) return 'Enter valid times.'
  if (timeOut <= timeIn) return 'Time-out must be later than time-in.'
}
