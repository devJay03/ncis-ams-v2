import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { formatAttendanceTime, parseAttendanceTime } from '../../../shared/attendance-time'

const numbers = (count: number, start = 0) =>
  Array.from({ length: count }, (_, index) => String(index + start).padStart(2, '0'))
const hours = numbers(12, 1)
const minutesAndSeconds = numbers(60)
const periods = ['AM', 'PM']

type TimePickerProps = {
  label: string
  name: string
  defaultValue?: string | null
  disabled?: boolean
  unavailable?: boolean
  showSeconds?: boolean
  invalid?: boolean
  describedBy?: string
  onSelectionChange?: () => void
}

export function TimePicker({
  label, name, defaultValue, disabled, unavailable, showSeconds, invalid, describedBy, onSelectionChange,
}: TimePickerProps) {
  const labelId = useId()
  const [original] = useState(defaultValue)
  const [parts, setParts] = useState(() => {
    const [hour = '', minute = '', second = '00', period = ''] =
      formatAttendanceTime(original, { fallback: '', seconds: true }).split(/[: ]/)
    return { hour: hour ? hour.padStart(2, '0') : '', minute, second, period }
  })
  const time = parseAttendanceTime(`${parts.hour}:${parts.minute}:${showSeconds ? parts.second : '00'} ${parts.period}`)
  // A minute-only picker retains the original seconds when the chosen minute is unchanged.
  const value = !showSeconds && time && original?.slice(0, 5) === time.slice(0, 5)
    ? original : time

  function segment(part: keyof typeof parts, title: string, placeholder: string, options: string[]) {
    return <span className="time-picker-part">
      <select aria-label={title} aria-invalid={invalid || undefined} aria-describedby={describedBy}
        required value={parts[part]} onChange={event => {
          setParts({ ...parts, [part]: event.target.value })
          onSelectionChange?.()
        }}>
        <option value="" disabled>{placeholder}</option>
        {options.map(option => <option key={option} value={option}>{option}</option>)}
      </select>
      <ChevronDown size={11} aria-hidden />
    </span>
  }

  return <fieldset className="time-picker form-label" disabled={disabled || unavailable} aria-labelledby={labelId}>
    <legend id={labelId}>{label}</legend>
    {unavailable ? <button className="field time-picker-na" type="button" disabled>N/A</button> : <>
      <div className="field time-picker-segments">
        {segment('hour', 'Hour', 'HH', hours)}
        <span aria-hidden>:</span>
        {segment('minute', 'Minute', 'MM', minutesAndSeconds)}
        {showSeconds && <>
          <span aria-hidden>:</span>
          {segment('second', 'Second', 'SS', minutesAndSeconds)}
        </>}
        {segment('period', 'AM or PM', 'AM/PM', periods)}
      </div>
      <input type="hidden" name={name} value={value ?? ''} />
    </>}
  </fieldset>
}
