import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { PublishedFile, ReportKind } from '../../shared/workflow/types'

/**
 * Publish reports: copies reports of a finished scan to a destination folder. A file that exists there is never overwritten: the step fails
 * (the default) or the copy gets a number (-2, -3, …). Every copy is written under a temporary name first and then given its own, so whoever
 * watches the folder never sees half a report under the final name. A retry knows what its earlier attempts copied: a file there with the same
 * content is counted as published, not as a collision.
 */

export const REPORT_FILES: Record<ReportKind, { label: string; file: string }> = {
  html: { label: 'HTML report', file: 'thor.html' },
  jsonl: { label: 'JSON log', file: 'thor.jsonl' },
  log: { label: 'text log', file: 'thor.log' },
  csv: { label: 'CSV file', file: 'thor.csv' },
  audit: { label: 'audit trail', file: 'audit.jsonl.gz' }
}

export interface PublishRequest {
  /** The scan's results folder. */
  resultsFolder: string
  reports: ReportKind[]
  destination: string
  /** The name of one copy, from the step's file name template (with file.* filled in). */
  nameFor: (file: { name: string; stem: string; ext: string }) => string
  onCollision: 'fail' | 'number'
  /** What earlier attempts of this step published. */
  previous: PublishedFile[]
  /** Called as soon as a file is in place, so that a crash afterwards still knows it was published. */
  onFile?: (f: PublishedFile) => void
  /** Stop: no further report is copied (one that is being copied is finished, so that no half copy is left). */
  signal?: AbortSignal
}

export interface PublishResult {
  files: PublishedFile[]
  errors: string[]
  /** Stop ended it before every report was copied. */
  stopped?: boolean
}

/** A name every file system takes: no separators or reserved characters, no trailing dot or space, no device names of Windows. */
export function safeFileName(name: string): string {
  let n = name.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/[. ]+$/, '').slice(0, 200)
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = `_${n}`
  return n || '_'
}

/** Stop while a report is being read for its checksum (an audit trail can take minutes). */
class PublishStopped extends Error {}

export async function sha256(file: string, signal?: AbortSignal): Promise<string> {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) {
    if (signal?.aborted) throw new PublishStopped('Stopped.')
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

const exists = (p: string) => fs.promises.lstat(p).then(() => true, () => false)

/** Copies `src` to `dest` unless `dest` exists. False when it exists (also when it appeared during the copy). */
async function copyNew(src: string, dest: string): Promise<boolean> {
  if (await exists(dest)) return false
  const part = `${dest}.${crypto.randomBytes(4).toString('hex')}.part`
  try {
    await fs.promises.copyFile(src, part, fs.constants.COPYFILE_EXCL)
    try {
      // A hard link fails when the name is taken, so nothing can be overwritten between the check and here.
      await fs.promises.link(part, dest)
      return true
    } catch (e: any) {
      if (e?.code === 'EEXIST') return false
      // File systems without hard links (FAT, some network shares): a rename after one more check. The time between the two is a moment.
      if (await exists(dest)) return false
      await fs.promises.rename(part, dest)
      return true
    }
  } finally {
    await fs.promises.rm(part, { force: true }).catch(() => undefined)
  }
}

/** Temporary copies a crash left behind for this name (name.<8 hex>.part, or of its numbered forms). Nothing else is touched. */
async function removeStaleParts(dir: string, name: string) {
  const ext = /\.jsonl\.gz$/i.test(name) ? name.slice(-'.jsonl.gz'.length) : path.extname(name)
  const stem = name.slice(0, name.length - ext.length).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^${stem}(-\\d+)?${ext.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.[0-9a-f]{8}\\.part$`)
  for (const e of await fs.promises.readdir(dir).catch(() => [] as string[])) if (re.test(e)) await fs.promises.rm(path.join(dir, e), { force: true }).catch(() => undefined)
}

function numbered(name: string, n: number): string {
  // The audit trail keeps its double extension: audit-2.jsonl.gz, not audit.jsonl-2.gz.
  const ext = /\.jsonl\.gz$/i.test(name) ? name.slice(-'.jsonl.gz'.length) : path.extname(name)
  return `${name.slice(0, name.length - ext.length)}-${n}${ext}`
}

export async function publishReports(req: PublishRequest): Promise<PublishResult> {
  const files: PublishedFile[] = []
  const errors: string[] = []
  try {
    await fs.promises.mkdir(req.destination, { recursive: true })
  } catch (e: any) {
    return { files, errors: [`The destination folder could not be created (${e?.code ?? e?.message}): ${req.destination}`] }
  }
  for (const report of req.reports) {
    if (req.signal?.aborted) return { files, errors, stopped: true }
    const { label, file } = REPORT_FILES[report]
    const source = path.join(req.resultsFolder, file)
    try {
      const st = await fs.promises.stat(source).catch(() => undefined)
      if (!st?.isFile()) {
        errors.push(report === 'audit' ? `The scan has no audit trail (${file}); it is written only when the audit trail is switched on.` : `The scan has no ${label} (${file}).`)
        continue
      }
      const digest = await sha256(source, req.signal)
      const before = req.previous.find((p) => p.report === report && p.sha256 === digest)
      if (before && (await exists(before.path)) && (await sha256(before.path)) === digest) {
        files.push({ ...before, already: true })
        continue
      }
      const ext = file.slice(file.indexOf('.') + 1)
      const name = safeFileName(req.nameFor({ name: file, stem: file.slice(0, file.indexOf('.')), ext }))
      await removeStaleParts(req.destination, name)
      // A file of that name with the same content is this report already (published by an attempt that ended before it could say so):
      // it counts as published. Anything else in the way is a collision.
      let dest = ''
      let copied = false
      let already = false
      for (let n = 1; n < 1000; n++) {
        dest = path.join(req.destination, n === 1 ? name : numbered(name, n))
        if (await exists(dest)) {
          if ((await sha256(dest).catch(() => '')) === digest) {
            already = true
            break
          }
          if (req.onCollision !== 'number') break
          continue
        }
        copied = await copyNew(source, dest)
        if (copied || req.onCollision !== 'number') break
      }
      if (already) {
        const f: PublishedFile = { report, source, path: dest, bytes: st.size, sha256: digest, already: true }
        files.push(f)
        req.onFile?.(f)
        continue
      }
      if (!copied) {
        errors.push(`${dest} exists already, so the ${label} was not copied. Existing files are never overwritten.`)
        continue
      }
      const size = (await fs.promises.stat(dest)).size
      if (size !== st.size) {
        errors.push(`The copy of the ${label} has ${size} bytes instead of ${st.size}: ${dest}`)
        continue
      }
      const f: PublishedFile = { report, source, path: dest, bytes: size, sha256: digest }
      files.push(f)
      req.onFile?.(f)
    } catch (e: any) {
      if (e instanceof PublishStopped) return { files, errors, stopped: true }
      errors.push(`The ${label} could not be copied (${e?.code ?? e?.message}): ${source}`)
    }
  }
  return { files, errors }
}
