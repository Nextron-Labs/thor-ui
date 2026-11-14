import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { SetupPick, SetupProgress, SetupResult } from '../shared/types'
import { downloadLicense, issueLicense, SetupError, type PortalClient } from './portal'
import { findBinary, findThorUtil, isPackagePart, writeDownloadRecord } from './thor'
import { checkUpdateServer, downloadProgram, thorProducts } from './update'
import { extractZip } from './unzip'

/** Staging folders are siblings of the THOR folder with this prefix; one left by a crash is cleaned up by cleanStaging. */
const STAGING_PREFIX = '.thorlab-setup-'
/** Inside a staging folder: the THOR folder it was made for, so a previous folder left there can be put back. */
const TARGET_FILE = 'target.txt'

/**
 * What a new download takes over from the THOR folder it replaces: everything but the old package (see isPackagePart). Merging the whole
 * old folder kept stale signatures and old programs next to the new ones, one of which findBinary could prefer (audit L-29). The new
 * package and license win over a file of the same name. Copied asynchronously: a folder full of reports must not hold the window.
 */
async function carryOverUserFiles(from: string, to: string) {
  // The programs the old package's manifest names, whatever they are called.
  const programs = new Set([findBinary(from), findThorUtil(from)].filter((f): f is string => !!f).map((f) => path.relative(from, f).split(/[\\/]/)[0]))
  for (const name of fs.readdirSync(from)) {
    if (isPackagePart(name) || programs.has(name)) continue
    await fs.promises.cp(path.join(from, name), path.join(to, name), { recursive: true, force: false, errorOnExist: false })
  }
}

/**
 * Staging folders left behind next to the THOR folder by a setup that did not end (the application was closed or crashed). One that
 * still holds the previous THOR folder is put back when that folder is missing, and is otherwise left for the person (they were told
 * where it is). The rest is removed. Run before a setup and once at start.
 */
export function cleanStaging(parent: string): void {
  let names: string[]
  try {
    names = fs.readdirSync(parent).filter((n) => n.startsWith(STAGING_PREFIX))
  } catch {
    return
  }
  for (const n of names) {
    const dir = path.join(parent, n)
    const previous = path.join(dir, 'previous')
    if (fs.existsSync(previous)) {
      let target: string | undefined
      try {
        target = fs.readFileSync(path.join(dir, TARGET_FILE), 'utf8').trim()
      } catch {
        /* unknown: left alone */
      }
      if (!target || fs.existsSync(target)) continue
      try {
        fs.renameSync(previous, target)
      } catch {
        continue
      }
    }
    removeQuietly(dir)
  }
}

interface Where {
  updateBase: string
  /** Where the license (and THOR) is put. */
  thorDir: string
  platform: NodeJS.Platform
  arch: string
  /** Download from the development release of the tech preview (channel development). */
  development?: boolean
  onProgress?: (p: SetupProgress) => void
  signal?: AbortSignal
  /** How often and how far apart a folder that Windows will not move is tried again. A hook for tests; the defaults suit the application. */
  moveRetry?: { attempts?: number; pauseMs?: number }
}

/** What Windows answers when it cannot move a folder at the moment. */
const FOLDER_LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES'])

interface MoveOptions {
  platform: NodeJS.Platform
  signal?: AbortSignal
  /** Said to the user when the folder stays locked. */
  locked: string
  attempts?: number
  pauseMs?: number
}

/**
 * Moves a folder. Windows refuses while something still holds a file inside it (antivirus scanning what was just written, the
 * search indexer, a window open in the folder) and lets go within seconds, which is why npm and Vite try again. So there the move is
 * retried for about fifteen seconds before it counts as failed. Elsewhere these errors are real and the first one is final.
 */
export async function moveFolder(from: string, to: string, o: MoveOptions): Promise<void> {
  const { platform, signal, locked, attempts = 12, pauseMs = 250 } = o
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to)
      return
    } catch (e: any) {
      if (platform !== 'win32' || !FOLDER_LOCKED.has(e?.code)) throw e
      if (attempt >= attempts) throw new SetupError(`${locked} (${e.code})`)
      await delay(Math.min(pauseMs * attempt, 2000), undefined, { signal })
    }
  }
}

