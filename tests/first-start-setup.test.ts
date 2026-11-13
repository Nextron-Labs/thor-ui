import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import yazl from 'yazl'
import { checkedKey, downloadLicense, lookup, SetupError } from '../src/main/portal'
import { cleanStaging, install, IssuedLicenseKept } from '../src/main/setup'
import { findBinary } from '../src/main/thor'
import { extractZip, fileMode } from '../src/main/unzip'
import { downloadProgram, thorProducts } from '../src/main/update'

// Audit 2026-11-12, wave 4.1: first start and setup (M-20, L-04, L-06, L-29, L-67). The Customer Portal and the update server are a
// local stand-in; nothing leaves this machine.

const KEY = 'test-key-1234'
const LIC = Buffer.from('LICENSE-FOR-WAVE-4.1')
const MD5 = crypto.createHash('md5').update(LIC).digest('hex')
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-test-'))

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

/** The executable this system looks for first, so the stand-in package works where the tests run. */
const BIN = process.platform === 'win32' ? 'thor64.exe' : process.platform === 'darwin' ? 'thor-macosx' : 'thor-linux-64'

let server: http.Server
let base: string
let program: Buffer
/** How the stand-ins answer: `update` refuse = no THOR 11 for this license; drop = the connection breaks off during the download. */
const st = { issued: 0, issueDelay: 0, update: 'ok' as 'ok' | 'refuse' | 'drop', hang: false, echoKey: false, disposition: 'attachment; filename="thor-lab-test.lic"' }

beforeAll(async () => {
  // The program without the execute permission, as some archives carry it (audit L-06).
  program = await zipOf([
    { name: 'thor/' },
    { name: `thor/${BIN}`, data: '#!/bin/sh\necho THOR\n', mode: 0o100644 },
    { name: 'thor/signatures/new.sig', data: 'new' },
    { name: 'thor/config/thor.yml', data: 'new config' }
  ])
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x')
      if (url.pathname.startsWith('/portal/')) {
        if (st.hang) return // never answers
        if (st.echoKey) return res.writeHead(500).end(`internal error for key ${req.headers.authorization}`)
        if (req.headers.authorization !== KEY) return res.writeHead(401).end('no')
        const p = url.pathname.slice('/portal'.length)
        if (p.startsWith('/contract/issue/')) {
          return void setTimeout(() => {
            st.issued++
            res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ licenses: ['lic-new-0001'] }))
          }, st.issueDelay)
        }
        if (p.startsWith('/license/download/')) return res.writeHead(200, { 'content-disposition': st.disposition }).end(LIC)
        if (p === '/license/search') return res.writeHead(200).end(JSON.stringify({ data: [] }))
        if (p === '/contract/search') return res.writeHead(200).end(JSON.stringify({ data: [] }))
      }
      if (url.pathname === '/api/v2/products/download') {
        if (url.searchParams.get('lic') !== MD5 || st.update === 'refuse') return res.writeHead(401).end('{"message":"License not valid for this product"}')
        res.writeHead(200, { 'content-length': String(program.length), 'x-version': '11.0.0' })
        if (st.update === 'drop') {
          res.write(program.subarray(0, 50))
          return void setTimeout(() => res.socket?.destroy(), 50)
        }
        return res.end(program)
      }
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.closeAllConnections()
  server.close()
})
beforeEach(() => Object.assign(st, { issued: 0, issueDelay: 0, update: 'ok', hang: false, echoKey: false, disposition: 'attachment; filename="thor-lab-test.lic"' }))

/** A URL nothing listens on. */
const closedUrl = () =>
  new Promise<string>((resolve) => {
    const s = http.createServer().listen(0, '127.0.0.1', () => {
      const port = (s.address() as AddressInfo).port
      s.close(() => resolve(`http://127.0.0.1:${port}`))
    })
  })

const options = (thorDir: string, over: Partial<Parameters<typeof install>[0]> = {}): Parameters<typeof install>[0] => ({
  portal: { base: `${base}/portal`, key: KEY },
  updateBase: base,
  thorDir,
  program: true,
  pick: { contractId: 'c1' },
  hostname: 'ion.local',
  platform: process.platform,
  arch: process.arch,
  development: true,
  ...over
})

