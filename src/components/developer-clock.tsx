import { useEffect, useState } from 'react'
import { FlaskConical } from 'lucide-react'
import { attendanceTimeZone, formatAttendanceTime } from '../../shared/attendance-time'

const clockLabel = new Intl.DateTimeFormat('en-PH', {
  timeZone: attendanceTimeZone, month: 'short', day: 'numeric', year: 'numeric',
})

export function useApplicationTime(offsetMs: number | null, interval = 1000) {
  const [realTime, setRealTime] = useState(Date.now)
  useEffect(() => {
    setRealTime(Date.now())
    const timer = window.setInterval(() => setRealTime(Date.now()), interval)
    return () => window.clearInterval(timer)
  }, [offsetMs, interval])
  return new Date(realTime + (offsetMs ?? 0))
}

export function DeveloperClock({ offsetMs }: { offsetMs: number }) {
  const instant = useApplicationTime(offsetMs)
  return <span className="pill developer-clock" title="Simulated date and time in Manila">
    <FlaskConical size={14} aria-hidden /> Developer Mode
    <time dateTime={instant.toISOString()}>{clockLabel.format(instant)}, {formatAttendanceTime(instant, { seconds: true })}</time>
  </span>
}
