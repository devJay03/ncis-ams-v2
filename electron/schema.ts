import { weekdays } from '../shared/schedule'
import { attendeeStatuses, attendeeTypes } from '../shared/attendee'
import { referenceAlphabet } from '../shared/ojt-weekly'

export const schemaVersion = 8
export { weekdays }

const timestamp = "TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"
const timestamps = `created_at ${timestamp}, updated_at ${timestamp}`
const flag = (column: string, defaultValue?: 0 | 1) =>
  `${column} INTEGER ${defaultValue === undefined ? '' : `NOT NULL DEFAULT ${defaultValue}`} CHECK (${column} IN (0, 1))`
const validTime = (column: string) => `${column} GLOB '[0-2][0-9]:[0-5][0-9]:[0-5][0-9]' AND substr(${column}, 1, 2) < '24'`
const validDate = (column: string) => `${column} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(${column}, '+0 days') IS ${column}`
const date = (column: string) => `${column} TEXT NOT NULL CHECK (${validDate(column)})`
const time = (column: string, required = false) => `${column} TEXT ${required ? 'NOT NULL' : ''} CHECK (${validTime(column)})`

export const issuedReportsTable = 'issued_reports'
const previousTables = ['users', 'schedules', 'years', 'rfids', 'attendees', 'attendances', 'holidays', 'images', 'settings'] as const
export const approvedTables = [...previousTables, issuedReportsTable] as const
export const attendeeProfileColumns = [
  'middle_initial TEXT',
  'name_suffix TEXT',
  `attendee_type TEXT CHECK (attendee_type IN (${attendeeTypes.map(type => `'${type}'`).join(', ')}))`,
  'phone_number TEXT',
  'email_address TEXT',
]

export const attendanceTable = (name: 'attendances' | 'ncis_new_attendances') => `
  CREATE TABLE ${name} (
    id INTEGER PRIMARY KEY,
    attendee_id INTEGER NOT NULL REFERENCES attendees(id) ON DELETE CASCADE,
    ${time('time_in')},
    ${time('time_out')},
    ${date('date_logged')},
    ${flag('is_late', 0)},
    ${flag('is_undertime', 0)},
    ${flag('is_archived', 0)},
    ${flag('is_test', 0)},
    ${timestamps},
    deleted_at TEXT,
    UNIQUE (attendee_id, date_logged, is_test)
  );
`
export const attendanceIndex = 'CREATE INDEX ncis_attendance_date ON attendances(is_archived, date_logged);'

export const schemaV4 = `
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
  ${attendanceTable('attendances')}
  ${attendanceIndex}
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

const referenceGroup = `[${referenceAlphabet}]`.repeat(4)
const digest = (column: string) => `length(${column}) = 64 AND ${column} NOT GLOB '*[^0-9a-f]*'`
const issuedOjtPeriodCheck = "strftime('%w', period_from) = '1' AND date(period_from, '+4 days') = period_to"
const issuedCutoffPeriodCheck = `
      (substr(period_from, 9) = '11' AND date(period_from, '+14 days') = period_to) OR
      (substr(period_from, 9) = '26' AND date(period_from, 'start of month', '+1 month', '+9 days') = period_to)`
const legacyIssuedReportSchema = `
  CREATE TABLE ${issuedReportsTable} (
    id INTEGER PRIMARY KEY,
    reference_code TEXT NOT NULL UNIQUE CHECK (reference_code GLOB 'EDP-${referenceGroup}-${referenceGroup}-${referenceGroup}'),
    ${date('period_from')},
    ${date('period_to')},
    generated_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', generated_at) IS generated_at),
    ojt_count INTEGER NOT NULL CHECK (typeof(ojt_count) = 'integer' AND ojt_count > 0),
    snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
    template_version TEXT NOT NULL CHECK (${digest('template_version')}),
    pdf_sha256 TEXT NOT NULL CHECK (${digest('pdf_sha256')}),
    pdf BLOB NOT NULL CHECK (typeof(pdf) = 'blob'),
    CHECK (${issuedOjtPeriodCheck})
  );
