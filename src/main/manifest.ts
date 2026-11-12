import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import type { IssueRow, RunState, RunSummary } from '../shared/types'

/**
 * run.json, the record of one scan in its results folder. It is checked before a scan is listed, so a damaged file, a file of some other
 * program or one written by a newer THOR UI is reported and never rewritten, and it is written so that a crash or a full disk leaves the
 * old record or the new one, never half of one.
 */
export const RUN_FORMAT = 'thor-ui-scan'
/** 1: the first record that names its format. Records of 0.7.0 and earlier have no format and are read as 1. */
export const RUN_FORMAT_VERSION = 1

export const RUN_STATES: readonly RunState[] = ['Queued', 'Starting', 'Running', 'Finalizing', 'Completed', 'Completed with issues', 'Failed', 'Cancelling', 'Cancelled', 'Interrupted']

export type StoredRun = RunSummary & { extraIssues?: IssueRow[] }
export type ManifestCheck = { ok: true; run: StoredRun } | { ok: false; reason: string }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Whether the text of a run.json is a scan record this version can use; if not, why not, in words for the person. */
export function checkManifest(text: string): ManifestCheck {
  if (!text.trim()) return { ok: false, reason: 'its run.json is empty' }
  let raw: unknown
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
  } catch {
    return { ok: false, reason: 'its run.json is cut short or not valid JSON' }
  }
  if (!isObject(raw)) return { ok: false, reason: 'its run.json does not hold a scan record' }
  if (raw.format !== undefined && raw.format !== RUN_FORMAT) return { ok: false, reason: 'its run.json belongs to another program' }
  const version = raw.formatVersion === undefined ? 1 : raw.formatVersion
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return { ok: false, reason: 'its run.json names a format this version does not know' }
  if (version > RUN_FORMAT_VERSION) return { ok: false, reason: `its run.json was written by a newer version of THOR UI (format ${version}); this version leaves it as it is` }
  const c = raw.config
  if (!isObject(c)) return { ok: false, reason: 'its run.json does not hold a scan record (no configuration)' }
  if (typeof c.id !== 'string' || !/^[\w-]{1,64}$/.test(c.id)) return { ok: false, reason: 'its run.json has no usable scan id' }
  if (typeof c.createdAt !== 'string' || Number.isNaN(Date.parse(c.createdAt))) return { ok: false, reason: 'its run.json has no creation time' }
  if (typeof c.sourceHostname !== 'string' || !Array.isArray(c.roots)) return { ok: false, reason: 'its run.json does not name the scanned system or the evidence' }
  if (typeof raw.state !== 'string' || !RUN_STATES.includes(raw.state as RunState)) return { ok: false, reason: `its run.json names a state this version does not know (${String(raw.state).slice(0, 40)})` }
  const { format: _format, formatVersion: _version, ...run } = raw
  return { ok: true, run: run as unknown as StoredRun }
}

/**
 * Writes run.json in full under another name, flushed to the disk, then moves it into place. Never creates the scan folder: a folder that
 * is gone (deleted, a drive that was removed) stays gone, and the error says so. Throws with the reason when it could not be written.
 */
export function writeManifest(file: string, run: StoredRun) {
  const body = JSON.stringify({ format: RUN_FORMAT, formatVersion: RUN_FORMAT_VERSION, ...run }, null, 2)
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    // 'wx': a name nobody can have put there before (the results folder may be on a shared drive).
    const fd = fs.openSync(tmp, 'wx')
    try {
      fs.writeSync(fd, body)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    try {
      fs.renameSync(tmp, file)
    } catch (e: any) {
      // Windows refuses to replace a file that a virus scanner or an indexer holds open for a moment; the record is then written in place,
      // as before (the new content is already known to fit on the disk).
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(e?.code)) throw e
      fs.writeFileSync(file, body)
    }
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}
