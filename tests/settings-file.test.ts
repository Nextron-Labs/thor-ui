import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normaliseSettings, readSettings, salvageFolders, SETTINGS_VERSION, writeSettings } from '../src/main/settingsFile'
import type { Settings } from '../src/shared/types'

const defaults: Settings = { thorDir: '', resultsDir: '/default/results', maxConcurrent: 2, threadBudget: 8, auditTrail: false, customFlags: '' }
const CORES = 8
const dirs: string[] = []
function folder() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-settings-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      fs.chmodSync(path.join(d, 'settings.json'), 0o644)
    } catch {
      /* not there */
    }
    fs.rmSync(d, { recursive: true, force: true })
  }
})
const good = { thorDir: '/opt/thor', resultsDir: '/cases/results', maxConcurrent: 3, threadBudget: 4, auditTrail: true, customFlags: '--timeout 24' }
const BOM = String.fromCharCode(0xfeff)

describe('reading settings.json', () => {
  it('starts with the defaults when there is no file yet, and says nothing', () => {
    const r = readSettings(path.join(folder(), 'settings.json'), defaults, CORES)
    expect(r.settings).toMatchObject(defaults)
    expect(r.problem).toBeUndefined()
    expect(r.locked).toBeFalsy()
  })

  it('reads a valid file as it is', () => {
    const file = path.join(folder(), 'settings.json')
    fs.writeFileSync(file, JSON.stringify(good))
    const r = readSettings(file, defaults, CORES)
    expect(r.settings).toMatchObject(good)
    expect(r.problem).toBeUndefined()
  })

  it('reads a file that Notepad or Windows PowerShell saved with a byte order mark', () => {
    const file = path.join(folder(), 'settings.json')
    fs.writeFileSync(file, BOM + JSON.stringify(good, null, 2))
    const r = readSettings(file, defaults, CORES)
    expect(r.settings.thorDir).toBe('/opt/thor')
    expect(r.settings.resultsDir).toBe('/cases/results')
    expect(r.problem).toBeUndefined()
    expect(fs.existsSync(file)).toBe(true)
  })

  it('sets a file that was cut short aside, recovers both folders from it and says so', () => {
    const dir = folder()
    const file = path.join(dir, 'settings.json')
    const text = JSON.stringify({ ...good, thorDir: 'C:\\Tools\\THOR "11"' }, null, 2)
    fs.writeFileSync(file, text.slice(0, text.indexOf('"maxConcurrent"') + 8))
    const r = readSettings(file, defaults, CORES, new Date('2026-11-12T22:30:05Z'))
    expect(r.settings.thorDir).toBe('C:\\Tools\\THOR "11"')
    expect(r.settings.resultsDir).toBe('/cases/results')
    expect(r.settings.maxConcurrent).toBe(defaults.maxConcurrent)
    expect(r.locked).toBeFalsy()
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'settings.json.unreadable-20261112223005'), 'utf8')).toContain('"maxConc')
    expect(r.problem).toMatch(/cut short or not valid JSON/)
    expect(r.problem).toMatch(/kept as settings\.json\.unreadable-20261112223005/)
    expect(r.problem).toMatch(/The THOR folder and the results folder were recovered from it/)
  })

  it('keeps every damaged copy under its own name', () => {
    const dir = folder()
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, '{"thorDir": "/a"')
    readSettings(file, defaults, CORES, new Date('2026-11-12T10:00:00Z'))
    fs.writeFileSync(file, '{"thorDir": "/b"')
    readSettings(file, defaults, CORES, new Date('2026-11-12T11:00:00Z'))
    expect(fs.readdirSync(dir).sort()).toEqual(['settings.json.unreadable-20261112100000', 'settings.json.unreadable-20261112110000'])
  })

  it('treats an empty file and a file without an object as damaged', () => {
    for (const [body, why] of [['', 'it is empty'], ['[1,2]', 'it does not hold settings'], ['null', 'it does not hold settings']]) {
      const file = path.join(folder(), 'settings.json')
      fs.writeFileSync(file, body)
      const r = readSettings(file, defaults, CORES)
      expect(r.settings).toMatchObject(defaults)
      expect(r.problem).toContain(why)
      expect(r.problem).toContain('All settings are back at their defaults')
    }
  })

  it('replaces only the fields that cannot be used, names them, and never leaves the concurrency limit without a number', () => {
    const file = path.join(folder(), 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ ...good, thorDir: 5, maxConcurrent: 'abc', auditTrail: 'yes' }))
    const r = readSettings(file, defaults, CORES)
    expect(r.settings.thorDir).toBe('')
    expect(r.settings.maxConcurrent).toBe(2)
    expect(r.settings.auditTrail).toBe(false)
    expect(r.settings.resultsDir).toBe('/cases/results')
    expect(r.settings.threadBudget).toBe(4)
    expect(r.problem).toMatch(/back at their defaults: THOR folder, maximum concurrent scans, audit trail/)
    expect(fs.existsSync(file)).toBe(true)
  })

  it('lowers a CPU budget above the cores of this computer without calling it a problem (settings travel with a portable drive)', () => {
    const file = path.join(folder(), 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ ...good, threadBudget: 64 }))
    const r = readSettings(file, defaults, CORES)
    expect(r.settings.threadBudget).toBe(8)
    expect(r.problem).toBeUndefined()
  })

  it('keeps what a newer version wrote and says that the file is newer', () => {
    const file = path.join(folder(), 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ ...good, version: SETTINGS_VERSION + 1, futureOption: { on: true } }))
    const r = readSettings(file, defaults, CORES)
    expect(r.settings.thorDir).toBe('/opt/thor')
    expect(r.extras).toEqual({ futureOption: { on: true } })
    expect(r.problem).toMatch(/newer version of THOR UI/)
    writeSettings(file, { ...r.settings, maxConcurrent: 5 }, r)
    const back = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(back).toMatchObject({ futureOption: { on: true }, version: SETTINGS_VERSION + 1, maxConcurrent: 5 })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('leaves a file it cannot read alone and says so', () => {
    const file = path.join(folder(), 'settings.json')
    fs.writeFileSync(file, JSON.stringify(good))
    fs.chmodSync(file, 0o000)
    const r = readSettings(file, defaults, CORES)
    expect(r.locked).toBe(true)
    expect(r.problem).toMatch(/could not be read \(EACCES\)/)
    expect(r.settings).toMatchObject(defaults)
    fs.chmodSync(file, 0o644)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(good)
  })
})

