import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { windowPresets, type WindowMode } from '../shared/settings'

export const windowMode = z.custom<WindowMode>(value => typeof value === 'string' &&
  (value === 'fit' || value === 'fullscreen' || Object.hasOwn(windowPresets, value)))
const preferences = z.object({
  windowMode: windowMode.optional(),
  backupFolder: z.string().refine(isAbsolute).optional(),
  lastBackupDate: z.iso.datetime().optional(),
})

export class DesktopPreferences {
  readonly filename: string
  private values: z.infer<typeof preferences>

  constructor(directory: string) {
    this.filename = join(directory, 'desktop-preferences.json')
    try {
      this.values = preferences.parse(JSON.parse(readFileSync(this.filename, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Desktop preferences could not be read.', { cause: error })
      this.values = {}
    }
  }

  get current() { return this.values }

  save(patch: Partial<z.infer<typeof preferences>>) {
    const next = { ...this.values, ...patch }
    const temporary = this.filename + '.' + randomUUID()
    try {
      writeFileSync(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600, flush: true })
      renameSync(temporary, this.filename)
      this.values = next
    } catch (error) {
      rmSync(temporary, { force: true })
      throw new Error('Desktop preferences could not be saved.', { cause: error })
    }
  }
}
