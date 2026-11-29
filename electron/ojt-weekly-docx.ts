import JSZip from 'jszip'
import { generationLabel, reportDateLabel, reportDayLabel, reportTimes, type OjtIssuance, type OjtSheet, type OjtWeek } from '../shared/ojt-weekly'

const documentPart = 'word/document.xml'
const footerPart = 'word/footer1.xml'
const xmlText = (value: string) => value.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export function replaceText(xml: string, token: string, text: string, label = 'OJT') {
  const marker = `>${token}</w:t>`
  if (!xml.includes(marker)) throw new Error(`An expected field is missing from the ${label} Word template.`)
  return xml.replace(marker, () => `>${xmlText(text)}</w:t>`)
}

const refLabel = /<w:t xml:space="preserve">\s+Reference Code:<\/w:t>/
const footerParagraphStyle = '<w:pStyle w:val="Footer"/>'
type ReportIssue = Pick<OjtIssuance, 'generatedAt' | 'referenceCode'>

export function openReportFooter(footer: string | undefined, styles: string | undefined, label: string) {
  const footerStyle = styles?.match(/<w:style\b[^>]*\bw:styleId="Footer">[\s\S]*?<\/w:style>/)?.[0]
  const centerTab = footerStyle?.match(/<w:tab w:val="center" w:pos="(\d+)"\/>/)?.[1]
  const rightTab = footerStyle?.match(/<w:tab w:val="right" w:pos="(\d+)"\/>/)?.[1]
  if (!footer || !centerTab || !rightTab || !refLabel.test(footer) || !footer.includes(footerParagraphStyle)) {
    throw new Error(`The ${label} Word template is missing the report footer.`)
  }
  return (issue: ReportIssue) => replaceText(footer, 'Generated at date and time', `Generated at ${generationLabel(issue.generatedAt)}`, label)
    .replace(refLabel, `<w:t>Reference Code: ${xmlText(issue.referenceCode)}</w:t>`)
    .replace(footerParagraphStyle, `${footerParagraphStyle}<w:tabs><w:tab w:val="clear" w:pos="${centerTab}"/></w:tabs>`)
}

export function populateAttendanceRow(row: string, day: OjtSheet['days'][number]) {
  const remarks = day.remarks === 'Outside OJT roster' || day.remarks === 'Outside Faculty & Staff roster'
    ? 'Unregistered' : day.remarks
  const fields = [reportDayLabel(day.date), reportDateLabel(day.date), ...reportTimes(day),
    !remarks || remarks === 'On Time' || remarks === 'Present' ? 'None' : remarks]
  let index = 0
  return row.replace(/(<w:t(?:\s[^>]*)?>)[^<]*(<\/w:t>)/g, (_original, open: string, close: string) =>
    open + xmlText(fields[index++]) + close)
}

export function trimTrailingParagraphs(tail: string) {
  let keptBlank = false
  return tail.replace(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g, paragraph => {
    if (/<w:(?:t|drawing|pict)(?:\s|>)/.test(paragraph)) return paragraph
    if (keptBlank) return ''
    keptBlank = true
    return paragraph
  })
}

export function fitWeekdayColumn(xml: string) {
  // Move 10 points from Date to Day so Wednesday stays on one line.
  const positions = { gridCol: 0, tcW: 0 }
  return xml.replace(/(<w:(gridCol|tcW) w:w=")(\d+)(")/g,
    (element: string, opening: string, tag: keyof typeof positions, width: string, closing: string) => {
      const index = positions[tag]++
      if (index > 1) return element
      return opening + (Number(width) + (index === 0 ? 200 : -200)) + closing
    })
}

export async function openOjtTemplate(source: Buffer) {
  const template = await JSZip.loadAsync(source)
  const [document, footer, styles] = await Promise.all([
    template.file(documentPart)?.async('string'),
    template.file(footerPart)?.async('string'),
    template.file('word/styles.xml')?.async('string'),
  ])
  const table = document?.match(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/)
  const tableStart = table?.index ?? -1
  const rows = [...(table?.[0] ?? '').matchAll(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g)]
  const [header, sample] = rows
  const sectionStart = document?.lastIndexOf('<w:sectPr') ?? -1
  if (!document || !table || !header || !sample || sectionStart < tableStart ||
      !document.includes('>EDP ATTENDANCE</w:t>') || !template.file('word/header1.xml')) {
    throw new Error('The Word template is missing the OJT table, title, letterhead, footer, or page layout.')
  }

  const headerLabels = [...header[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(match => match[1])
  const sampleLabels = [...sample[0].matchAll(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>/g)]
  if (headerLabels.join('|') !== 'Day|Date|Time In|Time Out|Remarks' || sampleLabels.length !== 5) {
    throw new Error('The OJT Word template does not contain the expected attendance columns.')
  }
  const tableStartXml = fitWeekdayColumn(table[0].slice(0, sample.index))
  const attendanceRow = fitWeekdayColumn(sample[0]).replace(/\s+w14:(?:paraId|textId)="[^"]*"/g, '')
  const tail = document.slice(tableStart + table[0].length, sectionStart)
  // Keep the template's end-of-table paragraph and any authored text. Its surplus
  // empty paragraphs would push a full five-row sheet onto another page.
  const endParagraphs = trimTrailingParagraphs(tail)
  const populateFooter = openReportFooter(footer, styles, 'OJT')

  return async (week: OjtWeek, sheet: OjtSheet, issue: Pick<OjtIssuance, 'generatedAt' | 'referenceCode'>) => {
    let before = document.slice(0, tableStart)
    before = replaceText(before, 'Name: OJT Name', `Name: ${sheet.name}`)
    before = replaceText(before, 'ID Number: ID number', `ID Number: ${sheet.number}`)
    before = replaceText(before, 'Period: November 23, 2026 to November 27, 2026',
      `Period: ${reportDateLabel(week.from)} to ${reportDateLabel(week.to)}`)
    const attendanceRows = [...sheet.days].sort((left, right) => left.date.localeCompare(right.date))
      .map(day => populateAttendanceRow(attendanceRow, day))
    template.file(footerPart, populateFooter(issue), { createFolders: false })
    template.file(documentPart,
      before + tableStartXml + attendanceRows.join('') + '</w:tbl>' + endParagraphs + document.slice(sectionStart),
      { createFolders: false })
    return template.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  }
}
