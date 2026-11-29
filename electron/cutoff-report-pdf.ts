import { cutoffReportType, type CutoffIssuance, type CutoffSnapshot } from '../shared/cutoff-report'
import { openCutoffTemplate } from './cutoff-report-docx'
import { printWordAttendance } from './ojt-weekly-pdf'

export function printCutoffAttendance(report: CutoffSnapshot, issue: Pick<CutoffIssuance, 'referenceCode' | 'generatedAt'>) {
  if (!report.sheets.length) throw new Error('There are no eligible faculty or staff to export for this cutoff.')
  return printWordAttendance('faculty_staffs_attendance_report.docx', cutoffReportType, 'Faculty & Staff',
    report.sheets, issue.generatedAt, async source => {
      const populate = await openCutoffTemplate(source)
      return sheet => populate(report.period, sheet, issue)
    })
}
