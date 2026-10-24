import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import type { AnalystNote } from '../shared/types'

export const MAX_NOTE_CHARS = 10000
const MAX_BYTES = 16 * 1024 * 1024

/** Separate from triage.json so older apps cannot discard notes when saving relevance marks. */
export class NotesStore {
  private notes = new Map<string, AnalystNote>()
  problem?: string
  constructor(private file: string) {
    try {
      if (fs.statSync(file).size > MAX_BYTES) throw new Error('Notes file is too large')
      const data = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (data.version !== 1 || !Array.isArray(data.notes)) throw new Error('Unknown notes format')
      for (const n of data.notes) {
        if (typeof n.key !== 'string' || typeof n.text !== 'string' || n.text.length > MAX_NOTE_CHARS || typeof n.updatedAt !== 'string') throw new Error('Invalid note')
        this.notes.set(n.key, { text: n.text, updatedAt: n.updatedAt })
      }
    } catch (e: any) {
      if (e.code !== 'ENOENT') this.problem = `Analyst notes could not be read. The original file is preserved: ${e.message}`
    }
  }
  get(key: string) { return this.notes.get(key) }

  set(key: string, text: string, expectedAt?: string): AnalystNote | undefined {
    if (this.problem) throw new Error(this.problem)
    if (text.length > MAX_NOTE_CHARS) throw new Error(`Notes are limited to ${MAX_NOTE_CHARS} characters.`)
    if (this.notes.get(key)?.updatedAt !== expectedAt) throw new Error('This note changed elsewhere. Reopen the finding before saving.')
    const next = new Map(this.notes)
    const note = text.trim() ? { text, updatedAt: new Date(Math.max(Date.now(), Date.parse(expectedAt ?? '') + 1 || 0)).toISOString() } : undefined
    if (note) next.set(key, note)
    else next.delete(key)
    const body = JSON.stringify({ version: 1, notes: [...next].map(([key, n]) => ({ key, ...n })) }, null, 2) + '\n'
    if (Buffer.byteLength(body) > MAX_BYTES) throw new Error('Analyst notes exceed the 16 MB limit for this scan.')
    const tmp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`
    try {
      fs.writeFileSync(tmp, body, { flag: 'wx', flush: true })
      fs.renameSync(tmp, this.file)
      this.notes = next
    } finally { fs.rmSync(tmp, { force: true }) }
    return note
  }
}
