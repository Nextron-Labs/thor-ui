import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'
import { formatBytes } from '../shared/format'
import { freeBytes } from './http'
import { SetupError } from './portal'

/**
 * Limits for a THOR package: today it holds a few thousand files and about a gigabyte unpacked. A ZIP far beyond that is not a THOR
 * package (or is a ZIP bomb) and is refused before anything is written (audit L-06). yauzl checks that each entry unpacks to the size its
 * header declares, so the declared sizes can be trusted.
 */
export const ZIP_LIMITS = { entries: 100_000, bytes: 8 * 1024 ** 3 }

const openZip = (file: string) =>
  new Promise<yauzl.ZipFile>((resolve, reject) => yauzl.open(file, { lazyEntries: true, autoClose: true }, (e, z) => (e || !z ? reject(e ?? new Error('Cannot open the ZIP file')) : resolve(z))))

/** Visits the entries one at a time; the first failure stops the walk. */
async function walk(file: string, visit: (z: yauzl.ZipFile, e: yauzl.Entry) => Promise<void>, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const z = await openZip(file)
  await new Promise<void>((resolve, reject) => {
    let settled = false
    let visiting: Promise<void> | undefined
    const finish = (err?: unknown) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      if (err) {
        z.close()
        reject(err)
      } else resolve()
    }
    const abort = () => {
      z.close()
      // A pipeline must close its output file before the caller removes the staging folder (especially on Windows).
      if (!visiting) finish(signal!.reason)
    }
    z.on('error', finish)
    z.on('end', () => finish())
    z.on('entry', (e: yauzl.Entry) => {
      visiting = Promise.resolve().then(() => {
        signal?.throwIfAborted()
        return visit(z, e)
      })
      visiting.then(() => {
        visiting = undefined
        if (signal?.aborted) finish(signal.reason)
        else if (!settled) z.readEntry()
      }, (err) => {
        visiting = undefined
        finish(signal?.aborted ? signal.reason : err)
      })
    })
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    else z.readEntry()
  })
}

const isDir = (e: yauzl.Entry) => e.fileName.endsWith('/')
const isSymlink = (e: yauzl.Entry) => e.versionMadeBy >> 8 === 3 && ((e.externalFileAttributes >>> 16) & 0o170000) === 0o120000

/**
 * The permission bits a file gets from the archive: read and execute as the archive says, never writable by the group or by everyone
 * (an archive that says 0777 would otherwise leave THOR's program writable for every user of the computer, audit L-06), and always
 * readable and writable by its owner.
 */
export const fileMode = (fromArchive: number) => (fromArchive & 0o755) | 0o600

/**
 * Unpacks `zipFile` into `destDir`. A single top-level folder that holds everything is left out, so the program lands directly in
 * `destDir`. Entries that would leave `destDir` are refused, symbolic links are skipped, and the execute permission of a file is kept
 * (see fileMode). An archive beyond ZIP_LIMITS, or one that does not fit on the drive, is refused before anything is written.
 */
export async function extractZip(zipFile: string, destDir: string, onProgress?: (done: number, total: number) => void, signal?: AbortSignal, limits = ZIP_LIMITS): Promise<void> {
  const names: string[] = []
  let total = 0
  await walk(zipFile, async (_z, e) => {
    names.push(e.fileName)
    total += e.uncompressedSize
    if (names.length > limits.entries) throw new SetupError(`The THOR package holds more than ${limits.entries.toLocaleString('en-US')} files; that is not a THOR package.`)
    if (total > limits.bytes) throw new SetupError(`The THOR package unpacks to more than ${formatBytes(limits.bytes)}; that is not a THOR package.`)
  }, signal)
  const free = freeBytes(destDir)
  if (free !== undefined && free < total + 64 * 1024 ** 2) {
    throw new SetupError(`There is not enough free disk space to unpack THOR: it needs ${formatBytes(total)}, and ${formatBytes(free)} are free on that drive.`)
  }
  const top = new Set(names.map((n) => n.split('/')[0]))
  const rootDir = top.size === 1 && names.every((n) => n.includes('/')) ? [...top][0] : undefined
  const root = path.resolve(destDir)
  fs.mkdirSync(root, { recursive: true })
  let done = 0
  await walk(zipFile, (z, e) => {
    const rel = (rootDir ? e.fileName.slice(rootDir.length + 1) : e.fileName).split('/').filter(Boolean)
    if (rel.length === 0 || isSymlink(e)) return Promise.resolve()
    const target = path.resolve(root, ...rel)
    if (rel.includes('..') || path.isAbsolute(e.fileName) || (target !== root && !target.startsWith(root + path.sep))) {
      return Promise.reject(new Error(`The ZIP file holds an unsafe path: ${e.fileName}`))
    }
    if (isDir(e)) {
      fs.mkdirSync(target, { recursive: true })
      return Promise.resolve()
    }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const unix = e.versionMadeBy >> 8 === 3 ? (e.externalFileAttributes >>> 16) & 0o777 : 0
    return new Promise<void>((resolve, reject) =>
      z.openReadStream(e, (err, input) => {
        if (err || !input) return reject(err ?? new Error('Cannot read the ZIP entry'))
        input.on('data', (c: Buffer) => onProgress?.((done += c.length), total))
        pipeline(input, fs.createWriteStream(target, { mode: unix ? fileMode(unix) : 0o644 }), { signal }).then(() => {
          signal?.throwIfAborted()
          // The file mode passed to the stream is reduced by the umask; set it exactly.
          if (unix) fs.chmodSync(target, fileMode(unix))
        }).then(resolve, reject)
      })
    )
  }, signal)
}
