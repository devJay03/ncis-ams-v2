export const attendeeTypes = ['Staff', 'OJT', 'Officer', 'Faculty'] as const
export type AttendeeType = typeof attendeeTypes[number]
export const attendeeStatuses = ['Active', 'Archived'] as const
export type AttendeeStatus = typeof attendeeStatuses[number]
export const isAttendeeType = (value: string): value is AttendeeType => attendeeTypes.some(type => type === value)

export type AttendeeFields = {
  number: string
  firstName: string
  middleInitial: string
  lastName: string
  suffix: string
  scheduleId: number
  attendeeType: string
  phoneNumber: string
  email: string
}

export type AttendeeRow = Omit<AttendeeFields, 'scheduleId' | 'attendeeType'> & {
  id: number
  name: string
  scheduleId: number | null
  attendeeType: AttendeeType | null
  status: AttendeeStatus
  uid: string | null
}

export type AttendeeInput = AttendeeFields & {
  id?: number
  card?: { key: string; uid: string }
}

export type AttendeeErrors = Partial<Record<keyof AttendeeFields | 'uid', string>>
export type AttendeeSaveResult = { ok: true } | { ok: false; errors: AttendeeErrors }
export type Registration = { key: string; attempt: string; attendeeId?: number; uid: string | null; error: string | null }

export const duplicateAttendeeNumber = 'That ID number is already in use.'
export const duplicateAttendeeCard = 'That RFID card is already registered. Tap another card.'
export const invalidAttendeeSchedule = 'Choose an available schedule.'
export const missingAttendeeCard = 'Tap an RFID card to continue.'
export const validCardUid = /^(?:[0-9A-F]{2})+$/
const middleInitialPattern = /^\p{L}\p{M}*\.?$/u
export const validAttendeeEmail = (value: string) => value.length <= 254 &&
  /^[^\s@.]+(?:\.[^\s@.]+)*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(value) &&
  !/[\x00-\x1f\x7f(),:;<>\[\]\\"]/u.test(value)
export function validAttendeePhone(value: string) {
  const digits = value.replace(/\D/g, '')
  return digits.length >= 7 && digits.length <= 15 && /^\+?(?:\d|\(\d+\))(?:[\d .-]|\(\d+\))*$/u.test(value) &&
    /[\d)]$/.test(value)
}

export function validateAttendeeFields(fields: AttendeeFields): AttendeeErrors {
  const errors: AttendeeErrors = {}
  const labels = { number: 'ID number', firstName: 'first name', lastName: 'last name' }
  for (const field of ['number', 'firstName', 'lastName'] as const) {
    const value = fields[field].trim()
    if (!value) errors[field] = field === 'number' ? 'Enter an ID number.' : `Enter a ${labels[field]}.`
    else if (/[\x00-\x1f\x7f]/u.test(value)) errors[field] = `Enter a valid ${labels[field]}.`
  }
  const middleInitial = fields.middleInitial.trim()
  if (middleInitial && !middleInitialPattern.test(middleInitial)) errors.middleInitial = 'Enter one initial, with or without a period.'
  if (fields.suffix.trim() && !/^[\p{L}\p{M}\p{N} .'-]{1,30}$/u.test(fields.suffix.trim())) {
    errors.suffix = 'Enter a valid name suffix of up to 30 characters.'
  }
  if (!Number.isSafeInteger(fields.scheduleId) || fields.scheduleId <= 0) errors.scheduleId = invalidAttendeeSchedule
  if (!isAttendeeType(fields.attendeeType)) errors.attendeeType = 'Choose an attendee type.'
  const phoneNumber = fields.phoneNumber.trim()
  if (phoneNumber && !validAttendeePhone(phoneNumber)) errors.phoneNumber = 'Enter a valid phone number with 7 to 15 digits.'
  const email = fields.email.trim()
  if (email && !validAttendeeEmail(email)) errors.email = 'Enter a valid email address.'
  return errors
}
