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
