import { LoaderCircle, RotateCw, ScanLine } from 'lucide-react'
import type { ReaderStatus } from '../../shared/attendance'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

export function ScannerAlert({ status, retrying, retry }: {
  status: ReaderStatus
  retrying: boolean
  retry: () => void
}) {
  const checking = retrying || status.state === 'checking'

  return <section className="scanner-alert" aria-labelledby="scanner-title">
    <Card className="scanner-alert-card">
      <div className="scanner-alert-icon" aria-hidden="true"><ScanLine size={38} strokeWidth={1.5} /></div>
      <div className="scanner-alert-copy" role="status">
        <h2 id="scanner-title">
          {checking ? 'Checking for Scanner…' : status.state === 'missing' ? 'No Scanner Detected' : 'Scanner Unavailable'}
        </h2>
        {checking ? <p>Checking the ACS ACR122U USB reader.</p> : <>
          <p>Connect the ACS ACR122U to a USB port. If it is already plugged in, unplug it and reconnect it.</p>
          {status.error && <p>{status.error}</p>}
        </>}
      </div>
      <Button type="button" onClick={retry} disabled={checking}>
        {checking ? <LoaderCircle className="motion-safe:animate-spin" aria-hidden /> : <RotateCw aria-hidden />}
        {checking ? 'Checking Connection…' : 'Retry Connection'}
      </Button>
    </Card>
  </section>
}
