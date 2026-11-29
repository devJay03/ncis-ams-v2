const assert = require('node:assert/strict')
const { writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const { app } = require('electron')
const Database = require('better-sqlite3')
const { PDFDocument } = require('pdf-lib')
const { AttendanceDatabase } = require('../dist-electron/electron/database')
const { newOjtReference } = require('../dist-electron/electron/issued-ojt-reports')
const { printOjtWeeklyReport, ojtPdfFilename } = require('../dist-electron/electron/ojt-weekly-pdf')
const { attendanceClock } = require('../dist-electron/shared/attendance-time')
const { openTestDatabase, scheduleAndPlan, populate, mondays, reportNow } = require('./seed-ojt-attendance.cjs')

async function verify(filename, pdfDirectory) {
  const sql = openTestDatabase(filename)
  const seeded = new AttendanceDatabase(sql)
  const memory = new Database(':memory:')
  const reportDb = new AttendanceDatabase(memory)
  try {
    const { plan, replayRoster } = sql.transaction(() => {
      const { schedule, holidays, plan } = scheduleAndPlan(sql)
      copyRows(memory, 'schedules', [schedule])
      copyRows(memory, 'holidays', holidays)
      // Official reports intentionally ignore test scans. Replay the fictional fixture in memory
      // through the normal non-simulated scan path to exercise issuance without persisting it.
      const replayRoster = memory.transaction(() => populate(memory, reportDb, schedule.id, plan, false))()
      const lookup = sql.prepare('SELECT id, schedule_id, attendee_type, rfid FROM attendees WHERE school_id = ?')
      const scans = sql.prepare('SELECT * FROM attendances WHERE attendee_id = ? ORDER BY date_logged')
      for (const [index, { attendee }] of replayRoster.entries()) {
        const actual = lookup.get(attendee.school_id)
        assert.equal(actual?.schedule_id, schedule.id)
        assert.equal(actual.attendee_type, 'OJT')
        assert.equal(actual.rfid, attendee.rfid)
        const expected = plan[index].filter(day => day.inAt).map(({ date, inAt, outAt, expected }) => [
          date, attendanceClock(new Date(inAt)).time, attendanceClock(new Date(outAt)).time, inAt, outAt,
          1, Number(expected.includes('Late')), Number(expected.includes('Undertime')),
        ])
        assert.deepEqual(scans.all(actual.id).map(row => [
          row.date_logged, row.time_in, row.time_out, row.created_at, row.updated_at, row.is_test, row.is_late, row.is_undertime,
        ]), expected, attendee.school_id)
      }
      const numbers = new Set(replayRoster.map(({ attendee }) => attendee.school_id))
      for (const from of mondays) {
        assert.equal(seeded.ojtReportSnapshot(from, reportNow).sheets
          .filter(sheet => numbers.has(sheet.number)).flatMap(sheet => sheet.days)
          .filter(day => day.timeIn !== null || day.timeOut !== null).length, 0)
      }
      return { plan, replayRoster }
    })()

    const expectations = new Map(replayRoster.map(({ attendee }, index) => [
      attendee.school_id, new Map(plan[index].map(day => [day.date, day.expected])),
    ]))
    for (const from of mondays) {
      const preview = reportDb.ojtWeeklyReport(from, reportNow)
      assert.equal(preview.week.status, 'Completed')
      assert.equal(preview.sheets.length, 20)
      assert.equal(preview.rows.length, 100)
      const totals = {}
      for (const row of preview.rows) {
        assert.equal(row.remarks, expectations.get(row.number).get(row.date), `${row.number} ${row.date}`)
        totals[row.remarks] = (totals[row.remarks] ?? 0) + 1
      }
      const snapshot = reportDb.ojtReportSnapshot(from, reportNow)
      assert.equal(snapshot.sheets.length, 20)
      assert.deepEqual(snapshot.sheets, preview.sheets.map(sheet => ({
        ...sheet, days: sheet.days.filter(day => day.timeIn !== null || day.requiredSeconds !== undefined),
      })))
      const referenceCode = newOjtReference()
      const generatedAt = reportNow.toISOString()
      const { pdf, templateVersion } = await printOjtWeeklyReport(snapshot, { referenceCode, generatedAt })
      const pages = (await PDFDocument.load(pdf)).getPages()
      assert.equal(pages.length, snapshot.sheets.length, 'The PDF has exactly one page per OJT.')
      assert.ok(pages.every(page => page.getHeight() > page.getWidth()), 'Every attendance page is portrait.')
      const issuance = reportDb.issuedOjtReports.save(referenceCode, generatedAt, snapshot, templateVersion, pdf)
      assert.ok(issuance)
      assert.deepEqual(reportDb.issuedOjtReports.verify(referenceCode.toLowerCase()), { ...issuance, pdfStatus: 'ready' })
      assert.deepEqual(reportDb.issuedOjtReports.original(referenceCode).pdf, Buffer.from(pdf))
      if (pdfDirectory) await writeFile(join(pdfDirectory, ojtPdfFilename(snapshot.week)), pdf, { flag: 'wx' })
      console.log(JSON.stringify({ from, to: snapshot.week.to, totals, pages: pages.length, referenceCode, pdfStatus: 'ready' }))
    }
  } finally {
    reportDb.close()
    seeded.close()
  }
}

function copyRows(to, table, rows) {
  for (const row of rows) {
    const columns = Object.keys(row)
    to.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(key => '@' + key).join(', ')})`).run(row)
  }
}

app.whenReady().then(() => verify(process.argv[2], process.argv[3])).then(() => app.exit(0), error => {
  console.error(error)
  app.exit(1)
})
