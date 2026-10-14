import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import yazl from 'yazl'
import { issuableContracts, lookup, pickUsableLicense, SetupError, whyUnusable } from '../src/main/portal'
import { install, installForLicenseFile, moveFolder } from '../src/main/setup'
import { getThorInfo, readDownloadRecord } from '../src/main/thor'
import { extractZip } from '../src/main/unzip'
import { thorProducts } from '../src/main/update'
import type { SetupProgress } from '../src/shared/types'

const KEY = 'secret-key'
const HOST = 'ion.local'
const LIC = Buffer.from('LICENSE-FILE-CONTENT')
const MD5 = crypto.createHash('md5').update(LIC).digest('hex')
const future = Math.floor(Date.now() / 1000) + 86400 * 90

const zipOf = (entries: { name: string; data?: string; mode?: number }[]) =>
  new Promise<Buffer>((resolve) => {
    const z = new yazl.ZipFile()
    for (const e of entries) {
      if (e.data === undefined) z.addEmptyDirectory(e.name)
      else z.addBuffer(Buffer.from(e.data), e.name, { mode: e.mode ?? 0o100644 })
    }
    const parts: Buffer[] = []
    z.outputStream.on('data', (c) => parts.push(c)).on('end', () => resolve(Buffer.concat(parts)))
    z.end()
  })

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-test-'))
let server: http.Server
let base: string
let requests: { method: string; url: string; auth?: string; body: string }[] = []
/** The portal keeps a hash of the host name in `hostname`; `_plain` stands for the name it filters on (never sent). */
let portalState: { licenses: Record<string, unknown>[]; contracts: object[]; issueResult: object } = { licenses: [], contracts: [], issueResult: {} }
/** How the portal answers a check-only issue call: normally with the hash of the host's short name; 403 as for a key that may not issue. */
let check: { status?: number; issues?: boolean } = {}
/** The portal hashes the short host name: "ion", "ION" and "ion.local" are one host. */
const hashOf = (host: string) => `HASH(${host.split('.')[0].toLowerCase()})`
let programZip: Buffer
/** Which downloads the update server hands out for the license ('product|channel'); everything when undefined. */
let offered: string[] | undefined
let updateFails = 0
let asked: string[] = []

beforeAll(async () => {
  programZip = await zipOf([
    { name: 'thor/' },
    { name: 'thor/thor-macosx', data: '#!/bin/sh\necho THOR\n', mode: 0o100755 },
    { name: 'thor/thor-linux-64', data: 'x', mode: 0o100755 },
    // findBinary looks for the executable of the platform the tests run on.
    { name: 'thor/thor64.exe', data: 'x', mode: 0o100755 },
    { name: 'thor/signatures/a.sig', data: 'sig' }
  ])
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x')
      requests.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body })
      const json = (code: number, o: unknown) => (res.writeHead(code, { 'content-type': 'application/json' }), res.end(JSON.stringify(o)))
      if (url.pathname.startsWith('/portal/')) {
        if (req.headers.authorization !== KEY) return (res.writeHead(401), res.end('no'))
        const p = url.pathname.slice('/portal'.length)
        if (p === '/license/search') {
          // The filter is a case-insensitive substring match on the plain name, as at the real portal.
          const want = String(JSON.parse(url.searchParams.get('query') ?? '[]')[0]?.value ?? '').toLowerCase()
          return json(200, { data: portalState.licenses.filter((l) => String(l._plain ?? l.hostname).toLowerCase().includes(want)).map(({ _plain, ...l }) => l) })
        }
        if (p === '/contract/search') return json(200, { data: portalState.contracts })
        if (p.startsWith('/contract/issue/')) {
          const form = new URLSearchParams(body)
          if (form.get('check_only') === 'true') {
            if (check.status) return (res.writeHead(check.status), res.end('no permission'))
            return json(200, { result: 'check only', issued: check.issues ? 1 : 0, licenses: null, hostnameHashes: [hashOf(form.get('hostname') ?? '')] })
          }
          return json(200, portalState.issueResult)
        }
        if (p.startsWith('/license/download/')) return (res.writeHead(200, { 'content-disposition': 'attachment; filename="../evil/thor-lab-x.lic"' }), res.end(LIC))
      }
      if (url.pathname === '/api/v2/products/download') {
        const product = url.searchParams.get('product') ?? ''
        const key = `${product}|${url.searchParams.get('channel')}`
        asked.push(key)
        if (url.searchParams.get('lic') !== MD5) return json(401, { error: 'Unauthorized', message: 'Invalid license', detailed: 'unknown' })
        if (updateFails) return json(502, { message: 'License backend unavailable' })
        if (offered && !offered.includes(key)) return json(401, { error: 'Unauthorized', message: 'License not valid for this product' })
        res.writeHead(200, { 'x-version': '11.0.0-rc.1', 'x-pretty-name': `Pretty ${product}`, 'content-length': String(programZip.length) })
        return res.end(programZip)
      }
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

