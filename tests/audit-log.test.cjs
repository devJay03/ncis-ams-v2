const assert = require('node:assert/strict')
const { linkSync, mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const Database = require('better-sqlite3')
const { AuditLog, AuditWriteError } = require('../dist-electron/electron/audit-log')
const { AttendanceDatabase } = require('../dist-electron/electron/database')
const { DatabaseBackups } = require('../dist-electron/electron/database-backups')
const { DesktopPreferences } = require('../dist-electron/electron/desktop-preferences')
const { stageSqlBackup } = require('../dist-electron/electron/sql-backup')
const { schemaV6, timestampTriggers, issuedReportTriggers } = require('../dist-electron/electron/schema')
const { attendanceClock } = require('../dist-electron/shared/attendance-time')

const query = { search: '', from: '', to: '', action: '', page: 1 }
const operation = (summary, developer = false) => ({
  summary, developer, actor: { actorId: 17, username: 'PrimaryAdmin' }, details: {}, result: 'Succeeded',
})

function tempDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), 'ncis-audit-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('audit codes retry collisions, and list search and pagination return stable results', t => {
  const directory = tempDirectory(t)
  let attempt = 0
  const filename = join(directory, 'audit_logs.db')
  const audit = new AuditLog(filename, () => {
    attempt++
    return attempt <= 2 ? 'AA0000' : String(attempt - 2).padStart(6, '0')
  })
  try {
    for (let i = 0; i < 17; i++) {
      const action = i === 0 ? 'settings' : 'report'
      audit.run(action, operation(i === 0 ? 'Saved preferences 100%_' : 'Generated a weekly report'), entry => {
        entry.details = { 'Affected record': { ID: i + 1 }, Changes: { Before: 'Old', After: 'New' } }
      })
    }
    assert.equal(attempt, 18)
    const first = audit.list(query)
    const second = audit.list({ ...query, page: 2 })
    assert.equal(first.total, 17)
    assert.equal(first.rows.length, 10)
    assert.equal(second.rows.length, 7)
    assert.equal(first.pageCount, 2)
    const codes = [...first.rows, ...second.rows].map(row => row.code)
    assert.equal(new Set(codes).size, 17)
    assert.ok(codes.every(code => /^[A-Z0-9]{6}$/.test(code)))
    assert.equal(codes[0], '000016')
    assert.equal(codes.at(-1), 'AA0000')
    assert.equal(audit.list({ ...query, page: 999 }).page, 2)
    assert.equal(audit.list({ ...query, action: 'report', search: 'weekly' }).total, 16)
    assert.equal(audit.list({ ...query, search: 'maryadm' }).total, 17)
    assert.equal(audit.list({ ...query, search: 'aa0000' }).total, 1)
    assert.equal(audit.list({ ...query, search: '%_' }).total, 1)
    assert.equal(audit.list({ ...query, search: '100%_' }).total, 1)
    assert.equal(audit.list({ ...query, search: '" OR *' }).total, 0)
    assert.equal(audit.list({ ...query, from: '1900-01-01', to: '1900-12-31' }).total, 0)
    const today = attendanceClock(new Date()).date
    assert.equal(audit.list({ ...query, from: today, to: today }).total, 17)
    const entry = audit.get('AA0000')
    assert.equal(entry.actorId, 17)
    assert.deepEqual(entry.details.Changes, { Before: 'Old', After: 'New' })
    assert.equal(audit.get('ZZZZZZ'), null)
    const raw = new Database(filename)
    try {
      const stamp = raw.prepare('UPDATE audit_entries SET timestamp = ? WHERE code = ?')
      stamp.run('2026-03-01T15:59:59.999Z', 'AA0000')
      stamp.run('2026-03-01T16:00:00.000Z', '000001')
      stamp.run('2026-03-02T15:59:59.999Z', '000002')
      stamp.run('2026-03-02T16:00:00.000Z', '000003')
      assert.deepEqual(audit.list({ ...query, from: '2026-03-02', to: '2026-03-02' }).rows.map(row => row.code),
        ['000002', '000001'])
    } finally { raw.close() }
    for (let i = 0; i < 51; i++) {
      audit.run('report', operation('Generated a weekly report'), () => {})
    }
    const reportQuery = { ...query, action: 'report', search: 'weekly', page: 2 }
    const allReports = audit.list({ ...reportQuery, pageSize: 'all' })
    assert.equal(allReports.total, 67)
    assert.equal(allReports.page, 1)
    assert.equal(allReports.pageCount, 1)
    assert.equal(allReports.rows.length, 67)
    for (const pageSize of ['10', '20', '50']) {
      const limit = Number(pageSize)
      const result = audit.list({ ...reportQuery, pageSize })
      assert.equal(result.total, 67)
      assert.equal(result.page, 2)
      assert.equal(result.pageCount, Math.ceil(67 / limit))
      assert.deepEqual(result.rows, allReports.rows.slice(limit, 2 * limit))
    }
    for (const field of ['code', 'timestamp', 'summary']) {
      // Include both summary values and more rows than any fixed page can show.
      const scoped = { ...query, search: 'PrimaryAdmin' }
      const defaultOrder = audit.list({ ...scoped, pageSize: 'all' }).rows
      for (const direction of ['ascending', 'descending']) {
        const sort = { field, direction }
        const expected = [...defaultOrder].sort((left, right) => {
          const a = left[field].toLowerCase()
          const b = right[field].toLowerCase()
          return (a < b ? -1 : a > b ? 1 : 0) * (direction === 'ascending' ? 1 : -1)
        })
        assert.deepEqual(audit.list({ ...scoped, sort, pageSize: 'all' }).rows, expected)
        for (const pageSize of ['10', '20', '50']) {
          const limit = Number(pageSize)
          assert.deepEqual(audit.list({ ...scoped, sort, pageSize, page: 2 }).rows, expected.slice(limit, 2 * limit))
        }
      }
    }
  } finally {
    audit.close()
  }
})

