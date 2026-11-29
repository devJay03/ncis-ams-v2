const assert = require('node:assert/strict')
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')
const { test } = require('node:test')
const JSZip = require('jszip')
const { openOjtTemplate } = require('../dist-electron/electron/ojt-weekly-docx')

test('weekly OJT Word copies retain all letterhead parts and the original page setup', async () => {
  const file = join(__dirname, '../docs/templates/attendance_report.docx')
  const bytes = await readFile(file)
  const original = await JSZip.loadAsync(bytes)
  const part = 'word/document.xml'
  const footerPart = 'word/footer1.xml'
  const document = await original.file(part).async('string')
  const section = document.slice(document.lastIndexOf('<w:sectPr'))
  const populate = await openOjtTemplate(bytes)
  const week = { from: '2026-11-23', to: '2026-11-27', status: 'Completed' }
  const issue = { generatedAt: '2026-11-28T04:02:03.000Z', referenceCode: 'EDP-1234-5678-9ABC' }
  const days = [
    { date: '2026-11-23', timeIn: '08:04:00', timeOut: '17:01:00', renderedSeconds: 32220, remarks: 'On Time' },
    { date: '2026-11-24', timeIn: '08:00:00', timeOut: null, renderedSeconds: null, remarks: 'Missing Time Out' },
    { date: '2026-11-25', timeIn: '00:00:00', timeOut: '12:00:00', renderedSeconds: 43200, remarks: 'On Time' },
    { date: '2026-11-26', timeIn: null, timeOut: null, renderedSeconds: null, remarks: 'Absent' },
    { date: '2026-11-27', timeIn: null, timeOut: null, renderedSeconds: null, remarks: 'Outside OJT roster' },
  ]
  const first = await JSZip.loadAsync(await populate(week, {
    attendeeId: 1, number: 'QA-001', name: 'A long OJT name with <angle brackets> & accents Peña', days: [...days].reverse(),
  }, issue))
  const second = await JSZip.loadAsync(await populate({ ...week, status: 'Ongoing' }, {
    attendeeId: 2, number: 'QA-002', name: 'Second attendee', days: [],
  }, issue))
  for (const [path, entry] of Object.entries(original.files)) {
    if (entry.dir || path === part || path === footerPart) continue
    assert.deepEqual(await first.file(path).async('nodebuffer'), await entry.async('nodebuffer'), path)
    assert.deepEqual(await second.file(path).async('nodebuffer'), await entry.async('nodebuffer'), path)
  }
  const firstXml = await first.file(part).async('string')
  assert(firstXml.startsWith(document.slice(0, document.indexOf('Name: OJT Name'))))
  assert(firstXml.endsWith(section))
  assert.match(firstXml, /QA-001/)
  assert.match(firstXml, /&lt;angle brackets&gt; &amp; accents Peña/)
  assert.match(firstXml, /Missing Time Out/)
  const table = firstXml.match(/<w:tbl>.*?<\/w:tbl>/s)[0]
  assert.deepEqual([...table.matchAll(/<w:t>([^<]*)<\/w:t>/g)].map(match => match[1]), [
    'Day', 'Date', 'Time In', 'Time Out', 'Remarks',
    'Monday', 'November 23, 2026', '8:04 AM', '5:01 PM', 'None',
    'Tuesday', 'November 24, 2026', '8:00 AM', 'Pending', 'Missing Time Out',
    'Wednesday', 'November 25, 2026', '12:00 AM', '12:00 PM', 'None',
    'Thursday', 'November 26, 2026', 'N/A', 'N/A', 'Absent',
    'Friday', 'November 27, 2026', 'N/A', 'N/A', 'Unregistered',
  ])
  assert.doesNotMatch(table, /<w:shd|Rendered Hours|Total|signature/)
  const secondXml = await second.file(part).async('string')
  assert.equal(secondXml.match(/<w:tr\s/g)?.length, 1)
  assert.doesNotMatch(secondXml, /QA-001|Missing Time Out/)
  const footer = await first.file(footerPart).async('string')
  assert.match(footer, /Generated at November 28, 2026, 12:02:03 PM/)
  assert.match(footer, /Reference Code: EDP-1234-5678-9ABC/)
  assert.equal(footer, await second.file(footerPart).async('string'))
  assert.deepEqual(await readFile(file), bytes)
})