/** Housekeeping: a file that antivirus still holds must neither fail a setup that worked nor hide why one failed. */
function removeQuietly(dir: string) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    /* it stays behind, hidden, in the application's data folder */
  }
}

/** The program and thor-util must be executable whatever the archive said about them. */
function makeExecutable(dir: string, platform: NodeJS.Platform) {
  if (platform === 'win32') return
  for (const f of [findBinary(dir), findThorUtil(dir)]) {
    if (f) fs.chmodSync(f, (fs.statSync(f).mode & 0o777) | 0o755)
  }
}

/** Downloads and unpacks into a sibling staging folder; the selected folder changes only after setup succeeds. */
async function placeLicenseAndProgram(o: Where, lic: { name: string; data: Buffer }, withProgram: boolean): Promise<SetupResult> {
  o.signal?.throwIfAborted()
  const licenseFile = path.join(o.thorDir, lic.name)
  if (!withProgram) {
    fs.mkdirSync(o.thorDir, { recursive: true })
    fs.writeFileSync(licenseFile, lic.data)
    return { thorDir: o.thorDir, licenseFile }
  }

  const products = thorProducts(o.platform, o.arch)
  const dest = fs.existsSync(o.thorDir) ? fs.realpathSync(o.thorDir) : path.resolve(o.thorDir)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  cleanStaging(path.dirname(dest))
  // A sibling can be renamed into place even when THOR is kept on a different drive from the system's temp folder.
  const tmp = fs.mkdtempSync(path.join(path.dirname(dest), STAGING_PREFIX))
  const staged = path.join(tmp, 'program')
  const backup = path.join(tmp, 'previous')
  let backupHeld = false
  try {
    fs.writeFileSync(path.join(tmp, TARGET_FILE), dest)
    fs.mkdirSync(staged)
    fs.writeFileSync(path.join(staged, lic.name), lic.data)
    const zip = path.join(tmp, 'thor.zip')
    const program = await downloadProgram({
      base: o.updateBase,
      lic: crypto.createHash('md5').update(lic.data).digest('hex'),
      products,
      dest: zip,
      development: o.development,
      signal: o.signal,
      onProgress: (done, total) => o.onProgress?.({ phase: 'download', done, total })
    })
    o.onProgress?.({ phase: 'extract', done: 0 })
    await extractZip(zip, staged, (done, total) => o.onProgress?.({ phase: 'extract', done, total }), o.signal)
    o.signal?.throwIfAborted()
    if (!findBinary(staged)) throw new SetupError(`The download holds no THOR program for ${o.platform} (${program.product}).`)
    makeExecutable(staged, o.platform)
    const record = { ...program, at: new Date().toISOString() }
    writeDownloadRecord(staged, record)
    // The person's own files from the folder it replaces; the freshly downloaded package and license win over them.
    if (fs.existsSync(dest)) await carryOverUserFiles(dest, staged)
    o.signal?.throwIfAborted()
    const move = { platform: o.platform, ...o.moveRetry }
    if (fs.existsSync(dest)) {
      await moveFolder(dest, backup, { ...move, signal: o.signal, locked: `Windows would not replace the existing THOR folder ${dest}: something still holds a file in it (THOR itself, antivirus, the search indexer or an open window). Close it and try again.` })
      backupHeld = true
    }
    try {
      await moveFolder(staged, dest, { ...move, signal: o.signal, locked: `Windows would not put the new THOR folder in place at ${dest}: something still holds files in it (antivirus or the search indexer). Try again in a moment.` })
      backupHeld = false
    } catch (e: any) {
      if (backupHeld) {
        try {
          // Not cancellable: the previous folder goes back whatever happens.
          await moveFolder(backup, dest, { ...move, locked: 'Windows would not give the previous THOR folder back' })
          backupHeld = false
        } catch {
          throw new SetupError(`THOR could not be installed (${e?.message ?? e}), and the previous THOR folder could not be put back. It is kept in ${backup}.`)
        }
      }
      throw e
    }
    return { thorDir: o.thorDir, licenseFile, program: record }
  } finally {
    // If rolling back failed, leave the previous folder recoverable instead of removing the only copy.
    if (!backupHeld) removeQuietly(tmp)
  }
}