`
export const issuedReportTriggers = `
  CREATE TRIGGER ncis_issued_reports_no_replace BEFORE INSERT ON ${issuedReportsTable}
  WHEN EXISTS (SELECT 1 FROM ${issuedReportsTable} WHERE reference_code = NEW.reference_code OR id = NEW.id)
  BEGIN SELECT RAISE(IGNORE); END;
  CREATE TRIGGER ncis_issued_reports_no_update BEFORE UPDATE ON ${issuedReportsTable}
  BEGIN SELECT RAISE(ABORT, 'Issued reports are immutable'); END;
  CREATE TRIGGER ncis_issued_reports_no_delete BEFORE DELETE ON ${issuedReportsTable}
  BEGIN SELECT RAISE(ABORT, 'Issued reports are immutable'); END;
`
// Keep the legacy column names and order so existing backups retain their data layout.
export const issuedReportSchema = legacyIssuedReportSchema.replace(
  `CHECK (${issuedOjtPeriodCheck})`,
  `CHECK (CASE WHEN json_type(snapshot, '$.period') IS NULL THEN (${issuedOjtPeriodCheck})
    ELSE (${issuedCutoffPeriodCheck}) END)`,
)
export const schemaV5 = schemaV4 + legacyIssuedReportSchema
export const attendeeStatusUpgrade = `ALTER TABLE attendees ADD COLUMN status TEXT NOT NULL DEFAULT 'Active'
  CHECK (status IN (${attendeeStatuses.map(status => `'${status}'`).join(', ')}));`
export const schemaV6 = schemaV5 + attendeeStatusUpgrade
const legacyHolidays = schemaV4.match(/  CREATE TABLE holidays \([\s\S]+?\n  \);/)![0]
const calendarTable = legacyHolidays.replace('name TEXT NOT NULL UNIQUE', 'name TEXT NOT NULL').replace(
  'CHECK (end_date >= start_date)',
  `event_type TEXT NOT NULL DEFAULT 'Holiday' CHECK (event_type IN ('Holiday', 'Special Event')),
    ${time('start_time')},
    ${time('end_time')},
    ${flag('is_test', 0)},
    CHECK (end_date >= start_date),
    CHECK ((start_time IS NULL AND end_time IS NULL) OR
      (start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time))`,
)
const calendarIndex = 'CREATE INDEX ncis_calendar_dates ON holidays(is_test, start_date, end_date);'
export const schemaV7 = schemaV6.replace(legacyHolidays, calendarTable + '\n  ' + calendarIndex)
export const schema = schemaV7.replace(legacyIssuedReportSchema, issuedReportSchema)
export const issuedReportUpgrade = `
  ALTER TABLE issued_reports RENAME TO ncis_old_issued_reports;
  ${issuedReportSchema}
  INSERT INTO issued_reports SELECT * FROM ncis_old_issued_reports;
  DROP TABLE ncis_old_issued_reports;
  ${issuedReportTriggers}
`
export const calendarUpgrade = `
  DROP TRIGGER IF EXISTS ncis_touch_holidays;
  ALTER TABLE holidays RENAME TO ncis_old_holidays;
  ${calendarTable}
  INSERT INTO holidays (id, name, start_date, end_date, is_ojts, is_instructors, is_faculties, created_at, updated_at)
    SELECT id, name, start_date, end_date, is_ojts, is_instructors, is_faculties, created_at, updated_at FROM ncis_old_holidays;
  DROP TABLE ncis_old_holidays;
  ${calendarIndex}
`

export const timestampTrigger = (table: typeof previousTables[number]) => `
  CREATE TRIGGER ncis_touch_${table} AFTER UPDATE ON ${table}
  WHEN NEW.updated_at IS OLD.updated_at AND NEW.updated_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  BEGIN
    UPDATE ${table} SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
  END;
`
// Attendance writes set timestamps explicitly so archive operations can retain them.
export const timestampTriggers = previousTables.filter(table => table !== 'images' && table !== 'attendances').map(timestampTrigger).join('\n')
