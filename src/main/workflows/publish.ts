import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { PublishedFile, ReportKind } from '../../shared/workflow/types'

/**
 * Publish reports: copies reports of a finished scan to a destination folder. A file that exists there is never overwritten: the step fails
 * (the default) or the copy gets a number (-2, -3, …). Every copy is written under a temporary name first, checked against the report
 * (SHA-256) and only then given its own, so whoever watches the folder never sees half a report, or a damaged one, under the final name. A
 * retry knows what its earlier attempts copied: a file there with the same content is counted as published, not as a collision.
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

/** Longest file name in UTF-8 bytes: file systems take 255, and a numbered copy (-999) and the temporary name (.<8 hex>.part) add 18. */
const NAME_BYTES = 200

/** The extension of a report's file name: the audit trail has two (.jsonl.gz). */
const extensionOf = (name: string) => (/\.jsonl\.gz$/i.test(name) ? name.slice(-'.jsonl.gz'.length) : path.extname(name))

/** The longest start of a text that fits in so many UTF-8 bytes, without splitting a character. */
function fitBytes(text: string, bytes: number): string {
  let out = ''
  let used = 0
  for (const ch of text) {
    const n = Buffer.byteLength(ch)
    if (used + n > bytes) break
    out += ch
    used += n
  }
  return out
}

/**
 * A name every file system takes: no separators or reserved characters, no trailing dot or space, no device names of Windows. A long name
 * is shortened before its extension, which it keeps (audit L-64: cut at 200 characters, reports lost their extension and collided).
 */
export function safeFileName(name: string): string {
  let n = name.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/[. ]+$/, '')
  if (Buffer.byteLength(n) > NAME_BYTES) {
    const ext = extensionOf(n)
    const keep = ext && Buffer.byteLength(ext) < 20 ? ext : ''
    n = fitBytes(n.slice(0, n.length - keep.length), NAME_BYTES - Buffer.byteLength(keep)).replace(/[. ]+$/, '') + keep
  }
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = `_${n}`
  return n || '_'
}

/**
 * Why a destination folder cannot be used, or undefined (audit L-12). It has to be a full path: a relative one would be taken from wherever
 * THOR UI was started. And it may not go up with "..": a value put into it (a host name from a list) could otherwise lead out of the folder
 * the workflow names.
 */
export function destinationProblem(dest: string, platform: string = process.platform): string | undefined {
  const full = platform === 'win32' ? path.win32.isAbsolute(dest) && /^([a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(dest) : path.posix.isAbsolute(dest)
  if (!full) return `The destination folder is not a full path: “${dest}”. Use a path such as ${platform === 'win32' ? 'D:\\Reports or \\\\server\\reports' : '/Volumes/reports'}; a value used in it has to fill in the rest of the path, not its start.`
  if (dest.split(/[\\/]/).includes('..')) return `The destination folder goes up with “..”: “${dest}”. A value used in it may not lead out of the folder; check the values, or write the folder without “..”.`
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

type CopyResult = { done: true; sha256: string } | { done: false; exists: true } | { done: false; exists?: false; error: string }

/**
 * Copies `src` to `dest` unless `dest` exists, and checks the copy against the report's checksum before it gets its name (audit L-11: the copy
 * was checked by size only, and one of the wrong size stayed under the final name, so every retry then said “exists already”).
 */
async function copyNew(src: string, dest: string, digest: string, label: string, signal?: AbortSignal): Promise<CopyResult> {
  if (await exists(dest)) return { done: false, exists: true }
  const part = `${dest}.${crypto.randomBytes(4).toString('hex')}.part`
  const differs = (got: string) => ({ done: false as const, error: `The copy of the ${label} differs from the report (SHA-256 ${got.slice(0, 12)}… instead of ${digest.slice(0, 12)}…), so it was not published. The destination may be unreliable; try again.` })
  try {
    await fs.promises.copyFile(src, part, fs.constants.COPYFILE_EXCL)
    const copied = await sha256(part, signal)
    if (copied !== digest) return differs(copied)
    try {
      // A hard link fails when the name is taken, so nothing can be overwritten between the check and here.
      await fs.promises.link(part, dest)
      return { done: true, sha256: copied }
    } catch (e: any) {
      if (e?.code === 'EEXIST') return { done: false, exists: true }
      // File systems without hard links (FAT, exFAT, some network shares): the checked copy is copied once more under its name, which fails
      // when the name is taken (audit L-13: a rename replaced a file that appeared in the moment after the check). There, the report is
      // written under its final name directly; it is checked again afterwards and removed when it differs.
      try {
        await fs.promises.copyFile(part, dest, fs.constants.COPYFILE_EXCL)
      } catch (e2: any) {
        if (e2?.code === 'EEXIST') return { done: false, exists: true }
        throw e2
      }
      const placed = await sha256(dest, signal).catch(() => '')
      if (placed !== digest) {
        await fs.promises.rm(dest, { force: true }).catch(() => undefined)
        return differs(placed)
      }
      return { done: true, sha256: placed }
    }
  } finally {
    await fs.promises.rm(part, { force: true }).catch(() => undefined)
  }
}

/** Temporary copies a crash left behind for this name (name.<8 hex>.part, or of its numbered forms). Nothing else is touched. */
async function removeStaleParts(dir: string, name: string) {
  const ext = extensionOf(name)
  const stem = name.slice(0, name.length - ext.length).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^${stem}(-\\d+)?${ext.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.[0-9a-f]{8}\\.part$`)
  for (const e of await fs.promises.readdir(dir).catch(() => [] as string[])) if (re.test(e)) await fs.promises.rm(path.join(dir, e), { force: true }).catch(() => undefined)
}

function numbered(name: string, n: number): string {
  // The audit trail keeps its double extension: audit-2.jsonl.gz, not audit.jsonl-2.gz.
  const ext = extensionOf(name)
  return `${name.slice(0, name.length - ext.length)}-${n}${ext}`
}

export async function publishReports(req: PublishRequest): Promise<PublishResult> {
  const files: PublishedFile[] = []
  const errors: string[] = []
  const problem = destinationProblem(req.destination)
  if (problem) return { files, errors: [problem] }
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
      let copied: CopyResult | undefined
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
        copied = await copyNew(source, dest, digest, label, req.signal)
        if (copied.done || !copied.exists || req.onCollision !== 'number') break
      }
      if (already) {
        const f: PublishedFile = { report, source, path: dest, bytes: st.size, sha256: digest, already: true }
        files.push(f)
        req.onFile?.(f)
        continue
      }
      if (copied && !copied.done && !copied.exists) {
        errors.push(`${copied.error} ${dest}`)
        continue
      }
      if (!copied?.done) {
        errors.push(`${dest} exists already, so the ${label} was not copied. Existing files are never overwritten.`)
        continue
      }
      // The checksum is that of the copy, which was compared with the report before it got its name.
      const f: PublishedFile = { report, source, path: dest, bytes: st.size, sha256: copied.sha256 }
      files.push(f)
      req.onFile?.(f)
    } catch (e: any) {
      if (e instanceof PublishStopped) return { files, errors, stopped: true }
      errors.push(`The ${label} could not be copied (${e?.code ?? e?.message}): ${source}`)
    }
  }
  return { files, errors }
}
