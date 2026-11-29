import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Download, Eye, Search } from 'lucide-react'
import type { AttendanceApi } from '../shared/attendance'
import { cutoffReportType, type ReportVerification } from '../shared/cutoff-report'
import { generationLabel, ojtReportType, reportDateLabel } from '../shared/ojt-weekly'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorText } from '@/lib/utils'

export function OjtVerificationDialog({ api, onClose }: { api: AttendanceApi; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const referenceInput = useRef<HTMLInputElement>(null)
  const [reference, setReference] = useState('')
  const [result, setResult] = useState<ReportVerification | null>(null)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState<'search' | 'view' | 'download' | null>(null)

  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) {
      dialog.current.showModal()
      referenceInput.current?.focus()
    }
  }, [])

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || !reference.trim()) return
    setResult(null)
    setFeedback('')
    setError('')
    setPending('search')
    try {
      const match = await api.verifyOjtReport(reference)
      setResult(match)
      setFeedback(match ? 'Matching issuance found.' : 'No issued report matches that reference code.')
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setPending(null)
    }
  }

  async function openOriginal(action: 'view' | 'download') {
    if (!result || pending) return
    setError('')
    setPending(action)
    try {
      if (action === 'view') await api.viewIssuedOjtPdf(result.referenceCode)
      else if (await api.downloadIssuedOjtPdf(result.referenceCode)) setFeedback('Original PDF saved.')
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setPending(null)
    }
  }

  return <dialog className="report-verification" ref={dialog} aria-labelledby="report-verification-title"
    onClose={onClose}>
    <div className="editor-heading">
      <h2 id="report-verification-title">Verify Report</h2>
      <Button variant="secondary" onClick={() => dialog.current?.close()}>Close</Button>
    </div>
    <p className="subtle">A match confirms an issuance stored in this app. Compare the original PDF with your copy.</p>
    <form className="report-verification-search" onSubmit={event => void search(event)}>
      <label className="form-label">Reference code
        <Input ref={referenceInput} required maxLength={80} value={reference} placeholder="EDP-XXXX-XXXX-XXXX"
          spellCheck={false} autoCapitalize="characters" readOnly={Boolean(pending)}
          onChange={event => { setReference(event.target.value); setResult(null); setFeedback(''); setError('') }} />
      </label>
      <Button type="submit" disabled={!reference.trim() || Boolean(pending)}>
        <Search aria-hidden />{pending === 'search' ? 'Searching…' : 'Search'}
      </Button>
    </form>
    {feedback && <p role="status">{feedback}</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {result && <>
      <dl className="report-verification-details">
        <dt>Reference code</dt><dd><strong>{result.referenceCode}</strong></dd>
        <dt>Generated at</dt><dd><time dateTime={result.generatedAt}>{generationLabel(result.generatedAt)}</time> (Manila)</dd>
        <dt>Reporting period</dt><dd>{reportDateLabel(result.from)} to {reportDateLabel(result.to)}</dd>
        <dt>Report type</dt><dd>{'filter' in result ? cutoffReportType : ojtReportType}</dd>
        {'filter' in result
          ? <><dt>Attendee type</dt><dd>{result.filter}</dd><dt>Attendee count</dt><dd>{result.attendeeCount}</dd></>
          : <><dt>OJT count</dt><dd>{result.ojtCount}</dd></>}
      </dl>
      {result.pdfStatus !== 'ready' && <p className="inline-error" role="alert">{result.pdfStatus === 'missing'
        ? 'The original PDF is missing from this issued report.' : 'The stored PDF failed its integrity check.'}</p>}
      <div className="editor-actions report-verification-actions">
        <Button disabled={Boolean(pending) || result.pdfStatus !== 'ready'} onClick={() => void openOriginal('view')}>
          <Eye aria-hidden />{pending === 'view' ? 'Opening…' : 'View PDF'}
        </Button>
        <Button variant="secondary" disabled={Boolean(pending) || result.pdfStatus !== 'ready'} onClick={() => void openOriginal('download')}>
          <Download aria-hidden />{pending === 'download' ? 'Saving…' : 'Download PDF'}
        </Button>
      </div>
    </>}
  </dialog>
}
