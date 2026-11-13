import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findBinary, findThorUtil, getThorInfo, importLicenseFile, isLite, knownLicense, licenseProbe, parseManifest, probeLicenses } from '../src/main/thor'
import { standInThor, win } from './helpers/standin-thor'

// docs/manifest.yml of the THOR 11.0.0-rc.1 packages for macOS (the Lite one says `lite: true`).
const LITE_MANIFEST = `version: 11.0.0-rc.1
os: darwin
executables:
    thor:
        - path: thor-lite-macosx
          arch:
            - amd64
            - arm64
    thor_util:
        - path: thor-lite-util
          arch:
            - amd64
            - arm64
    thunderstorm: []
min_os_version: 11.0.0
required_license_specials: []
lite: true
package_name: thor-lite-macos
`
const FULL_MANIFEST = LITE_MANIFEST.replace('thor-lite-macosx', 'thor-macosx').replace('thor-lite-util', 'thor-util').replace('lite: true', 'lite: false').replace('thor-lite-macos', 'thor-macos')

describe('package manifest', () => {
  it('reads the edition and the executable of a THOR Lite package', () => {
    expect(parseManifest(LITE_MANIFEST)).toEqual({ version: '11.0.0-rc.1', os: 'darwin', lite: true, packageName: 'thor-lite-macos', thor: 'thor-lite-macosx', util: 'thor-lite-util' })
  })
  it('reads a full package', () => {
    const m = parseManifest(FULL_MANIFEST)
    expect(m).toMatchObject({ lite: false, packageName: 'thor-macos', thor: 'thor-macosx', util: 'thor-util' })
  })
  it('copes with a manifest that says nothing', () => {
    expect(parseManifest('')).toEqual({ version: undefined, os: undefined, lite: undefined, packageName: undefined, thor: undefined, util: undefined })
  })
  it('copes with quotes and Windows line ends', () => {
    const m = parseManifest('os: "windows"\r\nexecutables:\r\n    thor:\r\n        - path: "thor64.exe"\r\nlite: false\r\n')
    expect(m).toMatchObject({ os: 'windows', thor: 'thor64.exe', lite: false })
  })
})

describe('thor-util', () => {
  const made: string[] = []
  const withFiles = (files: string[], manifest?: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-thor-util-'))
    made.push(dir)
    for (const f of files) fs.writeFileSync(path.join(dir, f), '')
    if (manifest) {
      fs.mkdirSync(path.join(dir, 'docs'))
      fs.writeFileSync(path.join(dir, 'docs', 'manifest.yml'), manifest)
    }
    return dir
  }
  afterEach(() => made.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })))

  it('is thor-lite-util in a THOR Lite package, and the manifest says so', () => {
    const dir = withFiles(['thor-lite-macosx', 'thor-lite-util'], LITE_MANIFEST)
    expect(findThorUtil(dir)).toBe(path.join(dir, 'thor-lite-util'))
  })
  it('is found by its usual names when there is no manifest, and missing when the folder has none', () => {
    // The Windows packages carry .exe files.
    const exe = (n: string) => (process.platform === 'win32' ? `${n}.exe` : n)
    const dir = withFiles([exe('thor-util')])
    expect(findThorUtil(dir)).toBe(path.join(dir, exe('thor-util')))
    expect(findThorUtil(withFiles([exe('thor-lite-util')]))).toMatch(/thor-lite-util(\.exe)?$/)
    expect(findThorUtil(withFiles(['thor-macosx']))).toBeUndefined()
  })
})

const dirs: string[] = []
const FAKE = path.join(__dirname, 'helpers', 'fake-license-thor.cjs')

/** The Windows name of a program in the tests below (findBinary looks for the names of the platform it runs on). */
const onThisPlatform = (name: string) => (win ? ({ 'thor-macosx': 'thor64.exe', 'thor-lite-macosx': 'thor-lite64.exe', 'thor-lite-linux-64': 'thor-lite64.exe' }[name] ?? name) : name)