const goodLicense = {
  id: 'lic-1',
  hostname: hashOf('ion.local'),
  _plain: 'ion.local',
  created_time: '2026-10-13T11:45:11Z',
  expires_on: future,
  expires_on_time: '2027-01-01T00:00:00Z',
  license_type_string: 'Forensic Lab',
  contract_id: 'c1'
}
const goodContract = { id: 'c1', contract_number: 7, contract_type_string: 'Forensic Lab', license_count: 5, issued_count: 2, expires_on: future, begins_on: 1 }
const ask = (host = HOST) => lookup({ base: `${base}/portal`, key: KEY }, host)

describe('portal lookup', () => {
  it('picks the usable Forensic Lab license that lasts longest, and says why the others are not usable', () => {
    const rows = [
      { id: 'old', expires_on: 1, expires_on_time: '1970-01-01T00:00:01Z', license_type_string: 'Forensic Lab' },
      { id: 'not-lab', expires_on: future, license_type_string: 'Scanner' },
      { id: 'off', expires_on: future, disabled: true, license_type_string: 'Forensic Lab' },
      { id: 'later', starts_on: future, starts_on_time: '2099-01-01T00:00:00Z', expires_on: future + 10, license_type_string: 'Forensic Lab' },
      { id: 'ok', expires_on: future, license_type_string: 'Forensic Lab' },
      { id: 'ok-longer', expires_on: future + 100, license_type_string: 'Forensic Lab' }
    ]
    expect(pickUsableLicense(rows)?.id).toBe('ok-longer')
    expect(rows.map((r) => whyUnusable(r))).toEqual(['it expired on 1970-01-01', 'it is a Scanner license, not a Forensic Lab license', 'it is disabled', 'it only starts on 2099-01-01', undefined, undefined])
  })
  it('lists only contracts that can still issue a Lab license', () => {
    const c = issuableContracts([
      goodContract,
      { ...goodContract, id: 'full', issued_count: 5 },
      { ...goodContract, id: 'expired', expires_on: 1 },
      { ...goodContract, id: 'off', disabled: true },
      { ...goodContract, id: 'thor', contract_type_string: 'THOR Scanner' },
      { ...goodContract, id: 'hosts', hostname_limit: 3, hostname_count: 3 }
    ])
    expect(c.map((x) => x.id)).toEqual(['c1'])
    expect(c[0].remaining).toBe(3)
  })
  it('finds a license that was already issued although the portal holds a hash of the host name', async () => {
    requests = []
    check = {}
    portalState = { licenses: [goodLicense], contracts: [goodContract], issueResult: {} }
    const r = await ask()
    expect(r.license).toEqual({ id: 'lic-1', issued: '2026-10-13T11:45:11Z', expires: '2027-01-01T00:00:00Z', contract: 'c1' })
    expect(r.contracts).toEqual([])
    expect(requests.every((q) => q.auth === KEY)).toBe(true)
    // The hash comes from a check-only call, which cannot issue anything.
    expect(requests.map((q) => q.url.split('?')[0])).toEqual(['/portal/license/search', '/portal/contract/issue/c1'])
    expect(new URLSearchParams(requests[1].body).get('check_only')).toBe('true')
    expect(new URLSearchParams(requests[1].body).get('skip_existing')).toBe('true')
    // The portal treats "ion", "ION" and "ion.local" as one host.
    expect((await ask('ION')).license?.id).toBe('lic-1')
  })
  it('does not take the license of another host whose name only contains this one', async () => {
    check = {}
    portalState = { licenses: [{ ...goodLicense, id: 'other', hostname: hashOf('x.ion.local'), _plain: 'x.ion.local' }], contracts: [goodContract], issueResult: {} }
    const r = await ask()
    expect(r.license).toBeUndefined()
    expect(r.contracts.map((c) => c.id)).toEqual(['c1'])
  })
  it('matches a plain host name without asking for a hash', async () => {
    requests = []
    portalState = { licenses: [{ ...goodLicense, hostname: 'ION.local' }], contracts: [], issueResult: {} }
    expect((await ask()).license?.id).toBe('lic-1')
    expect(requests.map((q) => q.url.split('?')[0])).toEqual(['/portal/license/search'])
  })
  it('takes a single match when the portal refuses the check, and does not guess between several', async () => {
    check = { status: 403 }
    portalState = { licenses: [goodLicense], contracts: [], issueResult: {} }
    expect((await ask()).license?.id).toBe('lic-1')
    portalState = { licenses: [goodLicense, { ...goodLicense, id: 'lic-2', hostname: hashOf('x'), _plain: 'ion.local.x' }], contracts: [goodContract], issueResult: {} }
    const r = await ask()
    expect(r.license).toBeUndefined()
    expect(r.notes?.[0]).toMatch(/2 licenses whose host name contains “ion.local”/)
    check = {}
  })
  it('never lets a check issue a license', async () => {
    check = { issues: true }
    portalState = { licenses: [goodLicense], contracts: [goodContract], issueResult: {} }
    await expect(ask()).rejects.toThrow(/issued a license during a check/)
    check = {}
  })
  it('says why a license for this host cannot be used, and offers the contracts', async () => {
    portalState = { licenses: [{ ...goodLicense, expires_on: 1, expires_on_time: '2020-01-01T00:00:00Z' }], contracts: [goodContract], issueResult: {} }
    const r = await ask()
    expect(r.license).toBeUndefined()
    expect(r.notes).toEqual(['a Forensic Lab license for this host exists, but it expired on 2020-01-01'])
    expect(r.contracts.map((c) => c.id)).toEqual(['c1'])
  })
  it('falls back to the contracts, and explains a rejected key', async () => {
    portalState = { licenses: [], contracts: [goodContract], issueResult: {} }
    expect((await ask()).contracts.map((c) => c.id)).toEqual(['c1'])
    await expect(lookup({ base: `${base}/portal`, key: 'wrong' }, HOST)).rejects.toThrow(/did not accept this API key/)
  })
})

