import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { LoginInput, SessionStatus } from '../shared/attendance'
import type { PasswordChange } from '../shared/settings'
import type { AttendanceDatabase } from './database'

const lifetime = 30 * 24 * 60 * 60 * 1000
const rememberedToken = z.object({
  token: z.string().regex(/^[0-9a-f]{64}$/),
  userId: z.number().int().positive(),
  credentialVersion: z.string().regex(/^[0-9a-f]{64}$/),
  expiresAt: z.number().int(),
})
type SecureStorage = {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}
type LocalSession = {
  userId: number
  credentialVersion: string
  remembered: { encrypted: string; expiresAt: number } | null
}

export class Authentication {
  private session: LocalSession | null = null

  constructor(private db: AttendanceDatabase, private storage?: SecureStorage) {}

  restore() {
    const encrypted = this.db.readRememberedSession()
    if (encrypted === undefined) return

    try {
      if (this.storage?.isEncryptionAvailable() && encrypted.length <= 4096) {
        const value = rememberedToken.parse(JSON.parse(this.storage.decryptString(Buffer.from(encrypted, 'base64'))))
        const now = Date.now()
        if (value.expiresAt > now && value.expiresAt <= now + lifetime) {
          this.session = {
            userId: value.userId,
            credentialVersion: value.credentialVersion,
            remembered: { encrypted, expiresAt: value.expiresAt },
          }
        }
      }
    } catch {
      // Treat unreadable or malformed ciphertext as a signed-out session.
    }
    if (!this.current()) this.db.writeRememberedSession(null)
  }

  current() {
    const session = this.session
    if (!session) return null
    const remembered = session.remembered
    if (this.db.adminCredentialVersion(session.userId) !== session.credentialVersion ||
        (remembered && (remembered.expiresAt <= Date.now() || this.db.readRememberedSession() !== remembered.encrypted))) {
      this.session = null
      return null
    }
    return session
  }

  status(): SessionStatus {
    const session = this.current()
    return { authenticated: session !== null, remembered: Boolean(session?.remembered) }
  }

  login({ username, password, remember }: LoginInput): SessionStatus {
    const user = this.db.verifyLocalUser(username, password)
    const credentialVersion = user?.role === 'admin' ? this.db.adminCredentialVersion(user.id) : null
    if (!user || !credentialVersion) return { authenticated: false, remembered: false }

    let remembered: LocalSession['remembered'] = null
    if (remember) {
      try {
        if (this.storage?.isEncryptionAvailable()) {
          const expiresAt = Date.now() + lifetime
          const token = randomBytes(32).toString('hex')
          const value = JSON.stringify({ token, userId: user.id, credentialVersion, expiresAt })
          remembered = { encrypted: this.storage.encryptString(value).toString('base64'), expiresAt }
        }
      } catch {
        // Keep the session in memory if the OS cannot encrypt it.
      }
    }
    this.db.writeRememberedSession(remembered?.encrypted ?? null)
    this.session = { userId: user.id, credentialVersion, remembered }
    return { authenticated: true, remembered: remembered !== null }
  }

  logout() {
    this.db.writeRememberedSession(null)
    this.session = null
  }

  changePassword(input: PasswordChange) {
    const session = this.current()
    if (!session) throw new Error('Sign in to change your password.')
    const credentialVersion = this.db.changeAdminPassword(session.userId, input)
    this.session = { userId: session.userId, credentialVersion, remembered: null }
  }

  afterDatabaseRestore() {
    const session = this.session
    this.session = session && this.db.adminCredentialVersion(session.userId) === session.credentialVersion
      ? { ...session, remembered: null }
      : null
    return this.session !== null
  }
}
