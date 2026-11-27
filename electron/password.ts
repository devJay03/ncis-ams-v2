import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export const localPasswordHash = /^scrypt\$([0-9a-f]{64})\$([0-9a-f]{128})$/
const importedPasswordHash = /^(?:\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}|\$argon2(?:id|i|d)\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+)$/

export function isStoredPasswordHash(value: unknown): value is string {
  return typeof value === 'string' && (localPasswordHash.test(value) || importedPasswordHash.test(value))
}

const passwordKey = (password: string, salt: Buffer) =>
  scryptSync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })

export function hashLocalPassword(password: string) {
  const salt = randomBytes(32)
  return 'scrypt$' + salt.toString('hex') + '$' + passwordKey(password, salt).toString('hex')
}

export function matchesLocalPassword(password: string, hash: string | undefined) {
  if (Buffer.byteLength(password) > 1024) return false
  const match = localPasswordHash.exec(hash ?? '')
  const salt = match ? Buffer.from(match[1], 'hex') : Buffer.alloc(32)
  const expected = match ? Buffer.from(match[2], 'hex') : Buffer.alloc(64)
  return timingSafeEqual(passwordKey(password, salt), expected) && match !== null
}