describe('extractZip', () => {
  it('aborts an active entry and does not extract later entries', async () => {
    const dir = tmp()
    const zip = path.join(dir, 'cancel.zip')
    fs.writeFileSync(zip, await zipOf([
      { name: 'package/large.bin', data: 'x'.repeat(2 * 1024 * 1024) },
      { name: 'package/later.txt', data: 'later' }
    ]))
    const abort = new AbortController()
    await expect(extractZip(zip, path.join(dir, 'out'), () => abort.abort(), abort.signal)).rejects.toThrow(/abort/i)
    expect(fs.existsSync(path.join(dir, 'out', 'later.txt'))).toBe(false)
  })

  it('drops a single top-level folder and keeps the execute permission', async () => {
    const dir = tmp()
    const zip = path.join(dir, 'a.zip')
    fs.writeFileSync(zip, programZip)
    await extractZip(zip, path.join(dir, 'out'))
    expect(fs.existsSync(path.join(dir, 'out', 'thor-macosx'))).toBe(true)
    expect(fs.readFileSync(path.join(dir, 'out', 'signatures', 'a.sig'), 'utf8')).toBe('sig')
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'out', 'thor-macosx')).mode & 0o111).not.toBe(0)
  })
  it('refuses entries that escape the folder', async () => {
    const dir = tmp()
    const z = new yazl.ZipFile()
    // yazl refuses such a name, so write a same-length one and patch it in the file.
    z.addBuffer(Buffer.from('x'), 'xx/escape.txt')
    const parts: Buffer[] = []
    await new Promise<void>((r) => (z.outputStream.on('data', (c) => parts.push(c)).on('end', r), z.end()))
    fs.writeFileSync(path.join(dir, 'bad.zip'), Buffer.from(Buffer.concat(parts).toString('latin1').replaceAll('xx/escape.txt', '../escape.txt'), 'latin1'))
    await expect(extractZip(path.join(dir, 'bad.zip'), path.join(dir, 'out'))).rejects.toThrow()
    expect(fs.existsSync(path.join(dir, 'escape.txt'))).toBe(false)
  })
})

