import { EventEmitter } from 'node:events'
import type { ReaderStatus } from '../shared/attendance'

type Device = EventEmitter & {
  reader: { name: string; close?(): void }
  autoProcessing: boolean
  transmit(command: Buffer, maxResponseLength: number): Promise<Buffer>
}
type Pcsc = EventEmitter & { close(): void }

export class CardReader {
  private context: Pcsc | null = null
  private readonly devices = new Set<Device>()
  private error: string | null = null
  private retry: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly changed: () => void,
    private readonly beginTap: () => (uid: string | null) => void,
  ) {}

  get status(): ReaderStatus {
    return { names: [...this.devices].map(device => device.reader.name), error: this.error }
  }

  connect() {
    this.close()
    this.error = null
    try {
      const { NFC } = require('nfc-pcsc') as { NFC: new () => Pcsc }
      const context = new NFC()
      this.context = context
      context.on('reader', (device: Device) => {
        if (this.context !== context) return
        this.devices.add(device)
        this.error = null
        device.autoProcessing = false
        device.on('card', async () => {
          const finishTap = this.beginTap()
          let uid: string | null = null
          try {
            // ACS PC/SC GET DATA returns the UID followed by the two-byte status word.
            const response = await device.transmit(Buffer.from([0xff, 0xca, 0x00, 0x00, 0x00]), 32)
            if (response.length > 2 && response.readUInt16BE(response.length - 2) === 0x9000) {
              uid = response.subarray(0, -2).toString('hex').toUpperCase()
            }
          } catch (error) {
            console.warn('Could not read card UID', error)
          }
          if (this.devices.has(device)) finishTap(uid)
        })
        device.on('error', (error: Error) => {
          if (!this.devices.has(device)) return
          console.warn('PC/SC reader error', error.message)
          this.beginTap()(null)
        })
        device.on('end', () => {
          if (this.devices.delete(device)) this.changed()
        })
        this.changed()
      })
      context.on('error', (error: Error) => {
        if (this.context !== context) return
        console.warn('PC/SC service error', error.message)
        this.close()
        this.retryService()
      })
    } catch (error) {
      console.error('Could not initialize PC/SC', error)
      if (error instanceof Error && error.message.startsWith('SCardEstablishContext')) {
        this.retryService()
        return
      }
      this.error = 'The card reader could not initialize. Reconnect it and try again.'
    }
    this.changed()
  }

  private retryService() {
    this.error = 'Windows PC/SC is unavailable. Connect the reader or check the Windows Smart Card service.'
    this.changed()
    this.retry = setTimeout(() => this.connect(), 5000)
  }

  close() {
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    const context = this.context
    this.context = null
    const devices = [...this.devices]
    this.devices.clear()
    for (const device of devices) {
      try {
        device.reader.close?.()
      } catch (error) {
        console.warn('Could not close the PC/SC reader', error)
      }
    }
    try {
      context?.close()
    } catch (error) {
      console.warn('Could not close the PC/SC context', error)
    }
  }
}
