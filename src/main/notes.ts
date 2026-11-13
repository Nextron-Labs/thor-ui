import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { AnalystNote } from '../shared/types'
import { asideName, writeProblem } from './triage'

export const MAX_NOTE_CHARS = 10000
export const MAX_NOTES_BYTES = 16 * 1024 * 1024

/**
 * The analyst notes of a scan, in `analyst-notes.json` in its results folder. Separate from triage.json so older apps cannot discard notes
 * when saving relevance marks. Written whole to a new name and moved over the old one.
 *
 * What cannot be used is handled like triage.json: a file that cannot be read at all is never written over (`locked`); a file that is no
 * use as a whole (damaged, unknown format, too large) is set aside under another name and notes start afresh; a single entry that is no
 * use is skipped, kept in the file as it is, and counted.
 */
export class NotesStore {
  private notes = new Map<string, AnalystNote>()
  /** Entries that could not be used: written back as they were, so nothing in the file is lost by a save. */
  private others: unknown[] = []
  problem?: string
  locked?: boolean
  constructor(private file: string) {
    const name = path.basename(file)
    let text: string
    try {
      if (fs.statSync(file).size > MAX_NOTES_BYTES) {
        this.setAside(`it is larger than ${MAX_NOTES_BYTES / 1024 / 1024} MB`)
        return
      }
      text = fs.readFileSync(file, 'utf8')
    } catch (e: any) {
      if (e?.code === 'ENOENT') return
      this.locked = true
      this.problem = `${name} could not be read: ${e?.message ?? e}. Notes cannot be saved, so that nothing in it is replaced.`
      return
    }
    let data: any
    try {
      data = JSON.parse(text)
      if (!data || data.version !== 1 || !Array.isArray(data.notes)) throw new Error(typeof data?.version === 'number' && data.version > 1 ? `it was saved by a newer version of THOR UI (format ${data.version})` : 'it has no known format')
    } catch (e: any) {
      this.setAside(e?.message ?? String(e))
      return
    }
    for (const n of data.notes) {
      if (n && typeof n.key === 'string' && n.key && typeof n.text === 'string' && n.text.length <= MAX_NOTE_CHARS && typeof n.updatedAt === 'string' && !this.notes.has(n.key)) {
        this.notes.set(n.key, { text: n.text, updatedAt: n.updatedAt })
      } else this.others.push(n)
    }
    if (this.others.length > 0) {
      this.problem = `${this.others.length === 1 ? 'One entry' : `${this.others.length} entries`} in ${name} could not be read. ${this.others.length === 1 ? 'It is' : 'They are'} kept in the file as ${this.others.length === 1 ? 'it is' : 'they are'}; every other note is used.`
    }
  }

  private setAside(why: string) {
    const name = path.basename(this.file)
    const aside = asideName(this.file)
    try {
      fs.renameSync(this.file, aside)
      this.problem = `${name} was not used: ${why}. It was kept as ${path.basename(aside)}; new notes are saved in a new ${name}.`
    } catch {
      this.locked = true
      this.problem = `${name} was not used: ${why}. Notes cannot be saved, so that nothing in it is replaced.`
    }
  }

  get(key: string) {
    return this.notes.get(key)
  }

  keys(): IterableIterator<string> {
    return this.notes.keys()
  }

  set(key: string, text: string, expectedAt?: string): AnalystNote | undefined {
    if (this.locked) throw new Error(this.problem ?? 'Notes cannot be saved.')
    if (text.length > MAX_NOTE_CHARS) throw new Error(`Notes are limited to ${MAX_NOTE_CHARS} characters.`)
    if (this.notes.get(key)?.updatedAt !== expectedAt) throw new Error('This note changed elsewhere. Reopen the finding before saving.')
    const next = new Map(this.notes)
    const note = text.trim() ? { text, updatedAt: new Date(Math.max(Date.now(), Date.parse(expectedAt ?? '') + 1 || 0)).toISOString() } : undefined
    if (note) next.set(key, note)
    else next.delete(key)
    const body = JSON.stringify({ version: 1, notes: [...[...next].map(([key, n]) => ({ key, ...n })), ...this.others] }, null, 2) + '\n'
    if (Buffer.byteLength(body) > MAX_NOTES_BYTES) throw new Error(`Analyst notes exceed the ${MAX_NOTES_BYTES / 1024 / 1024} MB limit for this scan.`)
    const tmp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`
    try {
      fs.writeFileSync(tmp, body, { flag: 'wx', flush: true })
      try {
        fs.renameSync(tmp, this.file)
      } catch {
        // Windows refuses to replace a file that another program holds open for a moment (an indexer, a virus scanner): write in place.
        fs.writeFileSync(this.file, body, { flush: true })
      }
      this.notes = next
    } catch (e: any) {
      throw new Error(`The note could not be saved to ${path.basename(this.file)}: ${writeProblem(e)}.`)
    } finally {
      fs.rmSync(tmp, { force: true })
    }
    return note
  }
}