describe('the API key (L-04)', () => {
  it('is refused with a line break, a space or a character outside plain ASCII, and the message never repeats it', () => {
    for (const k of ['abc\ndef-SECRET', 'abc def-SECRET', 'abc’def-SECRET', 'abcdéf-SECRET']) {
      let msg = ''
      try {
        checkedKey(k)
      } catch (e) {
        expect(e).toBeInstanceOf(SetupError)
        msg = (e as Error).message
      }
      expect(msg).toMatch(/character that API keys do not have/)
      expect(msg).not.toContain('SECRET')
    }
    expect(() => checkedKey('   ')).toThrow('Enter your Customer Portal API key.')
    expect(checkedKey('  aB3+/=_-.~xyz \n')).toBe('aB3+/=_-.~xyz')
  })
  it('is not shown when the portal or the network repeats it', async () => {
    st.echoKey = true
    const e = await lookup({ base: `${base}/portal`, key: KEY }, 'ion.local').catch((x) => x)
    expect(e).toBeInstanceOf(SetupError)
    expect(e.message).toContain('[API key]')
    expect(e.message).not.toContain(KEY)
  })
  it('a portal that does not answer ends with a message after the time limit; Cancel ends it at once', async () => {
    st.hang = true
    const slow = await lookup({ base: `${base}/portal`, key: KEY, timeoutMs: 300 }, 'ion.local').catch((x) => x)
    expect(slow).toBeInstanceOf(SetupError)
    expect(slow.message).toMatch(/did not answer within/)
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 100)
    const cancelled = await lookup({ base: `${base}/portal`, key: KEY, signal: abort.signal }, 'ion.local').catch((x) => x)
    expect(cancelled).not.toBeInstanceOf(SetupError) // the caller says "Cancelled."
    expect(abort.signal.aborted).toBe(true)
  })
  it('a malformed file name from the portal does not fail the download of the license', async () => {
    st.disposition = "attachment; filename*=UTF-8''%E0%A4%A.lic"
    const lic = await downloadLicense({ base: `${base}/portal`, key: KEY }, 'lic-new-0001')
    expect(lic.data.equals(LIC)).toBe(true)
    expect(lic.name).toMatch(/\.lic$/)
  })
})

describe('issuing a license for a download (M-20)', () => {
  it('issues nothing while the update server cannot be reached, and says so', async () => {
    const dir = path.join(tmp(), 'THOR')
    const e = await install(options(dir, { updateBase: await closedUrl() })).catch((x) => x)
    expect(e).toBeInstanceOf(SetupError)
    expect(e.message).toMatch(/cannot be reached/)
    expect(e.message).toMatch(/No license was issued/)
    expect(st.issued).toBe(0)
    expect(fs.existsSync(dir)).toBe(false)
  })
  it('keeps a license it issued when THOR is then refused, and says where it is', async () => {
    st.update = 'refuse'
    const dir = path.join(tmp(), 'THOR')
    const e = await install(options(dir)).catch((x) => x)
    expect(e).toBeInstanceOf(IssuedLicenseKept)
    expect(e.licenseId).toBe('lic-new-0001')
    expect(st.issued).toBe(1)
    const kept = path.join(dir, 'thor-lab-test.lic')
    expect(fs.readFileSync(kept).equals(LIC)).toBe(true)
    expect(e.message).toContain(kept)
    expect(e.message).toMatch(/new license was issued/)
    expect(e.message).toMatch(/no further license of your contract is used/)
  })
  it('does not cancel the issue call half way: a Cancel then keeps the license and says it was issued', async () => {
    st.issueDelay = 300
    const dir = path.join(tmp(), 'THOR')
    const abort = new AbortController()
    const phases: string[] = []
    setTimeout(() => abort.abort(), 100)
    const e = await install(options(dir, { signal: abort.signal, onProgress: (p) => phases.push(p.phase) })).catch((x) => x)
    expect(st.issued).toBe(1)
    expect(e).toBeInstanceOf(IssuedLicenseKept)
    expect(e.message).toMatch(/the download was cancelled/)
    expect(fs.existsSync(path.join(dir, 'thor-lab-test.lic'))).toBe(true)
    expect(phases.slice(0, 2)).toEqual(['check', 'issue'])
  })
  it('a license that already existed is not "kept": nothing was issued', async () => {
    st.update = 'refuse'
    const dir = path.join(tmp(), 'THOR')
    const e = await install(options(dir, { pick: { licenseId: 'lic-old' } })).catch((x) => x)
    expect(e).toBeInstanceOf(SetupError)
    expect(e).not.toBeInstanceOf(IssuedLicenseKept)
    expect(st.issued).toBe(0)
  })
})

describe('the download (L-67)', () => {
  it('a connection that breaks off is said in words, not as "terminated"', async () => {
    st.update = 'drop'
    const dest = path.join(tmp(), 'thor.zip')
    const e = await downloadProgram({ base, lic: MD5, products: thorProducts(process.platform, process.arch), dest, development: true }).catch((x) => x)
    expect(e).toBeInstanceOf(SetupError)
    expect(e.message).toMatch(/stopped before it was complete/)
  })
})