/** A THOR folder whose executable is the license simulation, with a license file and optionally a manifest. */
function folder(opts: { exe?: string; manifest?: string; license?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-thor-lic-'))
  dirs.push(dir)
  standInThor(dir, FAKE, { names: [onThisPlatform(opts.exe ?? 'thor-macosx')] })
  if (opts.manifest) {
    fs.mkdirSync(path.join(dir, 'docs'))
    fs.writeFileSync(path.join(dir, 'docs', 'manifest.yml'), opts.manifest)
  }
  if (opts.license !== false) fs.writeFileSync(path.join(dir, 'a.lic'), 'license')
  return dir
}
const callsFile = () => path.join(os.tmpdir(), `fake-license-calls-${process.pid}.log`)
const calls = (): string[][] => {
  try {
    return fs.readFileSync(callsFile(), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
const license = (kind: string) => {
  process.env.FAKE_LICENSE = kind
  process.env.FAKE_CALLS_FILE = callsFile()
}

afterEach(() => {
  delete process.env.FAKE_LICENSE
  delete process.env.FAKE_CALLS_FILE
  fs.rmSync(callsFile(), { force: true })
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

// The names of THOR on macOS and Linux; findBinary looks for those of the platform it runs on.
describe.skipIf(process.platform === 'win32')('finding THOR', () => {
  it('finds the executable named in the manifest, and the Lite names without one', () => {
    const lite = folder({ exe: 'thor-lite-macosx', manifest: LITE_MANIFEST })
    expect(findBinary(lite)).toBe(path.join(lite, 'thor-lite-macosx'))
    const bare = folder({ exe: 'thor-lite-macosx' })
    expect(findBinary(bare)).toBe(path.join(bare, 'thor-lite-macosx'))
    const linux = folder({ exe: 'thor-lite-linux-64' })
    expect(findBinary(linux)).toBe(path.join(linux, 'thor-lite-linux-64'))
  })
  it('never takes a backup copy or the utility for THOR', () => {
    const dir = folder({ exe: 'thor-macosx' })
    fs.writeFileSync(path.join(dir, 'thor-macosx-backup'), '')
    fs.writeFileSync(path.join(dir, 'thor-util'), '')
    expect(findBinary(dir)).toBe(path.join(dir, 'thor-macosx'))
    const onlyUtil = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-thor-lic-'))
    dirs.push(onlyUtil)
    fs.writeFileSync(path.join(onlyUtil, 'thor-lite-util'), '')
    expect(findBinary(onlyUtil)).toBeUndefined()
  })
  it('knows THOR Lite from the manifest, or from the name of the executable', () => {
    expect(isLite(folder({ exe: 'thor-lite-macosx', manifest: LITE_MANIFEST }))).toBe(true)
    expect(isLite(folder({ manifest: FULL_MANIFEST }))).toBe(false)
    // the manifest wins over the name
    expect(isLite(folder({ exe: 'thor-lite-macosx', manifest: FULL_MANIFEST }), 'thor-lite-macosx')).toBe(false)
    expect(isLite(folder({ exe: 'thor-lite-macosx' }), 'thor-lite-macosx')).toBe(true)
    expect(isLite(folder(), 'thor-macosx')).toBe(false)
  })
})

describe('asking THOR what the license covers', () => {
  it.each([
    ['startup-error', /Signature database could not be opened/],
    ['error-finish', /Signature database could not be opened/],
    ['crash', /code 3: Scanner initialization crashed/],
    ['unfinished', /did not log successful scan completion/]
  ])('does not advertise capabilities after %s', async (kind, diagnostic) => {
    license(String(kind))
    const r = await probeLicenses(folder())
    expect(r.usable).toBe(false)
    expect(r.scanMode).toBeUndefined()
    expect(r.capabilities).toMatchObject({ lab: false, hostname: false, pathRemap: false, fileScan: false, auditTrail: false })
    expect(r.messages.some((m) => m.level === 'Error' && (diagnostic as RegExp).test(m.message))).toBe(true)
  })

  it.each([
    ['startup-error', ['Signature database could not be opened']],
    ['error-finish', ['Signature database could not be opened']],
    ['crash', ["THOR's license check exited with code 3: Scanner initialization crashed"]],
    ['unfinished', ["THOR's license check did not log successful scan completion."]]
  ])('names what went wrong after %s, because the license is not the reason', async (kind, problems) => {
    license(String(kind))
    expect((await probeLicenses(folder())).problems).toEqual(problems)
  })

  it('lists a repeated error once, and at most five different ones', async () => {
    license('many-errors')
    expect((await probeLicenses(folder())).problems).toEqual(['Feature scanner has no corresponding YARA rule', 'Component 1 failed', 'Component 2 failed', 'Component 3 failed', 'Component 4 failed'])
  })

  it.each(['none', 'missing'])('names no problem with THOR when the license is the reason (%s)', async (kind) => {
    license(kind)
    const r = await probeLicenses(folder())
    expect(r.usable).toBe(false)
    expect(r.problems).toEqual([])
  })

  it.each(['lab', 'lite'])('has no problem to name when a scan can be started (%s)', async (kind) => {
    license(kind)
    const r = await probeLicenses(folder())
    expect(r.usable).toBe(true)
    expect(r.problems).toBeUndefined()
  })

  it('a Forensic Lab license covers everything and takes a single start', async () => {
    license('lab')
    const r = await probeLicenses(folder())
    expect(r).toMatchObject({ usable: true, scanMode: 'lab', capabilities: { lab: true, hostname: true, pathRemap: true, fileScan: true, auditTrail: true, reasons: {} } })
    expect(calls()).toHaveLength(1)
    const a = calls()[0]
    expect(a).toEqual(expect.arrayContaining(['--lab', '--overwrite-hostname', '--path-remap']))
  })

  it('THOR Lite: no lab mode, no host name, no original locations, no audit trail, but file scans work', async () => {
    license('lite')
    const r = await probeLicenses(folder())
    expect(r.usable).toBe(true)
    expect(r.scanMode).toBe('filescan')
    expect(r.capabilities).toMatchObject({ lab: false, hostname: false, pathRemap: false, fileScan: true, auditTrail: false })
    // THOR's own reason, first sentence only
    expect(r.capabilities?.reasons.lab).toBe("The current license type doesn't allow lab mode scans.")
    expect(r.capabilities?.reasons.hostname).toBe("The current license type doesn't allow setting the hostname.")
    expect(r.capabilities?.reasons.pathRemap).toBe("The current license type doesn't allow virtual mapping.")
    // Refusing a flag is not a rejected license: the license is fine, so nothing is listed as rejected.
    expect(r.licenses).toEqual([])
    // the plain file scan that proves it works uses the presets of lab mode
    const last = calls().at(-1)!
    expect(last).toEqual(expect.arrayContaining(['-a', 'Filescan', '--deep', '--no-resource-check', '--cross-platform-paths', '--no-thordb']))
    expect(last).not.toContain('--lab')
  })

  it('a license that covers the host name rewrite but not lab mode is found out flag by flag', async () => {
    license('hostname')
    const r = await probeLicenses(folder())
    expect(r.scanMode).toBe('filescan')
    expect(r.capabilities).toMatchObject({ lab: false, hostname: true, pathRemap: false, fileScan: true })
    expect(r.capabilities?.reasons.hostname).toBeUndefined()
  })

  it('an expired license is rejected with THOR’s reason and nothing can be started', async () => {
    license('none')
    const r = await probeLicenses(folder())
    expect(r.usable).toBe(false)
    expect(r.scanMode).toBeUndefined()
    expect(r.capabilities).toMatchObject({ lab: false, fileScan: false })
    expect(r.licenses.map((l) => l.reason)).toEqual(['The license has expired.'])
  })

  it('says it could not tell while another THOR instance holds the scan lock', async () => {
    license('busy')
    const r = await probeLicenses(folder())
    expect(r).toMatchObject({ busy: true, usable: false })
    expect(r.capabilities).toBeUndefined()
  })
})

describe('the license answer is kept', () => {
  it('asks THOR once per executable and set of license files', async () => {
    license('lite')
    const dir = folder()
    const first = await licenseProbe(dir)
    const started = calls().length
    expect(started).toBeGreaterThan(1)
    expect(knownLicense(dir)).toEqual(first)
    expect(await licenseProbe(dir)).toEqual(first)
    expect(calls()).toHaveLength(started)
    // concurrent callers share one probe
    const dir2 = folder()
    const [a, b] = await Promise.all([licenseProbe(dir2), licenseProbe(dir2)])
    expect(a).toEqual(b)
    expect(calls()).toHaveLength(started * 2)
  })

  it('asks again when told to, and when a license file arrives', async () => {
    license('lab')
    const dir = folder({ license: false })
    await licenseProbe(dir)
    expect(calls()).toHaveLength(1)
    await licenseProbe(dir, true)
    expect(calls()).toHaveLength(2)
    fs.writeFileSync(path.join(dir, 'new.lic'), 'license')
    expect(knownLicense(dir)).toBeUndefined() // the old answer is about other files
    await licenseProbe(dir)
    expect(calls()).toHaveLength(3)
  })

  it('does not replace a real answer with "busy"', async () => {
    license('lite')
    const dir = folder()
    const real = await licenseProbe(dir)
    process.env.FAKE_LICENSE = 'busy'
    const again = await licenseProbe(dir, true)
    expect(again).toEqual(real)
    expect(again.busy).toBeUndefined()
  })
})

describe('information about the THOR folder', () => {
  it('reports the edition, the mode and what the license covers', async () => {
    license('lite')
    const dir = folder({ exe: 'thor-lite-macosx', manifest: LITE_MANIFEST })
    const before = await getThorInfo(dir, false)
    expect(before).toMatchObject({ ok: true, lite: true, packageName: 'thor-lite-macos', version: '11.0.0-fake' })
    expect(before.capabilities).toBeUndefined() // not asked yet: no THOR run for a plain look
    expect(before.licenseUsable).toBeUndefined()
    const info = await getThorInfo(dir, true)
    expect(info).toMatchObject({ licenseUsable: true, scanMode: 'filescan', licenseFiles: ['a.lic'] })
    expect(info.capabilities?.lab).toBe(false)
    // later plain looks carry the answer along
    expect(await getThorInfo(dir, false)).toMatchObject({ scanMode: 'filescan', licenseUsable: true })
  })

  it('carries what THOR reported when it failed for another reason than the license', async () => {
    license('startup-error')
    const info = await getThorInfo(folder(), true)
    expect(info).toMatchObject({ ok: true, licenseUsable: false, checkProblems: ['Signature database could not be opened'] })
  })

  it.each(['none', 'missing', 'lab'])('names no THOR problem when the license is the reason or nothing is wrong (%s)', async (kind) => {
    license(kind)
    const info = await getThorInfo(folder(), true)
    expect(info.checkProblems).toBeUndefined()
  })

  it('does not call a license unusable when THOR could not be asked', async () => {
    license('busy')
    const info = await getThorInfo(folder(), true)
    expect(info.ok).toBe(true)
    expect(info.licenseUsable).toBeUndefined()
  })
})

describe('importing a license', () => {
  const tmp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lic-import-'))
    dirs.push(d)
    return d
  }
  const write = (dir: string, name: string, content: string) => {
    fs.writeFileSync(path.join(dir, name), content)
    return path.join(dir, name)
  }

  it('copies the license into the THOR folder and says where it went', () => {
    const thor = tmp()
    const file = write(tmp(), 'thor-lab-1-2-20260101-20270101.lic', 'lab license')
    expect(importLicenseFile(thor, file)).toBe(path.join(thor, 'thor-lab-1-2-20260101-20270101.lic'))
    expect(fs.readFileSync(path.join(thor, 'thor-lab-1-2-20260101-20270101.lic'), 'utf8')).toBe('lab license')
  })

  it('leaves a license alone that was picked from inside the THOR folder: nothing is copied over itself', () => {
    // A license downloaded straight into the THOR folder is a natural thing to pick. It has to be there afterwards, as it was.
    const thor = tmp()
    const file = write(thor, 'a-license.lic', 'the license')
    fs.utimesSync(file, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'))
    const before = fs.statSync(file).mtimeMs
    // Node copies a file onto itself without harm on macOS and Linux, but on Windows that is a sharing violation: so it is not tried.
    const copy = vi.spyOn(fs, 'copyFileSync')
    try {
      expect(importLicenseFile(thor, file)).toBe(file)
      expect(copy).not.toHaveBeenCalled()
    } finally {
      copy.mockRestore()
    }
    expect(fs.readFileSync(file, 'utf8')).toBe('the license')
    expect(fs.statSync(file).mtimeMs).toBe(before)
  })

  it('accepts the same license again, and refuses a different one under the same name', () => {
    const thor = tmp()
    const a = write(tmp(), 'x.lic', 'one')
    importLicenseFile(thor, a)
    expect(() => importLicenseFile(thor, a)).not.toThrow()
    const other = write(tmp(), 'x.lic', 'two')
    expect(() => importLicenseFile(thor, other)).toThrow(/different license named x\.lic already exists/)
    expect(fs.readFileSync(path.join(thor, 'x.lic'), 'utf8')).toBe('one')
  })

  it('wants a .lic file', () => {
    expect(() => importLicenseFile(tmp(), write(tmp(), 'notes.txt', 'x'))).toThrow(/\.lic/)
  })
})