describe('writing settings.json', () => {
  it('writes the whole file with its version and leaves no temporary file behind', () => {
    const dir = folder()
    const file = path.join(dir, 'settings.json')
    writeSettings(file, good as Settings, { extras: {}, version: SETTINGS_VERSION })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ...good, version: SETTINGS_VERSION })
    expect(fs.readdirSync(dir)).toEqual(['settings.json'])
  })

  it('throws when the file cannot be written and leaves the old one as it was', () => {
    const dir = folder()
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, JSON.stringify(good))
    // A folder where the file should go: the move into place fails, as it would on a full or read-only disk.
    fs.mkdirSync(path.join(dir, 'settings.json.d'))
    expect(() => writeSettings(path.join(dir, 'settings.json.d'), good as Settings, { extras: {}, version: 1 })).toThrow()
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(good)
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })
})

describe('settings from the page', () => {
  it('names a value that is not valid instead of saving it', () => {
    const { replaced } = normaliseSettings({ ...good, thorDir: 5, resultsDir: {}, maxConcurrent: 'x', threadBudget: -1 }, defaults, CORES)
    expect(replaced).toEqual(['thorDir', 'resultsDir', 'maxConcurrent'])
  })

  it('keeps the current value of a field the page did not send', () => {
    const { settings, replaced } = normaliseSettings({ maxConcurrent: 4 }, { ...defaults, thorDir: '/opt/thor' }, CORES)
    expect(settings.thorDir).toBe('/opt/thor')
    expect(settings.maxConcurrent).toBe(4)
    expect(replaced).toEqual([])
  })
})

describe('recovering the folders from a damaged file', () => {
  it('finds complete values only', () => {
    expect(salvageFolders('{"thorDir": "/opt/thor", "resultsDir": "/cases/res')).toEqual({ thorDir: '/opt/thor' })
    expect(salvageFolders('{"resultsDir": "D:\\\\Cases\\\\results",')).toEqual({ resultsDir: 'D:\\Cases\\results' })
    expect(salvageFolders('garbage')).toEqual({})
  })
})