describe('the package (L-06, L-29)', () => {
  it('is never writable by the group or by everyone, and the program is executable', async () => {
    expect(fileMode(0o777)).toBe(0o755)
    expect(fileMode(0o666)).toBe(0o644)
    expect(fileMode(0o400)).toBe(0o600)
    if (process.platform === 'win32') return
    const dir = path.join(tmp(), 'THOR')
    await install(options(dir, { pick: { licenseId: 'lic-new-0001' } }))
    expect(fs.statSync(findBinary(dir)!).mode & 0o111).toBe(0o111)
  })
  it('an archive beyond the limits is refused before anything is written', async () => {
    const zip = path.join(tmp(), 'big.zip')
    fs.writeFileSync(zip, await zipOf([{ name: 'a', data: 'x' }, { name: 'b', data: 'y' }, { name: 'c', data: 'z' }]))
    const dest = path.join(tmp(), 'out')
    await expect(extractZip(zip, dest, undefined, undefined, { entries: 2, bytes: 1e9 })).rejects.toThrow(/more than 2 files/)
    await expect(extractZip(zip, dest, undefined, undefined, { entries: 100, bytes: 2 })).rejects.toThrow(/unpacks to more than/)
    expect(fs.existsSync(dest)).toBe(false)
  })
  it('takes over the person’s files from the folder it replaces, not the old package', async () => {
    const dir = path.join(tmp(), 'THOR')
    fs.mkdirSync(path.join(dir, 'signatures'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'custom-signatures', 'yara'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'thor-lite-macosx'), 'old program')
    fs.writeFileSync(path.join(dir, 'thor-lite-util'), 'old thor-util')
    fs.writeFileSync(path.join(dir, 'ion.local_thor_2026-06-02_1707.html'), 'a report THOR wrote here')
    fs.writeFileSync(path.join(dir, 'signatures', 'old.sig'), 'stale')
    fs.writeFileSync(path.join(dir, 'other.lic'), 'another license')
    fs.writeFileSync(path.join(dir, 'custom-signatures', 'yara', 'mine.yar'), 'rule mine {}')
    fs.writeFileSync(path.join(dir, 'config', 'thor.yml'), 'old config')
    fs.writeFileSync(path.join(dir, 'config', 'my-excludes.cfg'), 'mine')
    await install(options(dir, { pick: { licenseId: 'lic-new-0001' } }))
    expect(fs.existsSync(path.join(dir, 'thor-lite-macosx'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'thor-lite-util'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'ion.local_thor_2026-06-02_1707.html'), 'utf8')).toBe('a report THOR wrote here')
    expect(fs.existsSync(path.join(dir, 'signatures', 'old.sig'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'signatures', 'new.sig'), 'utf8')).toBe('new')
    expect(fs.readFileSync(path.join(dir, 'other.lic'), 'utf8')).toBe('another license')
    expect(fs.readFileSync(path.join(dir, 'thor-lab-test.lic')).equals(LIC)).toBe(true)
    expect(fs.readFileSync(path.join(dir, 'custom-signatures', 'yara', 'mine.yar'), 'utf8')).toBe('rule mine {}')
    expect(fs.readFileSync(path.join(dir, 'config', 'my-excludes.cfg'), 'utf8')).toBe('mine')
    // The new package's own file wins over the old one of the same name.
    expect(fs.readFileSync(path.join(dir, 'config', 'thor.yml'), 'utf8')).toBe('new config')
    expect(fs.readdirSync(path.dirname(dir)).filter((n) => n.startsWith('.thorlab-setup-'))).toEqual([])
  })
})

describe('staging folders left by a setup that did not end (L-29)', () => {
  it('are removed; one that holds the previous THOR folder puts it back, or is left when the folder is there', () => {
    const parent = tmp()
    const junk = path.join(parent, '.thorlab-setup-aaa')
    fs.mkdirSync(path.join(junk, 'program'), { recursive: true })
    fs.writeFileSync(path.join(junk, 'thor.zip'), 'half a download')
    const lost = path.join(parent, 'THOR-lost')
    const recover = path.join(parent, '.thorlab-setup-bbb')
    fs.mkdirSync(path.join(recover, 'previous'), { recursive: true })
    fs.writeFileSync(path.join(recover, 'previous', 'my.lic'), 'mine')
    fs.writeFileSync(path.join(recover, 'target.txt'), lost)
    const present = path.join(parent, 'THOR-present')
    fs.mkdirSync(present)
    const keep = path.join(parent, '.thorlab-setup-ccc')
    fs.mkdirSync(path.join(keep, 'previous'), { recursive: true })
    fs.writeFileSync(path.join(keep, 'target.txt'), present)
    const other = path.join(parent, 'not-ours')
    fs.mkdirSync(other)
    cleanStaging(parent)
    expect(fs.existsSync(junk)).toBe(false)
    expect(fs.readFileSync(path.join(lost, 'my.lic'), 'utf8')).toBe('mine')
    expect(fs.existsSync(recover)).toBe(false)
    expect(fs.existsSync(path.join(keep, 'previous'))).toBe(true)
    expect(fs.existsSync(other)).toBe(true)
  })
})