describe('moveFolder', () => {
  const locked = (code = 'EPERM') => Object.assign(new Error(`${code}: operation not permitted, rename`), { code })
  /** The folder `from` exists; renaming is refused with `refuse` for the first `times` calls (all calls when undefined). */
  function refusing(refuse: Error, times?: number) {
    const rename = fs.renameSync
    let calls = 0
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (times === undefined || calls++ < times) throw refuse
      rename(from, to)
    })
    return { spy, calls: () => spy.mock.calls.length }
  }

  it('on Windows, tries again while something holds a file in the folder, then moves it', async () => {
    const dir = tmp()
    fs.mkdirSync(path.join(dir, 'a'))
    const { spy, calls } = refusing(locked('EBUSY'), 2)
    try {
      await moveFolder(path.join(dir, 'a'), path.join(dir, 'b'), { platform: 'win32', pauseMs: 1, locked: 'x' })
      expect(calls()).toBe(3)
      expect(fs.readdirSync(dir)).toEqual(['b'])
    } finally {
      spy.mockRestore()
    }
  })

  it('on Windows, gives up after its attempts with the explanation meant for the user', async () => {
    const dir = tmp()
    fs.mkdirSync(path.join(dir, 'a'))
    const { spy, calls } = refusing(locked('EPERM'))
    try {
      const failure = moveFolder(path.join(dir, 'a'), path.join(dir, 'b'), { platform: 'win32', attempts: 4, pauseMs: 1, locked: 'Windows would not move it' })
      await expect(failure).rejects.toThrow(SetupError)
      await expect(failure).rejects.toThrow('Windows would not move it (EPERM)')
      expect(calls()).toBe(4)
    } finally {
      spy.mockRestore()
    }
  })

  it.each([
    ['anywhere else, where the error is real', 'darwin', 'EPERM'],
    ['for another error', 'win32', 'ENOENT']
  ])('does not try again %s', async (_why, platform, code) => {
    const dir = tmp()
    fs.mkdirSync(path.join(dir, 'a'))
    const { spy, calls } = refusing(locked(code))
    try {
      await expect(moveFolder(path.join(dir, 'a'), path.join(dir, 'b'), { platform: platform as NodeJS.Platform, pauseMs: 1, locked: 'x' })).rejects.toMatchObject({ code })
      expect(calls()).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('stops waiting when the setup is cancelled', async () => {
    const dir = tmp()
    fs.mkdirSync(path.join(dir, 'a'))
    const { spy, calls } = refusing(locked())
    const abort = new AbortController()
    try {
      setTimeout(() => abort.abort(), 20)
      await expect(moveFolder(path.join(dir, 'a'), path.join(dir, 'b'), { platform: 'win32', pauseMs: 5000, signal: abort.signal, locked: 'x' })).rejects.toThrow(/abort/i)
      expect(calls()).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('install', () => {
  const opts = (thorDir: string, extra: Partial<Parameters<typeof install>[0]> = {}) => ({
    portal: { base: `${base}/portal`, key: KEY },
    updateBase: base,
    thorDir,
    program: true,
    pick: { licenseId: 'lic-1' },
    hostname: HOST,
    platform: 'darwin' as const,
    arch: 'arm64',
    ...extra
  })

  it('gets the license, asks the update server with its MD5 and unpacks THOR next to it', async () => {
    requests = []
    offered = undefined
    asked = []
    updateFails = 0
    const dir = path.join(tmp(), 'THOR')
    const seen: SetupProgress['phase'][] = []
    const r = await install(opts(dir, { onProgress: (p) => seen.push(p.phase) }))
    expect(r.program).toMatchObject({ product: 'thor-macos', name: 'Pretty thor-macos', version: '11.0.0-rc.1', channel: 'techpreview' })
    // A server-supplied file name cannot place the license outside the folder.
    expect(path.dirname(r.licenseFile)).toBe(dir)
    expect(fs.readFileSync(r.licenseFile)).toEqual(LIC)
    expect(fs.existsSync(path.join(dir, 'thor-macosx'))).toBe(true)
    expect(new Set(seen)).toEqual(new Set(['license', 'download', 'extract']))
    // The folder remembers what it holds, so the interface can say so after a restart.
    expect(readDownloadRecord(dir)).toEqual(r.program)
    // The license had been issued before: the result says so.
    expect(r.license).toEqual({ id: 'lic-1', reused: true })
    expect(r.program?.at).toMatch(/^\d{4}-\d\d-\d\dT/)
    const dl = requests.find((q) => q.url.startsWith('/api/v2/products/download'))!
    const q = new URL(dl.url, 'http://x').searchParams
    expect(q.get('lic')).toBe(MD5)
    expect(q.get('product')).toBe('thor-macos')
    expect(q.get('with')).toBe('signatures-thor')
    expect(dl.auth).toBeUndefined()
  })
  it.each(['before-entry', 'during-entry'])('cancels unpacking %s without changing the destination', async (when) => {
    offered = undefined
    updateFails = 0
    const dir = tmp()
    const thorDir = path.join(dir, 'THOR')
    fs.mkdirSync(thorDir)
    fs.writeFileSync(path.join(thorDir, 'thor-lab-x.lic'), 'old license')
    fs.writeFileSync(path.join(thorDir, 'custom-rule.yar'), 'custom rule')
    const abort = new AbortController()
    await expect(install(opts(thorDir, {
      signal: abort.signal,
      onProgress: (p) => {
        if (p.phase === 'extract' && (when === 'before-entry' || (p.done ?? 0) > 0)) abort.abort()
      }
    }))).rejects.toThrow(/abort/i)
    expect(fs.readFileSync(path.join(thorDir, 'thor-lab-x.lic'), 'utf8')).toBe('old license')
    expect(fs.readdirSync(thorDir).sort()).toEqual(['custom-rule.yar', 'thor-lab-x.lic'])
    expect(fs.readdirSync(dir)).toEqual(['THOR']) // no staged download, executable or success record survived
  })

  it('cancels a license-file setup before creating a usable destination', async () => {
    offered = undefined
    updateFails = 0
    const dir = tmp()
    const file = path.join(dir, 'mine.lic')
    fs.writeFileSync(file, LIC)
    const thorDir = path.join(dir, 'THOR')
    const abort = new AbortController()
    await expect(installForLicenseFile({ file, updateBase: base, thorDir, platform: 'darwin', arch: 'arm64', signal: abort.signal, onProgress: (p) => { if (p.phase === 'extract') abort.abort() } })).rejects.toThrow(/abort/i)
    expect(fs.existsSync(thorDir)).toBe(false)
    expect(fs.readdirSync(dir)).toEqual(['mine.lic'])
  })

  it('preserves extra files when committing a successful staged setup', async () => {
    offered = undefined
    updateFails = 0
    const dir = tmp()
    const thorDir = path.join(dir, 'THOR')
    fs.mkdirSync(thorDir)
    fs.writeFileSync(path.join(thorDir, 'custom-rule.yar'), 'custom rule')
    fs.writeFileSync(path.join(thorDir, 'thor-lab-x.lic'), 'old license')
    await install(opts(thorDir))
    expect(fs.readFileSync(path.join(thorDir, 'custom-rule.yar'), 'utf8')).toBe('custom rule')
    expect(fs.readFileSync(path.join(thorDir, 'thor-lab-x.lic'))).toEqual(LIC)
    expect(fs.readdirSync(dir)).toEqual(['THOR'])
  })

  it('restores the previous folder if installing the staged folder fails', async () => {
    offered = undefined
    updateFails = 0
    const dir = tmp()
    const thorDir = path.join(dir, 'THOR')
    fs.mkdirSync(thorDir)
    fs.writeFileSync(path.join(thorDir, 'mine.lic'), 'old license')
    const dest = fs.realpathSync(thorDir)
    const rename = fs.renameSync
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (path.basename(String(from)) === 'program' && String(to) === dest) throw new Error('simulated commit failure')
      rename(from, to)
    })
    try {
      await expect(install(opts(thorDir))).rejects.toThrow('simulated commit failure')
      expect(fs.readFileSync(path.join(thorDir, 'mine.lic'), 'utf8')).toBe('old license')
      expect(fs.readdirSync(thorDir)).toEqual(['mine.lic'])
      expect(fs.readdirSync(dir)).toEqual(['THOR'])
    } finally {
      spy.mockRestore()
    }
  })
  /** A THOR folder from an earlier setup, and a stand-in for the Windows lock: renaming into `dest` is refused as `refuse` says. */
  function lockedFolder(refuse: (from: string, to: string, n: number) => boolean) {
    const dir = tmp()
    const thorDir = path.join(dir, 'THOR')
    fs.mkdirSync(thorDir)
    fs.writeFileSync(path.join(thorDir, 'mine.lic'), 'old license')
    fs.writeFileSync(path.join(thorDir, 'custom-rule.yar'), 'custom rule')
    const dest = fs.realpathSync(thorDir)
    const rename = fs.renameSync
    let n = 0
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (refuse(String(from), String(to).replace(dest, 'DEST'), n++)) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
      rename(from, to)
    })
    return { dir, thorDir, spy }
  }
  const leftovers = (dir: string) => fs.readdirSync(dir).filter((n) => n.startsWith('.thorlab-setup-'))

  it('on Windows, tries again while something still holds the new folder, then finishes', async () => {
    offered = undefined
    updateFails = 0
    let refused = 0
    const { dir, thorDir, spy } = lockedFolder((from, to) => path.basename(from) === 'program' && to === 'DEST' && refused++ < 2)
    try {
      const r = await install(opts(thorDir, { platform: 'win32', moveRetry: { pauseMs: 1 } }))
      expect(refused).toBe(3)
      expect(r.program).toBeDefined()
      expect(fs.existsSync(path.join(thorDir, 'thor-macosx'))).toBe(true)
      expect(fs.readFileSync(path.join(thorDir, 'custom-rule.yar'), 'utf8')).toBe('custom rule')
      expect(fs.readdirSync(dir)).toEqual(['THOR'])
    } finally {
      spy.mockRestore()
    }
  })

  it('on Windows, puts the previous folder back and says what happened when the new one stays locked', async () => {
    offered = undefined
    updateFails = 0
    const { dir, thorDir, spy } = lockedFolder((from, to) => path.basename(from) === 'program' && to === 'DEST')
    try {
      await expect(install(opts(thorDir, { platform: 'win32', moveRetry: { attempts: 3, pauseMs: 1 } }))).rejects.toThrow(/Windows would not put the new THOR folder in place at .*THOR.* \(EPERM\)/)
      expect(fs.readdirSync(thorDir).sort()).toEqual(['custom-rule.yar', 'mine.lic'])
      expect(fs.readdirSync(dir)).toEqual(['THOR'])
    } finally {
      spy.mockRestore()
    }
  })

  it('on Windows, says which folder is in use when the existing one cannot be replaced', async () => {
    offered = undefined
    updateFails = 0
    const { dir, thorDir, spy } = lockedFolder((from, to) => to.endsWith('previous'))
    try {
      await expect(install(opts(thorDir, { platform: 'win32', moveRetry: { attempts: 2, pauseMs: 1 } }))).rejects.toThrow(/Windows would not replace the existing THOR folder .*THOR: something still holds a file in it/)
      expect(fs.readdirSync(thorDir).sort()).toEqual(['custom-rule.yar', 'mine.lic'])
      expect(fs.readdirSync(dir)).toEqual(['THOR'])
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps the previous folder and says where it is when it cannot be put back', async () => {
    offered = undefined
    updateFails = 0
    const { dir, thorDir, spy } = lockedFolder((from, to) => (path.basename(from) === 'program' && to === 'DEST') || (path.basename(from) === 'previous' && to === 'DEST'))
    try {
      await expect(install(opts(thorDir, { platform: 'win32', moveRetry: { attempts: 2, pauseMs: 1 } }))).rejects.toThrow(/could not be installed .* and the previous THOR folder could not be put back\. It is kept in .*previous/)
      const [kept] = leftovers(dir)
      expect(leftovers(dir)).toHaveLength(1)
      expect(fs.readFileSync(path.join(dir, kept, 'previous', 'mine.lic'), 'utf8')).toBe('old license')
    } finally {
      spy.mockRestore()
    }
  })

  it('a staging folder that cannot be removed does not fail a setup that worked, nor hide a cancelled one', async () => {
    offered = undefined
    updateFails = 0
    const dir = tmp()
    const rm = fs.rmSync
    const spy = vi.spyOn(fs, 'rmSync').mockImplementation((p, o) => {
      if (path.basename(String(p)).startsWith('.thorlab-setup-')) throw Object.assign(new Error('EBUSY: resource busy or locked, rmdir'), { code: 'EBUSY' })
      rm(p, o)
    })
    try {
      const r = await install(opts(path.join(dir, 'THOR')))
      expect(r.program).toBeDefined()
      expect(fs.existsSync(path.join(dir, 'THOR', 'thor-macosx'))).toBe(true)
      const abort = new AbortController()
      await expect(install(opts(path.join(dir, 'Cancelled'), { signal: abort.signal, onProgress: (p) => { if (p.phase === 'extract') abort.abort() } }))).rejects.toThrow(/abort/i)
      expect(fs.existsSync(path.join(dir, 'Cancelled'))).toBe(false)
    } finally {
      spy.mockRestore()
      for (const n of leftovers(dir)) fs.rmSync(path.join(dir, n), { recursive: true, force: true })
    }
  })

  it('takes THOR Lite when the license is not valid for THOR', async () => {
    offered = ['thor-lite-macos|techpreview']
    asked = []
    const r = await install(opts(path.join(tmp(), 'THOR')))
    expect(r.program).toMatchObject({ product: 'thor-lite-macos', channel: 'techpreview' })
    expect(asked).toEqual(['thor-macos|techpreview', 'thor-lite-macos|techpreview'])
  })
  it('asks for the development release (channel development) only when it is chosen', async () => {
    offered = undefined
    asked = []
    requests = []
    const r = await install(opts(path.join(tmp(), 'THOR'), { development: true }))
    expect(r.program).toMatchObject({ product: 'thor-macos', channel: 'development' })
    expect(asked).toEqual(['thor-macos|development'])
    // The version constraint is what keeps THOR 10 (tech preview today) out.
    const q = new URL(requests.find((x) => x.url.startsWith('/api/v2/products/download'))!.url, 'http://x').searchParams
    expect(q.get('channel')).toBe('development')
    expect(q.get('version')).toBe('^11.0.0-0')
  })
  it('does not fall back to the development release on its own', async () => {
    // As with the real update server today: THOR 11 only exists in the development release.
    offered = ['thor-macos|development', 'thor-lite-macos|development']
    asked = []
    await expect(install(opts(path.join(tmp(), 'THOR')))).rejects.toThrow(/no THOR 11 for this license in the tech preview[\s\S]*tick “Development release”/)
    expect(asked).toEqual(['thor-macos|techpreview', 'thor-lite-macos|techpreview'])
  })
  it('says what the update server answered when nothing is offered', async () => {
    offered = []
    await expect(install(opts(path.join(tmp(), 'THOR'), { development: true }))).rejects.toThrow(/in the development release[\s\S]*thor-lite-macos \(development\)/)
    await expect(install(opts(path.join(tmp(), 'THOR'), { development: true }))).rejects.not.toThrow(/tick/)
  })
  it('stops at once when the update server fails, instead of trying the next download', async () => {
    offered = undefined
    updateFails = 1
    asked = []
    await expect(install(opts(path.join(tmp(), 'THOR')))).rejects.toThrow(/answered 502/)
    expect(asked.length).toBe(1)
    updateFails = 0
  })
  it('downloads THOR for a license file the user already has', async () => {
    offered = undefined
    const dir = tmp()
    const file = path.join(dir, 'mine.lic')
    fs.writeFileSync(file, LIC)
    const thorDir = path.join(dir, 'THOR')
    const r = await installForLicenseFile({ file, updateBase: base, thorDir, platform: 'darwin', arch: 'arm64', development: true })
    expect(r.program).toMatchObject({ product: 'thor-macos', channel: 'development' })
    expect(fs.readFileSync(path.join(thorDir, 'mine.lic'))).toEqual(LIC)
    fs.writeFileSync(file.replace('.lic', '.txt'), 'x')
    await expect(installForLicenseFile({ file: file.replace('.lic', '.txt'), updateBase: base, thorDir, platform: 'darwin', arch: 'arm64' })).rejects.toThrow(/\.lic/)
  })
  it('only adds the license when the program is already there', async () => {
    requests = []
    offered = undefined
    const dir = tmp()
    const r = await install(opts(dir, { program: false }))
    expect(r.program).toBeUndefined()
    expect(fs.readdirSync(dir).length).toBe(1)
    expect(requests.some((q) => q.url.startsWith('/api/v2/'))).toBe(false)
  })
  it('issues a license on the chosen contract first', async () => {
    requests = []
    portalState.issueResult = { licenses: ['new-lic'] }
    const r = await install(opts(tmp(), { program: false, pick: { contractId: 'c1' } }))
    expect(r.license).toEqual({ id: 'new-lic', reused: false })
    const issue = requests.find((q) => q.url.startsWith('/portal/contract/issue/c1'))!
    expect(new URLSearchParams(issue.body).get('hostname')).toBe(HOST)
    expect(requests.some((q) => q.url === '/portal/license/download/new-lic')).toBe(true)
  })
  it('reports why the portal issued nothing', async () => {
    portalState.issueResult = { licenses: [], errors: [{ error: 'hostname limit reached' }] }
    await expect(install(opts(tmp(), { program: false, pick: { contractId: 'c1' } }))).rejects.toThrow(SetupError)
    await expect(install(opts(tmp(), { program: false, pick: { contractId: 'c1' } }))).rejects.toThrow(/hostname limit reached/)
  })
})

describe('download record', () => {
  it('is reported with the folder, also when THOR in it does not start', async () => {
    const dir = tmp()
    fs.writeFileSync(path.join(dir, '.thorlab-download.json'), JSON.stringify({ product: 'thor-macos', name: 'THOR for MacOS', version: '11.0.0-rc.1', channel: 'development', at: '2026-10-13T13:46:00Z' }))
    const noBinary = await getThorInfo(dir, false)
    expect(noBinary.ok).toBe(false)
    expect(noBinary.download).toMatchObject({ product: 'thor-macos', version: '11.0.0-rc.1', channel: 'development' })
    // A THOR that crashes at start.
    if (process.platform !== 'win32') {
      for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(dir, n), '#!/bin/sh\necho "SIGSEGV: segmentation violation"\nexit 2\n', { mode: 0o755 })
      const crashed = await getThorInfo(dir, false)
      expect(crashed.error).toMatch(/did not start: SIGSEGV/)
      expect(crashed.download?.version).toBe('11.0.0-rc.1')
    }
  })
  it('is ignored when it is not readable', () => {
    const dir = tmp()
    expect(readDownloadRecord(dir)).toBeUndefined()
    fs.writeFileSync(path.join(dir, '.thorlab-download.json'), '{broken')
    expect(readDownloadRecord(dir)).toBeUndefined()
    fs.writeFileSync(path.join(dir, '.thorlab-download.json'), '{"x":1}')
    expect(readDownloadRecord(dir)).toBeUndefined()
  })
})

describe('thorProducts', () => {
  it('maps this computer to the update server products: THOR first, then THOR Lite', () => {
    expect(thorProducts('win32', 'x64').map((p) => p.product)).toEqual(['thor-windows', 'thor-lite-windows'])
    expect(thorProducts('win32', 'arm64')[0].product).toBe('thor-windows-arm')
    expect(thorProducts('linux', 'arm64')[1]).toEqual({ product: 'thor-lite-linux-arm', signatures: 'signatures-thor-lite' })
    expect(thorProducts('darwin', 'arm64')[0]).toEqual({ product: 'thor-macos', signatures: 'signatures-thor' })
  })
})
