import type { EventEmitter } from 'node:events'
import type { ReaderStatus } from '../shared/attendance'

type NativeReader = EventEmitter & {
  name: string
  SCARD_STATE_IGNORE: number
  SCARD_STATE_UNKNOWN: number
  SCARD_STATE_UNAVAILABLE: number
  SCARD_STATE_EMPTY: number
  SCARD_STATE_PRESENT: number
  SCARD_STATE_EXCLUSIVE: number
  close(): void
}
type Device = EventEmitter & {
  reader: NativeReader
  autoProcessing: boolean
  transmit(command: Buffer, maxResponseLength: number): Promise<Buffer>
}
type Pcsc = EventEmitter & { readers: Record<string, NativeReader>; close(): void }
type TrackedDevice = { ready: boolean; unavailable: boolean; unsubscribe: () => void }

const checking: ReaderStatus = { state: 'checking', names: [], error: null }
const missing: ReaderStatus = { state: 'missing', names: [], error: null }
const readerError = 'Windows detected the ACR122U but could not use it.'
const serviceError = 'Windows Smart Card service is unavailable. Check the service and try again.'
const initializationError = 'Windows could not initialize PC/SC. Check the reader and try again.'
const serviceBackoff = [2000, 5000, 10_000, 20_000, 30_000]
const uidCommand = Buffer.from([0xff, 0xca, 0x00, 0x00, 0x00])
const ignoreError = () => {}

function pcscCode(error: unknown): string | undefined {
  if (!(error instanceof Error)) return
  const { previous } = error as Error & { previous?: unknown }
  return /\b0x801000([0-9a-f]{2})\b/i.exec(error.message)?.[1].toLowerCase() ?? pcscCode(previous)
}

export class CardReader {
  private context: Pcsc | undefined
  private contextFailed = false
  private stopped = false
  private reportedFailure: 'service' | 'context' | undefined
  private readonly devices = new Map<Device, TrackedDevice>()
  private current: ReaderStatus = checking
  private discoveryTimer: ReturnType<typeof setTimeout> | undefined
  private serviceTimer: ReturnType<typeof setTimeout> | undefined
  private serviceAttempts = 0
  private retryAfter = 0
  private recovery: Promise<ReaderStatus> | undefined

  constructor(
    private readonly changed: (status: ReaderStatus) => void,
    private readonly beginTap: () => ((uid: string | null) => void) | undefined,
  ) {}

  get status(): ReaderStatus {
    return this.current
  }

  start() {
    if (this.stopped || this.context || this.recovery || this.reportedFailure) return
    this.openContext()
  }

  retry(): Promise<ReaderStatus> {
    if (this.recovery) return this.recovery
    if (this.stopped || (this.context && !this.contextFailed)) return Promise.resolve(this.status)

    clearTimeout(this.serviceTimer)
    this.serviceTimer = undefined
    this.recovery = new Promise(resolve => {
      // Leave native callbacks before closing their watcher threads.
      setTimeout(() => {
        if (!this.stopped && this.disposeContext()) this.openContext()
        resolve(this.status)
      }, Math.max(0, this.retryAfter - Date.now())).unref()
    })
    void this.recovery.then(() => { this.recovery = undefined })
    return this.recovery
  }

  private publish(status: ReaderStatus) {
    const current = this.current
    if (status.state === current.state && status.error === current.error &&
      status.names.length === current.names.length &&
      status.names.every((name, index) => name === current.names[index])) return
    this.current = status
    this.changed(status)
  }

  private discoveryComplete() {
    clearTimeout(this.discoveryTimer)
    this.discoveryTimer = undefined
    this.reportedFailure = undefined
    this.serviceAttempts = 0
  }

  private updateStatus() {
    if (this.contextFailed) return
    const devices = [...this.devices]
    const ready = devices.filter(([, state]) => state.ready).map(([device]) => device.reader.name).sort()
    if (ready.length) {
      this.discoveryComplete()
      this.publish({ state: 'ready', names: ready, error: null })
    } else if (devices.some(([, state]) => state.unavailable) || (devices.length > 0 && !this.discoveryTimer)) {
      this.publish({ state: 'unavailable', names: devices.map(([device]) => device.reader.name).sort(), error: readerError })
    } else if (!this.discoveryTimer) {
      this.publish(missing)
    }
  }

  private openContext() {
    this.contextFailed = false
    this.publish(checking)
    try {
      const { NFC } = require('nfc-pcsc') as { NFC: new () => Pcsc }
      const context = new NFC()
      this.context = context
      context.on('reader', (device: Device) => {
        device.autoProcessing = false
        if (this.context === context && !this.contextFailed && /\bacr122u?\b/i.test(device.reader.name)) {
          this.watch(context, device)
        } else {
          device.on('error', ignoreError)
        }
      })
      context.on('error', (error: Error) => this.failContext(context, error))
      // Give initial reader events time to arrive. Hot-plug detection stays event-driven.
      this.discoveryTimer = setTimeout(() => {
        this.discoveryComplete()
        this.updateStatus()
      }, 1500)
    } catch (error) {
      this.failContext(this.context, error)
    }
  }

