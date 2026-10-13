import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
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

/** Saves the license in the THOR folder, then gets THOR from the update server with the license's MD5 hash and unpacks it there. */
async function placeLicenseAndProgram(o: Where, lic: { name: string; data: Buffer }, withProgram: boolean): Promise<SetupResult> {
  fs.mkdirSync(o.thorDir, { recursive: true })
  const licenseFile = path.join(o.thorDir, lic.name)
  fs.writeFileSync(licenseFile, lic.data)
  if (!withProgram) return { thorDir: o.thorDir, licenseFile }

  const products = thorProducts(o.platform, o.arch)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-setup-'))
  try {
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
    await extractZip(zip, o.thorDir, (done, total) => o.onProgress?.({ phase: 'extract', done, total }))
    if (!findBinary(o.thorDir)) throw new SetupError(`The download holds no THOR program for ${o.platform} (${program.product}).`)
    const record = { ...program, at: new Date().toISOString() }
    writeDownloadRecord(o.thorDir, record)
    return { thorDir: o.thorDir, licenseFile, program: record }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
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
