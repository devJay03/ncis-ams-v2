import { createHash, randomBytes } from 'node:crypto'
import type Database from 'better-sqlite3'
import { z } from 'zod'
import { eventTypes } from '../shared/calendar-event'
import { cutoffAttendeeTypes, cutoffDates, cutoffFilters, isCutoffRange, type CutoffFilter, type CutoffIssuance,
  type CutoffSnapshot, type ReportVerification } from '../shared/cutoff-report'
import { referenceAlphabet, referencePattern, type OjtIssuance, type OjtReportSnapshot, type OjtVerification } from '../shared/ojt-weekly'

const issuanceFields = `reference_code AS referenceCode, generated_at AS generatedAt,
  period_from AS "from", period_to AS "to", ojt_count AS ojtCount`
type StoredIssuance = OjtIssuance & { pdf: Buffer; pdfSha256: string; filter: CutoffFilter | null }

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export function newOjtReference() {
  const symbols = [...randomBytes(12)].map(byte => referenceAlphabet[byte & 31]).join('')
  return `EDP-${symbols.slice(0, 4)}-${symbols.slice(4, 8)}-${symbols.slice(8)}`
}

export function issuedPdfStatus(pdf: Buffer, digest: string): OjtVerification['pdfStatus'] {
  if (!pdf.length) return 'missing'
  return pdf.subarray(0, 5).toString('ascii') === '%PDF-' && sha256(pdf) === digest ? 'ready' : 'corrupt'
}

const periodSchema = z.strictObject({
  from: z.iso.date(), to: z.iso.date(), status: z.enum(['Ongoing', 'Completed']), coverageFrom: z.iso.date().optional(),
}).refine(({ from, to, coverageFrom }) => !coverageFrom || (coverageFrom >= from && coverageFrom <= to))
const attendeeFields = { attendeeId: z.number().int(), name: z.string(), number: z.string() }
const daySchema = z.strictObject({
  date: z.iso.date(), timeIn: z.iso.time({ precision: 0 }).nullable(), timeOut: z.iso.time({ precision: 0 }).nullable(),
  remarks: z.string(), renderedSeconds: z.number().int().nonnegative().nullable(),
  requiredSeconds: z.number().int().nonnegative().optional(),
  excuse: z.strictObject({
    events: z.array(z.strictObject({
      id: z.number().int(), name: z.string(), type: z.enum(eventTypes),
      startDate: z.iso.date(), endDate: z.iso.date(),
      startTime: z.iso.time({ precision: 0 }).nullable(), endTime: z.iso.time({ precision: 0 }).nullable(),
      isTest: z.literal(false),
    })),
    requiredSeconds: z.number().int().nonnegative(), excusedSeconds: z.number().int().positive(),
    periods: z.array(z.strictObject({ from: z.iso.time({ precision: 0 }), to: z.iso.time({ precision: 0 }) })),
  }).optional(),
})
const snapshotSchema = z.strictObject({
  week: periodSchema,
  sheets: z.array(z.strictObject({
    ...attendeeFields,
    days: z.array(daySchema).max(5),
  })).nonempty(),
})
const cutoffSnapshotSchema = z.strictObject({
  period: periodSchema,
  filter: z.enum(cutoffFilters),
  sheets: z.array(z.strictObject({
    ...attendeeFields,
    days: z.array(daySchema.extend({ attendeeType: z.enum(cutoffAttendeeTypes) })).min(1).max(16),
    lateMilliseconds: z.number().int().nonnegative(),
    undertimeMilliseconds: z.number().int().nonnegative(),
    absences: z.number().int().nonnegative(),
  })).nonempty(),
})

export function validateIssuedOjtSnapshot(snapshot: string, from: string, to: string, count: number) {
  const data = snapshotSchema.parse(JSON.parse(snapshot))
  const firstDate = data.week.coverageFrom ?? from
  if (data.week.from !== from || data.week.to !== to || data.sheets.length !== count ||
      data.sheets.some(sheet => sheet.days.some((day, index) =>
        day.date < firstDate || day.date > to || (index > 0 && day.date <= sheet.days[index - 1].date)))) {
    throw new Error('The issued report snapshot does not match the reporting period or OJT count.')
  }
}

