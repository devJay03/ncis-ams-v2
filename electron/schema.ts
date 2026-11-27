import { weekdays } from '../shared/schedule'
import { attendeeTypes } from '../shared/attendee'

export const schemaVersion = 3
export { weekdays }

const timestamp = "TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"
const timestamps = `created_at ${timestamp}, updated_at ${timestamp}`
const flag = (column: string, defaultValue?: 0 | 1) =>
  `${column} INTEGER ${defaultValue === undefined ? '' : `NOT NULL DEFAULT ${defaultValue}`} CHECK (${column} IN (0, 1))`
const validTime = (column: string) => `${column} GLOB '[0-2][0-9]:[0-5][0-9]:[0-5][0-9]' AND substr(${column}, 1, 2) < '24'`
const validDate = (column: string) => `${column} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(${column}, '+0 days') IS ${column}`
const date = (column: string) => `${column} TEXT NOT NULL CHECK (${validDate(column)})`
const time = (column: string, required = false) => `${column} TEXT ${required ? 'NOT NULL' : ''} CHECK (${validTime(column)})`

export const approvedTables = ['users', 'schedules', 'years', 'rfids', 'attendees', 'attendances', 'holidays', 'images', 'settings'] as const
export const attendeeProfileColumns = [
  'middle_initial TEXT',
  'name_suffix TEXT',
  `attendee_type TEXT CHECK (attendee_type IN (${attendeeTypes.map(type => `'${type}'`).join(', ')}))`,
  'phone_number TEXT',
  'email_address TEXT',
]

export const schema = `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    username TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'operator')),
    ${flag('is_active', 1)},
    ${timestamps}
  );
  CREATE TABLE schedules (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL UNIQUE,
    ${weekdays.map(day => `${time(`${day}_in`)}, ${time(`${day}_out`)}`).join(',\n    ')},
    ${timestamps},
    deleted_at TEXT,
    ${weekdays.map(day => `CHECK ((${day}_in IS NULL AND ${day}_out IS NULL) OR
      (${day}_in IS NOT NULL AND ${day}_out IS NOT NULL AND ${day}_out > ${day}_in))`).join(',\n    ')}
  );
  CREATE TABLE years (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL UNIQUE,
    ${date('start_date')},
    ${date('end_date')},
    ${flag('is_current', 0)},
    ${timestamps},
    deleted_at TEXT,
    CHECK (end_date >= start_date)
  );
  CREATE UNIQUE INDEX ncis_current_year ON years(is_current) WHERE is_current = 1;
  CREATE TABLE rfids (
    id INTEGER PRIMARY KEY,
    rfid TEXT NOT NULL UNIQUE,
    ${timestamps}
  );
  CREATE TABLE attendees (
    id INTEGER PRIMARY KEY,
    schedule_id INTEGER REFERENCES schedules(id) ON DELETE SET NULL,
    year_id INTEGER REFERENCES years(id) ON DELETE SET NULL,
    rfid TEXT UNIQUE,
    school_id TEXT NOT NULL COLLATE NOCASE UNIQUE,
    type INTEGER CHECK (type IS NULL OR typeof(type) = 'integer'),
    fname TEXT NOT NULL,
    mname TEXT,
    lname TEXT NOT NULL,
    suffix INTEGER CHECK (suffix IS NULL OR typeof(suffix) = 'integer'),
    address TEXT,
    contact TEXT,
    ${attendeeProfileColumns.join(',\n    ')},
    ${flag('is_active', 1)},
    ${timestamps},
    deleted_at TEXT
  );
  CREATE INDEX ncis_attendee_schedule ON attendees(schedule_id);
  CREATE INDEX ncis_attendee_year ON attendees(year_id);
  CREATE TABLE attendances (
    id INTEGER PRIMARY KEY,
    attendee_id INTEGER NOT NULL REFERENCES attendees(id) ON DELETE CASCADE,
    ${time('time_in')},
    ${time('time_out')},
    ${date('date_logged')},
    ${flag('is_late', 0)},
    ${flag('is_undertime', 0)},
    ${flag('is_archived', 0)},
    ${timestamps},
    deleted_at TEXT,
    UNIQUE (attendee_id, date_logged)
  );
  CREATE INDEX ncis_attendance_date ON attendances(date_logged);
  CREATE TABLE holidays (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    ${date('start_date')},
    ${date('end_date')},
    ${flag('is_ojts')},
    ${flag('is_instructors')},
    ${flag('is_faculties')},
    ${timestamps},
    CHECK (end_date >= start_date)
  );
  CREATE TABLE images (
    id INTEGER PRIMARY KEY,
    attendance_id INTEGER NOT NULL REFERENCES attendances(id) ON DELETE CASCADE,
    ${date('date_logged')},
    ${time('time', true)},
    path TEXT,
    type TEXT NOT NULL CHECK (type IN ('time_in', 'time_out')),
    ${flag('is_archived', 0)}
  );
  CREATE INDEX ncis_image_attendance ON images(attendance_id);
  CREATE TABLE settings (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    value TEXT NOT NULL,
    ${timestamps}
  );
`

export const timestampTrigger = (table: typeof approvedTables[number]) => `
  CREATE TRIGGER ncis_touch_${table} AFTER UPDATE ON ${table}
  WHEN NEW.updated_at IS OLD.updated_at AND NEW.updated_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  BEGIN
    UPDATE ${table} SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
  END;
`
export const timestampTriggers = approvedTables.filter(table => table !== 'images').map(timestampTrigger).join('\n')
