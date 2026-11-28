import { Nfc, RotateCw, Usb } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { formatAttendanceTime } from '../shared/attendance-time'
import type { PageProps } from './app'
import { EmptyState } from '@/components/empty-state'
import { PageBanner } from '@/components/desktop-layout'

export function ReaderPage({ state, api, run, busy }: PageProps) {
  const { reader, readerTaps } = state
  return <>
    <PageBanner title="Reader diagnostics" subtitle="Check the USB reader connection and test student ID cards."
      action={<Button variant="outline" disabled={busy} onClick={() => void run(() => api.reconnectReader())}><RotateCw aria-hidden /> Reconnect reader</Button>} />
    <Card className="editor">
      <div className="panel-heading">
        <span className="panel-icon"><Usb size={20} aria-hidden /></span>
        <div><h2>Reader status</h2><p>{reader.names.length ? reader.names.join(', ') : 'No PC/SC reader detected'}</p></div>
        <span className={reader.names.length ? 'pill pill-green status-right' : 'pill status-right'}><i />{reader.names.length ? 'Connected' : 'Disconnected'}</span>
      </div>
      <p className="subtle reader-help">{reader.error ?? 'The ACS ACR122U supports compatible 13.56 MHz cards. Remove and tap the same card several times, then compare its UIDs below.'}</p>
    </Card>
    <Card>
      <div className="table-toolbar"><div><h2>Recent reader taps</h2><p>Last 10 scans since the app opened</p></div></div>
      {readerTaps.length ? <div className="table-scroll"><table>
        <thead><tr><th>Card UID</th><th>Read time</th></tr></thead>
        <tbody>{readerTaps.map((tap, index) => <tr key={`${tap.tappedAt}/${index}`}>
          <td>{tap.uid ? <code>{tap.uid}</code> : 'UID could not be read'}</td>
          <td><time dateTime={tap.tappedAt}>{formatAttendanceTime(new Date(tap.tappedAt), { seconds: true })}</time></td>
        </tr>)}</tbody>
      </table></div> : <EmptyState icon={<Nfc size={22} aria-hidden />} title="No card taps yet" description="Connect the reader and tap a card to display its UID here." />}
    </Card>
  </>
}
