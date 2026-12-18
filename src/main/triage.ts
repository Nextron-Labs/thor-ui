import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { checkRule, MAX_RULES_OFF, ruleKey } from '../shared/rules'
import { MAX_FILTERS, parseFilterText } from '../shared/triage'
import type { DeactivatedRule, ExclusionFilter, MarkRef, Severity } from '../shared/types'
import type { Mark } from './findings'

/**
 * The reader's decisions about the findings of a scan (what to hide, what is relevant) are saved with the scan, in `triage.json` in its
 * results folder, next to `run.json`. They are additional metadata: THOR's log, its reports and the manifest are never changed by them.
 *
 * The file is JSON, written whole and replaced atomically, small enough to read and edit by hand. A relevant finding is identified by
 * `key`, a hash of its record in THOR's log (see recordKey), and carries a short description of it (`ref`), so the file still says what
 * was marked when the log is not at hand.
 * Deactivated rules (`rules`, by name and kind) came later in the same format version: a version of THOR UI that does not know them reads
 * the file all the same, and leaves them out when it saves.
 */
export const TRIAGE_VERSION = 1
/** What a file may hold before it is not read: a person marks hundreds of findings, not hundreds of thousands. */
export const MAX_TRIAGE_BYTES = 32 * 1024 * 1024
export const MAX_MARKS = 200_000

export interface StoredTriage {
  filters: ExclusionFilter[]
  marks: Map<string, Mark>
  rules: DeactivatedRule[]
  /** The file was there but could not be used. Say so. */
  problem?: string
  /**
   * The file is there and could not even be read (no permission, locked by another program): nothing is known about what is in it, so
   * nothing may be written over it. A file that was read but is no use (damaged, newer) is set aside instead, and is not locked.
   */
  locked?: boolean
}

const SEVERITIES = new Set<string>(['Alert', 'Warning', 'Notice'])
const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v ? v.slice(0, max) : undefined)
const isTime = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v))

function cleanRef(v: any): MarkRef | undefined {
  if (!v || typeof v !== 'object') return undefined
  return {
    time: str(v.time, 64) ?? '',
    severity: (SEVERITIES.has(v.severity) ? v.severity : 'Notice') as Severity,
    score: typeof v.score === 'number' && Number.isFinite(v.score) ? v.score : undefined,
    module: str(v.module, 200) ?? '',
    message: str(v.message, 500) ?? '',
    name: str(v.name, 500) ?? '',
    path: str(v.path, 2000)
  }
}

/** Reads and checks the saved decisions. What cannot be used is left out; a file that is no use as a whole is set aside under another name. */
export function readTriage(file: string): StoredTriage {
  const empty: StoredTriage = { filters: [], marks: new Map(), rules: [] }
  const name = path.basename(file)
  let text: string
  try {
    const size = fs.statSync(file).size
    if (size > MAX_TRIAGE_BYTES) return setAside(file, empty, `it is larger than ${MAX_TRIAGE_BYTES / 1024 / 1024} MB`)
    text = fs.readFileSync(file, 'utf8')
  } catch (e: any) {
    if (e?.code === 'ENOENT') return empty
    // It is there and cannot be read: it may hold everything the reader decided. Nothing is written over it.
    return { ...empty, locked: true, problem: `${name} could not be read: ${e?.message ?? e}.` }
  }
  try {
    const data = JSON.parse(text)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('it is not a JSON object')
    if (data.version !== TRIAGE_VERSION) {
      const newer = typeof data.version === 'number' && data.version > TRIAGE_VERSION
      throw new Error(newer ? `it was saved by a newer version of THOR UI (format ${data.version})` : 'it has no known format version')
    }
    const filters: ExclusionFilter[] = []
    const ids = new Set<string>()
    for (const f of Array.isArray(data.filters) ? data.filters : []) {
      const parsed = parseFilterText(String(f?.text ?? ''))
      if (!parsed.ok || filters.length >= MAX_FILTERS) continue
      let id = str(f?.id, 40)
      if (!id || ids.has(id)) id = newId()
      ids.add(id)
      filters.push({ id, text: parsed.text, createdAt: isTime(f?.createdAt) ? f.createdAt : new Date(0).toISOString() })
    }
    const relevant: any[] = Array.isArray(data.relevant) ? data.relevant : []
    if (relevant.length > MAX_MARKS) throw new Error(`it holds more than ${MAX_MARKS.toLocaleString()} marks`)
    const marks = new Map<string, Mark>()
    for (const m of relevant) {
      const key = str(m?.key, 80)
      if (!key) continue
      marks.set(key, { at: isTime(m?.at) ? m.at : new Date(0).toISOString(), ref: cleanRef(m?.ref) })
    }
    const rules: DeactivatedRule[] = []
    const keys = new Set<string>()
    for (const r of Array.isArray(data.rules) ? data.rules : []) {
      const checked = checkRule(r?.name, r?.kind)
      if (!checked.ok || rules.length >= MAX_RULES_OFF) continue
      const key = ruleKey(checked.kind, checked.name)
      if (keys.has(key)) continue
      keys.add(key)
      rules.push({ name: checked.name, kind: checked.kind, createdAt: isTime(r?.createdAt) ? r.createdAt : new Date(0).toISOString() })
    }
    return { filters, marks, rules }
  } catch (e: any) {
    return setAside(file, empty, e?.message ?? String(e))
  }
}