test('audit outcomes preserve actual event time and redact backend errors', async t => {
  const filename = join(tempDirectory(t), 'audit_logs.db')
  let audit = new AuditLog(filename)
  const start = Date.now()
  const privateText = 'credential/token/RFID/absolute-path'
  try {
    await assert.rejects(audit.run('database', operation('Restored database', true), async () => {
      throw Object.assign(new Error(privateText), { code: 'EACCES' })
    }), { message: privateText })
    audit.run('backup', operation('Downloaded backup'), entry => { entry.result = 'Cancelled' })
    assert.throws(() => audit.run('settings', operation('Changed appearance'), () => audit.close()), AuditWriteError)
    let invoked = false
    assert.throws(() => audit.run('settings', operation('Changed appearance'), () => { invoked = true }), AuditWriteError)
    assert.equal(invoked, false)
    audit = new AuditLog(filename)
    const rows = audit.list(query).rows
    assert.deepEqual(rows.map(row => row.result), ['Unconfirmed', 'Cancelled', 'Failed'])
    const failed = audit.get(rows[2].code)
    assert.equal(failed.developer, true)
    assert.ok(Date.parse(failed.timestamp) >= start)
    assert.match(failed.timestamp, /Z$/)
    assert.equal(failed.details['Failure reason'], 'Access to the destination was denied.')
    assert.doesNotMatch(JSON.stringify(failed), /credential|token|RFID|absolute-path/)
  } finally {
    audit.close()
  }
})

test('system log reset rolls back on an insert failure and retains only its own entry after restart', t => {
  const filename = join(tempDirectory(t), 'audit_logs.db')
  const codes = ['FIRST0', 'SECOND', 'THIRD0']
  const nextCode = () => codes.shift() ?? 'FIRST0'
  let audit = new AuditLog(filename, nextCode)
  try {
    audit.run('report', operation('Generated report before reset'), () => {})
    const inProgress = operation('Export started before reset')
    const pendingCode = audit.begin('report', inProgress)
    const before = audit.list(query)
    const actor = { actorId: 17, username: 'PrimaryAdmin' }
    codes.length = 0
    // The generator can only produce a retired code during the reset transaction.
    // An insert failure must also roll back the deletions and FTS updates.
    assert.throws(() => audit.reset(actor, true), /Existing logs were preserved/)
    assert.deepEqual(audit.list(query), before)
    assert.equal(audit.list({ ...query, search: 'Generated report' }).total, 1)

    const startedAt = Date.now()
    codes.push('SECOND', 'THIRD0')
    assert.equal(audit.reset(actor, true), 2)
    audit.finish(pendingCode, inProgress)
    assert.equal(audit.list({ ...query, search: 'Generated report' }).total, 0)
    assert.equal(audit.list({ ...query, search: 'FIRST0' }).total, 0)
    const reset = audit.get('THIRD0')
    assert.equal(reset.summary, 'Reset System Logs')
    assert.equal(reset.result, 'Succeeded')
    assert.equal(reset.actorId, actor.actorId)
    assert.equal(reset.developer, true)
    assert.ok(Date.parse(reset.timestamp) >= startedAt)
    assert.deepEqual(reset.details, { 'Deleted records': 2 })
    audit.close()
    audit = new AuditLog(filename, nextCode)
    assert.equal(audit.list({ ...query, search: 'Reset System Logs' }).total, 1)
    assert.equal(audit.list(query).total, 1)
    assert.deepEqual(audit.get('THIRD0'), reset)

    codes.push('FIRST0', 'FOURTH')
    assert.equal(audit.begin('settings', operation('Later change')), 'FOURTH')
  } finally {
    audit.close()
  }
})

