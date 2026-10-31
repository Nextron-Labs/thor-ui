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
}

export interface PublishResult {
  files: PublishedFile[]
  errors: string[]
}

/** A name every file system takes: no separators or reserved characters, no trailing dot or space, no device names of Windows. */
export function safeFileName(name: string): string {
  let n = name.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/[. ]+$/, '').slice(0, 200)
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = `_${n}`
  return n || '_'
}

export async function sha256(file: string): Promise<string> {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer)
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
    const { label, file } = REPORT_FILES[report]
    const source = path.join(req.resultsFolder, file)
    try {
      const st = await fs.promises.stat(source).catch(() => undefined)
      if (!st?.isFile()) {
        errors.push(report === 'audit' ? `The scan has no audit trail (${file}); it is written only when the audit trail is switched on.` : `The scan has no ${label} (${file}).`)
        continue
      }
      const digest = await sha256(source)
      const before = req.previous.find((p) => p.report === report && p.sha256 === digest)
      if (before && (await exists(before.path)) && (await sha256(before.path)) === digest) {
        files.push({ ...before, already: true })
        continue
      }
      const ext = file.slice(file.indexOf('.') + 1)
      const name = safeFileName(req.nameFor({ name: file, stem: file.slice(0, file.indexOf('.')), ext }))
      let dest = path.join(req.destination, name)
      let copied = await copyNew(source, dest)
      if (!copied && req.onCollision === 'number') {
        for (let n = 2; n < 1000 && !copied; n++) {
          dest = path.join(req.destination, numbered(name, n))
          copied = await copyNew(source, dest)
        }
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
      files.push({ report, source, path: dest, bytes: size, sha256: digest })
    } catch (e: any) {
      errors.push(`The ${label} could not be copied (${e?.code ?? e?.message}): ${source}`)
    }
  }
  return { files, errors }
}