  private watch(context: Pcsc, device: Device) {
    if (this.devices.has(device)) return
    const native = device.reader
    const unusable = native.SCARD_STATE_IGNORE | native.SCARD_STATE_UNKNOWN |
      native.SCARD_STATE_UNAVAILABLE | native.SCARD_STATE_EXCLUSIVE
    const tracked: TrackedDevice = { ready: false, unavailable: false, unsubscribe }
    this.devices.set(device, tracked)
    let readyVersion = 0
    let requireEmpty = true

    const status = ({ state }: { state: number }) => {
      if (this.contextFailed) return
      tracked.ready = !(state & unusable) && Boolean(state & (native.SCARD_STATE_EMPTY | native.SCARD_STATE_PRESENT))
      tracked.unavailable = !tracked.ready
      if (!tracked.ready) {
        readyVersion++
        requireEmpty = true
      } else if (state & native.SCARD_STATE_EMPTY) {
        requireEmpty = false
      }
      this.updateStatus()
    }

    const failed = (error: unknown) => {
      const code = pcscCode(error)
      if (code === '1d' || code === '1e') {
        this.failContext(context, error)
        return
      }
      if (this.contextFailed || tracked.unavailable) return
      console.warn('PC/SC reader error', error)
      tracked.ready = false
      tracked.unavailable = true
      readyVersion++
      requireEmpty = true
      this.updateStatus()
    }

    const card = async () => {
      if (this.contextFailed || !tracked.ready || requireEmpty) return
      // Accept one card event per physical presentation, including during rescans.
      requireEmpty = true
      const finishTap = this.beginTap()
      if (!finishTap) return
      const version = readyVersion
      let uid: string | null = null
      try {
        // ACS PC/SC GET DATA returns the UID followed by the two-byte status word.
        const response = await device.transmit(uidCommand, 32)
        if (response.length > 2 && response.readUInt16BE(response.length - 2) === 0x9000) {
          uid = response.subarray(0, -2).toString('hex').toUpperCase()
        }
      } catch (error) {
        if (this.devices.get(device) !== tracked || version !== readyVersion || this.contextFailed) return
        const code = pcscCode(error)
        if (code === '09' || code === '17' || code === '1d' || code === '1e') {
          failed(error)
          return
        }
      }
      if (!this.contextFailed && this.devices.get(device) === tracked && version === readyVersion) finishTap(uid)
    }
    const end = () => {
      unsubscribe()
      this.devices.delete(device)
      this.updateStatus()
    }
    function unsubscribe() {
      native.removeListener('status', status)
      device.removeListener('card', card)
      device.removeListener('error', failed)
      device.removeListener('end', end)
      device.on('error', ignoreError)
    }

    native.on('status', status)
    device.on('card', card)
    device.on('error', failed)
    device.once('end', end)
  }

  private failContext(context: Pcsc | undefined, error: unknown) {
    if (this.stopped || context !== this.context || this.contextFailed) return
    this.contextFailed = true
    clearTimeout(this.discoveryTimer)
    this.discoveryTimer = undefined

    const code = pcscCode(error)
    const unavailable = code === '1d' || code === '1e'
    const failure = unavailable ? 'service' : 'context'
    if (this.reportedFailure !== failure) console.warn('PC/SC monitor failed', error)
    this.reportedFailure = failure
    this.publish({ state: 'unavailable', names: [], error: unavailable ? serviceError : initializationError })
    this.retryAfter = Date.now() + 1000

    // Native reader status callbacks may hold the same lock that close() needs.
    setImmediate(() => {
      if (context && this.context === context) this.disposeContext()
    })
    if (unavailable && this.serviceAttempts < serviceBackoff.length) {
      const delay = serviceBackoff[this.serviceAttempts++]
      this.serviceTimer = setTimeout(() => { void this.retry() }, delay)
    }
  }

  private disposeContext() {
    const context = this.context
    for (const device of this.devices.values()) device.unsubscribe()
    this.devices.clear()
    if (!context) return true

    let closed = true
    context.removeAllListeners('reader')
    context.removeAllListeners('error')
    context.on('error', ignoreError)
    for (const reader of Object.values(context.readers)) {
      try {
        reader.close()
      } catch (error) {
        closed = false
        console.warn('Could not close the PC/SC reader', error)
      }
    }
    try {
      context.close()
    } catch (error) {
      closed = false
      console.warn('Could not close the PC/SC context', error)
    }
    if (closed) this.context = undefined
    return closed
  }

  close() {
    this.stopped = true
    clearTimeout(this.discoveryTimer)
    clearTimeout(this.serviceTimer)
    this.disposeContext()
  }
}
