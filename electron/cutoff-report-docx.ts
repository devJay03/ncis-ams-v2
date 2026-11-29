import JSZip from 'jszip'
import { cutoffDates, type CutoffIssuance, type CutoffSnapshot } from '../shared/cutoff-report'
import { reportDateLabel } from '../shared/ojt-weekly'
import { fitWeekdayColumn, openReportFooter, populateAttendanceRow, replaceText, trimTrailingParagraphs } from './ojt-weekly-docx'

const documentPart = 'word/document.xml'
const footerPart = 'word/footer1.xml'
const label = 'Faculty & Staff'
const minutes = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 2 })

export async function openCutoffTemplate(source: Buffer) {
  const template = await JSZip.loadAsync(source)
  const [document, footer, styles] = await Promise.all([
    template.file(documentPart)?.async('string'),
    template.file(footerPart)?.async('string'),
    template.file('word/styles.xml')?.async('string'),
  ])
  const table = document?.match(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/)
  const [header, sample] = [...(table?.[0] ?? '').matchAll(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g)]
  const tableStart = table?.index ?? -1
  const sectionStart = document?.lastIndexOf('<w:sectPr') ?? -1
  const headerLabels = [...(header?.[0] ?? '').matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(match => match[1])
  if (!document || !table || !sample || sectionStart < tableStart + table[0].length ||
      !document.includes('>EDP ATTENDANCE</w:t>') || !template.file('word/header1.xml') ||
      headerLabels.join('|') !== 'Day|Date|Time In|Time Out|Remarks' ||
      [...sample[0].matchAll(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>/g)].length !== 5) {
    throw new Error('The Faculty & Staff Word template is missing the attendance table, title, letterhead, or page layout.')
  }
  const tableStartXml = fitWeekdayColumn(table[0].slice(0, sample.index))
  // Tighten line spacing so a 16-day cutoff with wrapped remarks fits above the footer.
  const attendanceRow = fitWeekdayColumn(sample[0]).replace(/\s+w14:(?:paraId|textId)="[^"]*"/g, '')
    .replaceAll('w:line="360" w:lineRule="auto"', 'w:line="276" w:lineRule="auto"')
  const remarksCellStart = attendanceRow.lastIndexOf('<w:tc>')
  const compactRemarksRow = attendanceRow.slice(0, remarksCellStart) +
    attendanceRow.slice(remarksCellStart).replace(/<w:sz(Cs)? w:val="24"/g, (_, complexScript = '') =>
      `<w:sz${complexScript} w:val="20"`)
  const endParagraphs = trimTrailingParagraphs(document.slice(tableStart + table[0].length, sectionStart))
  const populateFooter = openReportFooter(footer, styles, label)

  return async (period: CutoffSnapshot['period'], sheet: CutoffSnapshot['sheets'][number],
    issue: Pick<CutoffIssuance, 'generatedAt' | 'referenceCode'>) => {
    let before = document.slice(0, tableStart)
    const types = [...new Set(sheet.days.map(day => day.attendeeType))].sort().join(' / ')
    const fields = [
      ['Faculty/Staffs Name', sheet.name],
      ['ID Number: ID number', `ID Number: ${sheet.number}`],
      ['Period: November 23, 2026 to November 27, 2026',
        `Period: ${reportDateLabel(period.from)} to ${reportDateLabel(period.to)}`],
      ['Type: Faculy/Staffs', `Type: ${types}`],
      ['Late (in Mins):', `Late (in Mins): ${minutes.format(sheet.lateMilliseconds / 60_000)}`],
      ['Undertime (in Mins)', `Undertime (in Mins): ${minutes.format(sheet.undertimeMilliseconds / 60_000)}`],
      ['Absents (days)', `Absents (days): ${sheet.absences}`],
    ]
    for (const [token, value] of fields) before = replaceText(before, token, value, label)

    const daysByDate = new Map(sheet.days.map(day => [day.date, day]))
    const rows = cutoffDates(period).map(date => {
      const day = daysByDate.get(date) ?? {
        date, timeIn: null, timeOut: null, renderedSeconds: null, remarks: 'Unregistered',
      }
      return populateAttendanceRow(day.remarks.startsWith('Time Out precedes Time In') ? compactRemarksRow : attendanceRow, day)
    })
    template.file(footerPart, populateFooter(issue), { createFolders: false })
    template.file(documentPart, before + tableStartXml + rows.join('') + '</w:tbl>' + endParagraphs +
      document.slice(sectionStart), { createFolders: false })
    return template.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  }
}