test('main database migrations, backups, resets, import, restore, and Developer Mode cleanup preserve audit history', t => {
  const directory = tempDirectory(t)
  const filename = join(directory, 'audit_logs.db')
  const mainFile = join(directory, 'attendance.sqlite3')
  let audit = new AuditLog(filename)
  audit.run('authentication', operation('Signed in'), () => {})
  const legacy = new Database(mainFile)
  try {
    legacy.exec(schemaV6 + timestampTriggers + issuedReportTriggers + `
      PRAGMA user_version = 6;
      INSERT INTO holidays (name, start_date, end_date) VALUES ('Legacy holiday', '2026-12-01', '2026-12-01');
    `)
  } finally { legacy.close() }
  let db = new AttendanceDatabase(mainFile, (action, summary, perform) => audit.run(action, operation(summary), perform))
  try {
    const backups = new DatabaseBackups(db, mainFile, new DesktopPreferences(directory), path => audit.protectPath(path))
    assert.equal(db.calendarEvents()[0].name, 'Legacy holiday')
    assert.equal(audit.list(query).total, 1)
    db.saveStudent({ number: 'SAMPLE', name: 'Sample Attendee' })
    db.saveDailyAttendance(1, '2026-11-16', '08:00:00', null)
    db.saveDailyAttendance(1, '2026-11-16', '08:25:00', null)
    assert.throws(() => db.saveDailyAttendance(1, '2026-11-16', 'invalid', null))
    const fullBackup = backups.create('manual')
    const sql = db.exportSqlBackup()
    assert.doesNotMatch(sql, /audit_entries|PrimaryAdmin/)
    const copied = join(directory, 'copied.sqlite3')
    backups.download(fullBackup, copied)
    const copy = backups.open(copied)
    try {
      assert.equal(copy.prepare("SELECT name FROM sqlite_schema WHERE name = 'audit_entries'").get(), undefined)
    } finally {
      copy.close()
    }
    const alias = join(directory, 'alias.sqlite3')
    linkSync(filename, alias)
    assert.throws(() => backups.download(fullBackup, filename), /audit database files/)
    assert.throws(() => backups.download(fullBackup, alias), /audit database files/)
    assert.throws(() => backups.open(alias), /audit database files/)
    assert.throws(() => audit.protectPath(filename + '-wal'), /audit database files/)
    db.saveCalendarEvent({ name: 'Simulated holiday', type: 'Holiday', startDate: '2026-12-02', endDate: '2026-12-02',
      startTime: null, endTime: null }, true)
    assert.equal(db.calendarEvents(true).length, 2)
    db.clearTestAttendance(() => backups.create('developer-reset'))
    assert.deepEqual(db.calendarEvents(true).map(event => event.name), ['Legacy holiday'])
    db.resetAttendance(() => backups.create('attendance-reset'))
    db.resetDatabase(1, () => backups.create('database-reset'))
    const sqliteStage = backups.open(backups.historyFile(fullBackup))
    try { db.applyBackup(sqliteStage, () => backups.create('restore'), true) } finally { sqliteStage.close() }
    assert.equal(db.managementCounts().attendance, 1)
    const sqlStage = stageSqlBackup(sql)
    try { db.applyBackup(sqlStage, () => backups.create('sql-import'), false) } finally { sqlStage.close() }
    assert.equal(db.managementCounts().attendees, 1)

    const beforeRestart = audit.list(query)
    assert.equal(beforeRestart.total, 4)
    const saved = audit.get(beforeRestart.rows[1].code)
    assert.equal(saved.details.Before['Time in'], '08:00:00')
    assert.equal(saved.details.After['Time in'], '08:25:00')
    assert.ok(beforeRestart.rows.some(row => row.result === 'Failed'))
    db.close()
    audit.close()
    audit = new AuditLog(filename)
    db = new AttendanceDatabase(mainFile)
    assert.deepEqual(audit.list(query), beforeRestart)
    assert.equal(db.managementCounts().attendance, 1)
    const raw = new Database(filename, { readonly: true })
    try { assert.equal(raw.pragma('integrity_check', { simple: true }), 'ok') } finally { raw.close() }
  } finally {
    db.close()
    audit.close()
  }
})
