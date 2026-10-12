import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { APP_TOKEN, appFolder, dataDirFor, ensureWritableDir, freeSpace, fromStoredPath, isTranslocated, toStoredPath, unwritableMessage } from '../src/main/paths'

describe('where "beside the app" is', () => {
  it('Windows portable exe: the launcher reports the real folder (the exe itself runs from a temp folder)', () => {
    const l = { platform: 'win32' as const, execPath: 'C:\\Users\\a\\AppData\\Local\\Temp\\1a2b3c\\THOR Forensic Lab.exe', env: { PORTABLE_EXECUTABLE_DIR: 'E:\\LabTools' } }
    expect(appFolder(l)).toBe('E:\\LabTools')
    expect(dataDirFor(l)).toBe('E:\\LabTools\\ThorLabData')
  })
  it('Windows unpacked build: the folder of the executable', () => {
    expect(dataDirFor({ platform: 'win32', execPath: 'D:\\tools\\thor-lab\\THOR Forensic Lab.exe', env: {} })).toBe('D:\\tools\\thor-lab\\ThorLabData')
  })
  it('Linux AppImage: the folder of the AppImage file, not the read-only mount', () => {
    const l = { platform: 'linux' as const, execPath: '/tmp/.mount_thorXYZ/thor-forensic-lab', env: { APPIMAGE: '/media/lab/tools/thor-forensic-lab-0.1.0-linux-x64.AppImage' } }
    expect(dataDirFor(l)).toBe('/media/lab/tools/ThorLabData')
  })
  it('Linux tar.gz: the folder of the executable', () => {
    expect(dataDirFor({ platform: 'linux', execPath: '/opt/lab/thor-forensic-lab/thor-forensic-lab', env: {} })).toBe('/opt/lab/thor-forensic-lab/ThorLabData')
  })
  it('macOS: the folder that contains the .app, even with spaces in names', () => {
    const l = { platform: 'darwin' as const, execPath: '/Volumes/Lab Drive/Tools/THOR Forensic Lab.app/Contents/MacOS/THOR Forensic Lab', env: {} }
    expect(appFolder(l)).toBe('/Volumes/Lab Drive/Tools')
    expect(dataDirFor(l)).toBe('/Volumes/Lab Drive/Tools/ThorLabData')
  })
  it('detects macOS app translocation', () => {
    expect(isTranslocated('/private/var/folders/xg/T/AppTranslocation/ABC/d/THOR Forensic Lab.app/Contents/MacOS/x')).toBe(true)
    expect(isTranslocated('/Volumes/Lab/THOR Forensic Lab.app/Contents/MacOS/x')).toBe(false)
  })
})

describe('writable check', () => {
  it('creates the folder and reports success', () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'portable-')), 'ThorLabData')
    expect(ensureWritableDir(dir)).toEqual({ ok: true })
    expect(fs.existsSync(dir)).toBe(true)
    expect(fs.readdirSync(dir)).toEqual([]) // the probe file is removed again
  })
  it('reports a clear failure for a location that cannot be written', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'portable-')), 'afile')
    fs.writeFileSync(file, 'x')
    const r = ensureWritableDir(path.join(file, 'ThorLabData')) // a folder below a file cannot exist
    expect(r.ok).toBe(false)
    const msg = unwritableMessage('/x/ThorLabData', 'EACCES', '/Volumes/a/THOR Forensic Lab.app/Contents/MacOS/x')
    expect(msg).toContain('/x/ThorLabData')
    expect(msg).toContain('Move the application')
    expect(unwritableMessage('/x', 'e', '/private/var/AppTranslocation/Z/d/A.app/Contents/MacOS/a')).toContain('downloaded')
  })
})

describe('paths saved relative to the application folder', () => {
  it('stores paths under the app folder with a token and resolves them again after the drive changed', () => {
    const rootBefore = 'E:\\LabTools'
    const stored = toStoredPath('E:\\LabTools\\thor-11\\sub', rootBefore, path.win32)
    expect(stored).toBe(`${APP_TOKEN}/thor-11/sub`)
    expect(fromStoredPath(stored, 'F:\\Moved', path.win32)).toBe('F:\\Moved\\thor-11\\sub')
    expect(toStoredPath('E:\\LabTools\\ThorLabData\\results', rootBefore, path.win32)).toBe(`${APP_TOKEN}/ThorLabData/results`)
    expect(toStoredPath(rootBefore, rootBefore, path.win32)).toBe(APP_TOKEN)
  })
  it('keeps paths outside the app folder, on other drives, and without a portable root as they are', () => {
    expect(toStoredPath('D:\\evidence', 'E:\\LabTools', path.win32)).toBe('D:\\evidence')
    expect(toStoredPath('/mnt/evidence/img', '/media/lab/tools', path.posix)).toBe('/mnt/evidence/img')
    expect(toStoredPath('/media/lab/toolsX/a', '/media/lab/tools', path.posix)).toBe('/media/lab/toolsX/a') // image1 vs image10 style boundary
    expect(toStoredPath('/a/b', undefined)).toBe('/a/b')
    expect(fromStoredPath('/plain/path', '/root', path.posix)).toBe('/plain/path')
  })
  it('treats a symlinked spelling of the same folder as inside it (macOS /var -> /private/var)', () => {
    const resolve = (x: string) => x.replace(/^\/var\//, '/private/var/')
    expect(toStoredPath('/var/folders/x/Tools/thor-11', '/private/var/folders/x/Tools', path.posix, resolve)).toBe(`${APP_TOKEN}/thor-11`)
    expect(toStoredPath('/private/var/folders/x/Tools/thor-11', '/var/folders/x/Tools', path.posix, resolve)).toBe(`${APP_TOKEN}/thor-11`)
  })
  it('round-trips on posix', () => {
    const root = '/Volumes/Lab Drive/Tools'
    const s = toStoredPath(`${root}/thor-osx-11.0.0`, root, path.posix)
    expect(s).toBe(`${APP_TOKEN}/thor-osx-11.0.0`)
    expect(fromStoredPath(s, root, path.posix)).toBe(`${root}/thor-osx-11.0.0`)
  })
})

describe('free disk space', () => {
  it('reports the space where a folder is, also for a results folder that does not exist yet', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-'))
    const here = await freeSpace(dir)
    expect(here).toBeGreaterThan(0)
    const later = await freeSpace(path.join(dir, 'THOR Lab Results', 'not', 'yet'))
    expect(later).toBeGreaterThan(0) // asked of the nearest folder that exists
    expect(Math.abs(later! - here!)).toBeLessThan(here! * 0.5) // the same file system
  })
})
