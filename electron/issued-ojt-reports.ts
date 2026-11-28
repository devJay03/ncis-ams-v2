import { createHash, randomBytes } from 'node:crypto'
import type Database from 'better-sqlite3'
import { z } from 'zod'
import { eventTypes } from '../shared/calendar-event'
import { referenceAlphabet, referencePattern, type OjtIssuance, type OjtReportSnapshot, type OjtVerification } from '../shared/ojt-weekly'

const issuanceFields = `reference_code AS referenceCode, generated_at AS generatedAt,
  period_from AS "from", period_to AS "to", ojt_count AS ojtCount`
type StoredIssuance = OjtIssuance & { pdf: Buffer; pdfSha256: string }

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export function newOjtReference() {
  const symbols = [...randomBytes(12)].map(byte => referenceAlphabet[byte & 31]).join('')
  return `EDP-${symbols.slice(0, 4)}-${symbols.slice(4, 8)}-${symbols.slice(8)}`
}

export function issuedPdfStatus(pdf: Buffer, digest: string): OjtVerification['pdfStatus'] {
  if (!pdf.length) return 'missing'
  return pdf.subarray(0, 5).toString('ascii') === '%PDF-' && sha256(pdf) === digest ? 'ready' : 'corrupt'
}

const snapshotSchema = z.strictObject({
  week: z.strictObject({ from: z.iso.date(), to: z.iso.date(), status: z.enum(['Ongoing', 'Completed']) }),
  sheets: z.array(z.strictObject({
    attendeeId: z.number().int(), name: z.string(), number: z.string(),
    days: z.array(z.strictObject({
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
    })).max(5),
  })).nonempty(),
})

export function validateIssuedOjtSnapshot(snapshot: string, from: string, to: string, count: number) {
  const data = snapshotSchema.parse(JSON.parse(snapshot))
  if (data.week.from !== from || data.week.to !== to || data.sheets.length !== count ||
      data.sheets.some(sheet => sheet.days.some((day, index) =>
        day.date < from || day.date > to || (index > 0 && day.date <= sheet.days[index - 1].date)))) {
    throw new Error('The issued report snapshot does not match the reporting period or OJT count.')
  }
}

export class IssuedOjtReports {
  constructor(private readonly db: Database.Database) {}

  save(referenceCode: string, generatedAt: string, snapshot: OjtReportSnapshot, templateVersion: string, pdfBytes: Uint8Array) {
    const pdf = Buffer.from(pdfBytes)
    const pdfSha256 = sha256(pdf)
    if (issuedPdfStatus(pdf, pdfSha256) !== 'ready') throw new Error('The generated report is not a valid PDF.')
    const { from, to } = snapshot.week
    const ojtCount = snapshot.sheets.length
    const snapshotJson = JSON.stringify(snapshot)
    validateIssuedOjtSnapshot(snapshotJson, from, to, ojtCount)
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
      SELECT ${issuanceFields}, pdf, pdf_sha256 AS pdfSha256 FROM issued_reports WHERE reference_code = ?
    `).get(code) as StoredIssuance | undefined
  }

  verify(reference: string): OjtVerification | null {
    const row = this.find(reference)
    if (!row) return null
    const { pdf, pdfSha256, ...issuance } = row
    return { ...issuance, pdfStatus: issuedPdfStatus(pdf, pdfSha256) }
  }

  original(reference: string) {
    const row = this.find(reference)
    if (!row) throw new Error('No issued report matches that reference code.')
    const { pdf, pdfSha256, ...issuance } = row
    const status = issuedPdfStatus(pdf, pdfSha256)
    if (status === 'missing') throw new Error('The original PDF is missing from this issued report.')
    if (status === 'corrupt') throw new Error('The stored PDF failed its integrity check.')
    return { issuance, pdf }
  }
}
