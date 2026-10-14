import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { SetupPick, SetupProgress, SetupResult } from '../shared/types'
import { downloadLicense, issueLicense, SetupError, type PortalClient } from './portal'
import { findBinary, writeDownloadRecord } from './thor'
import { downloadProgram, thorProducts } from './update'
import { extractZip } from './unzip'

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
  // A sibling can be renamed into place even when THOR is kept on a different drive from the system's temp folder.
  const tmp = fs.mkdtempSync(path.join(path.dirname(dest), '.thorlab-setup-'))
  const staged = path.join(tmp, 'program')
  const backup = path.join(tmp, 'previous')
  let backupHeld = false
  try {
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
    const record = { ...program, at: new Date().toISOString() }
    writeDownloadRecord(staged, record)
    // Preserve extra files from a previous setup attempt without letting them replace the freshly downloaded package or license.
    if (fs.existsSync(dest)) fs.cpSync(dest, staged, { recursive: true, force: false })
    o.signal?.throwIfAborted()
    if (fs.existsSync(dest)) {
      fs.renameSync(dest, backup)
      backupHeld = true
    }
    try {
      fs.renameSync(staged, dest)
      backupHeld = false
    } catch (e) {
      if (backupHeld) {
        fs.renameSync(backup, dest)
        backupHeld = false
      }
      throw e
    }
    return { thorDir: o.thorDir, licenseFile, program: record }
  } finally {
    // If rolling back failed, leave the previous folder recoverable instead of removing the only copy.
    if (!backupHeld) fs.rmSync(tmp, { recursive: true, force: true })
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
 * 1. Get the license for this host name from the Customer Portal (an existing one, or a new one issued on a contract).
 * 2. When the program is wanted: get THOR from the update server, which needs the MD5 hash of that license file.
 */
export async function install(o: InstallOptions): Promise<SetupResult> {
  o.onProgress?.({ phase: 'license' })
  const reused = 'licenseId' in o.pick
  const licenseId = 'licenseId' in o.pick ? o.pick.licenseId : await issueLicense(o.portal, o.pick.contractId, o.hostname)
  const result = await placeLicenseAndProgram(o, await downloadLicense(o.portal, licenseId), o.program)
  return { ...result, license: { id: licenseId, reused } }
}

/** A license file the user already has: it is copied to the THOR folder and THOR is downloaded for it. */
export async function installForLicenseFile(o: Where & { file: string }): Promise<SetupResult> {
  if (!/\.lic$/i.test(o.file)) throw new SetupError('Select a .lic file.')
  const data = fs.readFileSync(o.file)
  if (data.length === 0) throw new SetupError('The license file is empty.')
  return placeLicenseAndProgram(o, { name: path.basename(o.file), data }, true)
}