/**
 * Where a file that is no use is moved: `<name>.unreadable`, or, when an earlier one is there already, a name with the time in it, so a
 * second file set aside never replaces the first.
 */
export function asideName(file: string, now = new Date()): string {
  const plain = `${file}.unreadable`
  if (!fs.existsSync(plain)) return plain
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  let name = `${plain}-${stamp}`
  for (let n = 2; fs.existsSync(name); n++) name = `${plain}-${stamp}-${n}`
  return name
}

/**
 * A file that is no use as a whole is renamed, not left: the next decision would replace the only copy of what someone decided with a
 * new file, and the old one may be wanted back (a newer version of the application wrote it).
 */
function setAside(file: string, empty: StoredTriage, why: string): StoredTriage {
  const aside = asideName(file)
  try {
    fs.renameSync(file, aside)
    return { ...empty, problem: `${path.basename(file)} was not used: ${why}. It was kept as ${path.basename(aside)}.` }
  } catch {
    // It cannot be moved out of the way (the folder is read-only): then it must not be written over either.
    return { ...empty, locked: true, problem: `${path.basename(file)} was not used: ${why}.` }
  }
}

/**
 * Writes the whole file to a new name and moves it over the old one, so a crash leaves either the old file or the new one, never half of
 * one. The new name is not guessable and must not exist (a results folder can come from anywhere: a link of that name must not be followed),
 * and it does not stay behind when something fails.
 */
export function writeTriage(file: string, scan: string, filters: ExclusionFilter[], marks: Map<string, Mark>, rules: DeactivatedRule[] = []) {
  // What would not be read again is not written: it would be set aside at the next start (see readTriage).
  if (marks.size > MAX_MARKS) throw new Error(`more than ${MAX_MARKS.toLocaleString('en-US')} findings are marked relevant`)
  const data = {
    version: TRIAGE_VERSION,
    scan,
    updatedAt: new Date().toISOString(),
    filters,
    ...(rules.length > 0 ? { rules: rules.map((r) => ({ name: r.name, kind: r.kind, createdAt: r.createdAt })) } : {}),
    relevant: [...marks].map(([key, m]) => ({ key, at: m.at, ref: m.ref }))
  }
  const body = JSON.stringify(data, null, 2) + '\n'
  if (Buffer.byteLength(body) > MAX_TRIAGE_BYTES) throw new Error(`the decisions would make the file larger than ${MAX_TRIAGE_BYTES / 1024 / 1024} MB`)
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    // Flushed to the disk before it replaces the old file: after a power loss the new name must not point at an empty file.
    const fd = fs.openSync(tmp, 'wx')
    try {
      fs.writeSync(fd, body)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    try {
      fs.renameSync(tmp, file)
    } catch {
      // Windows refuses to replace a file that another program holds open for a moment (an indexer, a virus scanner): write in place.
      fs.writeFileSync(file, body)
    }
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

export const newId = () => `f${randomBytes(5).toString('hex')}`

/** Why a file of the scan could not be written, in words, without the temporary file's name or the path of the folder. */
export function writeProblem(e: any): string {
  switch (e?.code) {
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return "the scan's folder cannot be written to (no permission, or a read-only drive or share)"
    case 'ENOSPC':
    case 'EDQUOT':
      return 'the disk is full'
    case 'ENOENT':
      return "the scan's folder is not there any more"
    case 'EISDIR':
      return 'a folder is in the way where the file belongs'
    default:
      return e?.message ?? String(e)
  }
}