export interface InstallOptions extends Where {
  portal: PortalClient
  /** Also download the THOR program. */
  program: boolean
  pick: SetupPick
  hostname: string
}

/**
 * A license was issued on the contract for this setup, and then THOR could not be put in place. The license is kept (in the THOR
 * folder, see keepLicense) and the message says so: a retry finds it in the portal and uses no further license (audit M-20).
 */
export class IssuedLicenseKept extends SetupError {
  constructor(
    readonly licenseId: string,
    readonly file: string | undefined,
    why: string
  ) {
    super(
      `A new license was issued for this workstation on your contract${file ? ` and saved as ${file}` : ''}. THOR was not downloaded: ${why}\n` +
        'Try again: the portal has this license now, so it is downloaded again and no further license of your contract is used.'
    )
  }
}

/** Saves a license next to where THOR goes, under a name that does not replace a different license. Undefined when it cannot be written. */
function keepLicense(dir: string, lic: { name: string; data: Buffer }, id: string): string | undefined {
  try {
    fs.mkdirSync(dir, { recursive: true })
    let file = path.join(dir, lic.name)
    if (fs.existsSync(file) && !fs.readFileSync(file).equals(lic.data)) file = path.join(dir, `${path.basename(lic.name, '.lic')}-${id.slice(0, 8)}.lic`)
    fs.writeFileSync(file, lic.data)
    return file
  } catch {
    return undefined
  }
}

/** What the person did and what failed, in words that fit after "THOR was not downloaded:". */
const whyNot = (e: unknown, signal?: AbortSignal) => (signal?.aborted ? 'the download was cancelled.' : `${(e as Error)?.message ?? e}`.replace(/\.?$/, '.'))

/**
 * 1. Get the license for this host name from the Customer Portal (an existing one, or a new one issued on a contract).
 * 2. When the program is wanted: get THOR from the update server, which needs the MD5 hash of that license file.
 *
 * Issuing uses up one license of the contract, so before it the update server must be reachable, and the issue call itself is not
 * cancelled half way (the portal may have issued the license when the answer is dropped). A license issued here and then left without a
 * THOR is kept and said (IssuedLicenseKept).
 */
export async function install(o: InstallOptions): Promise<SetupResult> {
  const reused = 'licenseId' in o.pick
  let licenseId: string
  let lic: { name: string; data: Buffer }
  if ('licenseId' in o.pick) {
    o.onProgress?.({ phase: 'license' })
    licenseId = o.pick.licenseId
    lic = await downloadLicense(o.portal, licenseId)
  } else {
    if (o.program) {
      o.onProgress?.({ phase: 'check' })
      await checkUpdateServer(o.updateBase, o.signal)
    }
    o.signal?.throwIfAborted()
    o.onProgress?.({ phase: 'issue' })
    const once = { ...o.portal, signal: undefined }
    licenseId = await issueLicense(once, o.pick.contractId, o.hostname)
    lic = await downloadLicense(once, licenseId)
  }
  try {
    const result = await placeLicenseAndProgram(o, lic, o.program)
    return { ...result, license: { id: licenseId, reused } }
  } catch (e) {
    if (reused || !o.program) throw e
    throw new IssuedLicenseKept(licenseId, keepLicense(o.thorDir, lic, licenseId), whyNot(e, o.signal))
  }
}

/** A license file the user already has: it is copied to the THOR folder and THOR is downloaded for it. */
export async function installForLicenseFile(o: Where & { file: string }): Promise<SetupResult> {
  if (!/\.lic$/i.test(o.file)) throw new SetupError('Select a .lic file.')
  const data = fs.readFileSync(o.file)
  if (data.length === 0) throw new SetupError('The license file is empty.')
  return placeLicenseAndProgram(o, { name: path.basename(o.file), data }, true)
}
