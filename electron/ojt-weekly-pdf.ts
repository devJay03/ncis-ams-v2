import { app } from 'electron'
import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { PDFDocument } from 'pdf-lib'
import { ojtReportType, type OjtIssuance, type OjtReportSnapshot } from '../shared/ojt-weekly'
import { openOjtTemplate } from './ojt-weekly-docx'
import { sha256 } from './issued-ojt-reports'

const execute = promisify(execFile)
const devRoot = join(__dirname, '../..')
const batchSize = 40

export function ojtPdfFilename(week: Pick<OjtIssuance, 'from' | 'to'>) {
  return `OJT_Attendance_${week.from}_to_${week.to}.pdf`
}

export async function printOjtWeeklyReport(report: OjtReportSnapshot, issue: Pick<OjtIssuance, 'referenceCode' | 'generatedAt'>) {
  if (!report.sheets.length) throw new Error('There are no eligible OJTs to export for this reporting week.')
  return printWordAttendance('attendance_report.docx', ojtReportType, 'OJT', report.sheets, issue.generatedAt, async source => {
    const populateTemplate = await openOjtTemplate(source)
    return sheet => populateTemplate(report.week, sheet, issue)
  })
}

export async function printWordAttendance<Sheet>(templateName: string, title: string, label: string, sheets: Sheet[],
  generatedAt: string, openTemplate: (source: Buffer) => Promise<(sheet: Sheet) => Promise<Buffer>>) {
  const templatePath = app.isPackaged
    ? join(process.resourcesPath, 'templates', templateName) : join(devRoot, 'docs', 'templates', templateName)
  const converter = join(app.isPackaged
    ? join(process.resourcesPath, 'ojt-converter') : join(devRoot, 'build', 'ojt-converter', 'runtime'), 'program', 'soffice.com')
  const source = await readFile(templatePath).catch(() => {
    throw new Error(`The ${label} Word template is unavailable. Repair the app installation or restore the development template.`)
  })
  const populateTemplate = await openTemplate(source).catch(error => {
    console.error(`Could not open the ${label} Word template`, error)
    throw new Error(`The ${label} Word template could not be opened. Restore the original attendance report template.`)
  })
  await access(converter).catch(() => {
    throw new Error('The bundled OJT PDF converter is unavailable. Repair the app installation or run npm run prepare:ojt-converter for development.')
  })
  const directory = await mkdtemp(join(tmpdir(), 'ncis-ojt-'))
  try {
    const merged = await PDFDocument.create()
    merged.setTitle(title)
    merged.setCreationDate(new Date(generatedAt))
    // The report model already sorts sheets by attendee name, then ID.
    for (let offset = 0; offset < sheets.length; offset += batchSize) {
      const docs: string[] = []
      for (const [index, sheet] of sheets.slice(offset, offset + batchSize).entries()) {
        const file = join(directory, `sheet-${offset + index + 1}.docx`)
        await writeFile(file, await populateTemplate(sheet))
        docs.push(file)
      }
      try {
        await execute(converter, [
          `-env:UserInstallation=${pathToFileURL(join(directory, 'profile')).href}`,
          '--headless', '--norestore', '--nodefault', '--convert-to', 'pdf:writer_pdf_Export', '--outdir', directory, ...docs,
        ], { windowsHide: true, timeout: 180_000 })
      } catch (error) {
        console.error(`Bundled ${label} PDF conversion failed`, error)
        throw new Error(label === 'OJT' ? 'The bundled converter could not create the OJT weekly PDF.' :
          `The bundled converter could not create the ${label} cutoff PDF.`)
      }
      for (const doc of docs) {
        const output = join(directory, basename(doc, '.docx') + '.pdf')
        const pdf = await readFile(output).then(bytes => PDFDocument.load(bytes)).catch(() => {
          throw new Error(`The converter did not produce a readable PDF for every ${label === 'OJT' ? 'OJT' : 'attendee'}. No report was saved.`)
        })
        if (pdf.getPageCount() !== 1) {
          throw new Error(`An ${label === 'OJT' ? 'OJT ' : ''}attendance sheet did not fit on one page. No report was saved.`)
        }
        const [page] = await merged.copyPages(pdf, [0])
        merged.addPage(page)
      }
    }
    return { pdf: await merged.save(), templateVersion: sha256(source) }
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5 }).catch(error => {
      console.error(`Could not clean up temporary ${label} report files`, error)
    })
  }
}