export function validateIssuedReportSnapshot(snapshot: string, from: string, to: string, count: number) {
  if (!isCutoffRange(from, to)) return validateIssuedOjtSnapshot(snapshot, from, to, count)
  const { period, filter, sheets } = cutoffSnapshotSchema.parse(JSON.parse(snapshot))
  const firstDate = period.coverageFrom ?? from
  const dayCount = cutoffDates(period).length
  if (period.from !== from || period.to !== to || sheets.length !== count ||
      new Set(sheets.map(sheet => sheet.attendeeId)).size !== count ||
      sheets.some(sheet => (filter === 'All' && sheet.days.length !== dayCount) ||
        sheet.absences !== sheet.days.filter(day => day.remarks === 'Absent').length ||
        sheet.days.some((day, index) => day.date < firstDate || day.date > to ||
          (index > 0 && day.date <= sheet.days[index - 1].date) || (filter !== 'All' && day.attendeeType !== filter)))) {
    throw new Error('The issued report snapshot does not match the cutoff or attendee count.')
  }
}

function issuanceMetadata({ pdf, pdfSha256, filter, ojtCount, ...issuance }: StoredIssuance): OjtIssuance | CutoffIssuance {
  return filter ? { ...issuance, filter, attendeeCount: ojtCount } : { ...issuance, ojtCount }
}

export class IssuedOjtReports {
  constructor(private readonly db: Database.Database) {}

  save(referenceCode: string, generatedAt: string, snapshot: OjtReportSnapshot, templateVersion: string, pdfBytes: Uint8Array) {
    const { from, to } = snapshot.week
    const ojtCount = snapshot.sheets.length
    const snapshotJson = JSON.stringify(snapshot)
    validateIssuedOjtSnapshot(snapshotJson, from, to, ojtCount)
    return this.store({ referenceCode, generatedAt, from, to, ojtCount }, snapshotJson, templateVersion, pdfBytes)
  }

  saveCutoff(referenceCode: string, generatedAt: string, snapshot: CutoffSnapshot, templateVersion: string, pdfBytes: Uint8Array) {
    const { from, to } = snapshot.period
    const attendeeCount = snapshot.sheets.length
    const snapshotJson = JSON.stringify(snapshot)
    if (!isCutoffRange(from, to)) throw new Error('Invalid attendance cutoff.')
    validateIssuedReportSnapshot(snapshotJson, from, to, attendeeCount)
    const saved = this.store({ referenceCode, generatedAt, from, to, ojtCount: attendeeCount }, snapshotJson, templateVersion, pdfBytes)
    return saved && { referenceCode, generatedAt, from, to, attendeeCount, filter: snapshot.filter }
  }

  private store({ referenceCode, generatedAt, from, to, ojtCount }: OjtIssuance,
    snapshotJson: string, templateVersion: string, pdfBytes: Uint8Array) {
    const pdf = Buffer.from(pdfBytes)
    const pdfSha256 = sha256(pdf)
    if (issuedPdfStatus(pdf, pdfSha256) !== 'ready') throw new Error('The generated report is not a valid PDF.')
    return this.db.prepare(`
      INSERT INTO issued_reports (reference_code, generated_at, period_from, period_to, ojt_count, snapshot, template_version, pdf_sha256, pdf)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (reference_code) DO NOTHING
      RETURNING ${issuanceFields}
    `).get(referenceCode, generatedAt, from, to, ojtCount, snapshotJson, templateVersion, pdfSha256, pdf) as OjtIssuance | undefined
  }

  private find(reference: string) {
    const code = reference.trim().toUpperCase()
    if (!referencePattern.test(code)) return undefined
    return this.db.prepare(`
      SELECT ${issuanceFields}, json_extract(snapshot, '$.filter') AS filter, pdf, pdf_sha256 AS pdfSha256
      FROM issued_reports WHERE reference_code = ?
    `).get(code) as StoredIssuance | undefined
  }

  verify(reference: string): ReportVerification | null {
    const row = this.find(reference)
    if (!row) return null
    return { ...issuanceMetadata(row), pdfStatus: issuedPdfStatus(row.pdf, row.pdfSha256) }
  }

  original(reference: string) {
    const row = this.find(reference)
    if (!row) throw new Error('No issued report matches that reference code.')
    const { pdf, pdfSha256 } = row
    const status = issuedPdfStatus(pdf, pdfSha256)
    if (status === 'missing') throw new Error('The original PDF is missing from this issued report.')
    if (status === 'corrupt') throw new Error('The stored PDF failed its integrity check.')
    return { issuance: issuanceMetadata(row), pdf }
  }
}
