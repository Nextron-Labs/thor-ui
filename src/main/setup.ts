import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SetupPick, SetupProgress, SetupResult } from '../shared/types'
import { downloadLicense, issueLicense, SetupError, type PortalClient } from './portal'
import { findBinary } from './thor'
import { downloadProgram, thorProduct } from './update'
import { extractZip } from './unzip'

export interface InstallOptions {
  portal: PortalClient
  updateBase: string
  /** Where the license (and, when `program` is set, THOR) is put. */
  thorDir: string
  /** Also download the THOR program. */
  program: boolean
  pick: SetupPick
  hostname: string
  platform: NodeJS.Platform
  arch: string
  onProgress?: (p: SetupProgress) => void
  signal?: AbortSignal
}

/**
 * 1. Get the license for this host name from the Customer Portal (an existing one, or a new one issued on a contract).
 * 2. When the program is wanted: get THOR from the update server, which needs the MD5 hash of that license file.
 */
export async function install(o: InstallOptions): Promise<SetupResult> {
  const product = o.program ? thorProduct(o.platform, o.arch) : undefined
  o.onProgress?.({ phase: 'license' })
  const licenseId = 'licenseId' in o.pick ? o.pick.licenseId : await issueLicense(o.portal, o.pick.contractId, o.hostname)
  const lic = await downloadLicense(o.portal, licenseId)
  const md5 = crypto.createHash('md5').update(lic.data).digest('hex')

  fs.mkdirSync(o.thorDir, { recursive: true })
  const licenseFile = path.join(o.thorDir, lic.name)
  fs.writeFileSync(licenseFile, lic.data)
  if (!product) return { thorDir: o.thorDir, licenseFile }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-setup-'))
  try {
    const zip = path.join(tmp, 'thor.zip')
    const program = await downloadProgram({
      base: o.updateBase,
      lic: md5,
      product,
      dest: zip,
      signal: o.signal,
      onProgress: (done, total) => o.onProgress?.({ phase: 'download', done, total })
    })
    o.onProgress?.({ phase: 'extract', done: 0 })
    await extractZip(zip, o.thorDir, (done, total) => o.onProgress?.({ phase: 'extract', done, total }))
    if (!findBinary(o.thorDir)) throw new SetupError(`The download holds no THOR program for ${o.platform} (${product}).`)
    return { thorDir: o.thorDir, licenseFile, program }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}
