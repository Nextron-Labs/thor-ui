import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import yazl from 'yazl'
import { issuableContracts, lookup, pickExistingLicense, SetupError } from '../src/main/portal'
import { install, installForLicenseFile } from '../src/main/setup'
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
let portalState: { licenses: object[]; contracts: object[]; issueResult: object } = { licenses: [], contracts: [], issueResult: {} }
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
        if (p === '/license/search') return json(200, { data: portalState.licenses })
        if (p === '/contract/search') return json(200, { data: portalState.contracts })
        if (p.startsWith('/contract/issue/')) return json(200, portalState.issueResult)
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

const goodLicense = { id: 'lic-1', hostname: 'ION.local', expires_on: future, expires_on_time: '2027-01-01', license_type_string: 'Forensic Lab', contract_id: 'c1' }
const goodContract = { id: 'c1', contract_number: 7, contract_type_string: 'Forensic Lab', license_count: 5, issued_count: 2, expires_on: future, begins_on: 1 }

describe('portal lookup', () => {
  it('picks a valid Forensic Lab license for this host and ignores the others', () => {
    const picked = pickExistingLicense(
      [
        { id: 'old', hostname: HOST, expires_on: 1, license_type_string: 'Forensic Lab' },
        { id: 'other-host', hostname: 'x', expires_on: future, license_type_string: 'Forensic Lab' },
        { id: 'not-lab', hostname: HOST, expires_on: future, license_type_string: 'Scanner' },
        { id: 'off', hostname: HOST, expires_on: future, disabled: true, license_type_string: 'Forensic Lab' },
        { id: 'ok', hostname: HOST, expires_on: future, license_type_string: 'Forensic Lab' }
      ],
      HOST
    )
    expect(picked?.id).toBe('ok')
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
  it('sends the key as the Authorization header and prefers an existing license', async () => {
    requests = []
    portalState = { licenses: [goodLicense], contracts: [goodContract], issueResult: {} }
    const r = await lookup({ base: `${base}/portal`, key: KEY }, HOST)
    expect(r.license?.id).toBe('lic-1')
    expect(r.contracts).toEqual([])
    expect(requests.every((q) => q.auth === KEY)).toBe(true)
    expect(requests.map((q) => q.url.split('?')[0])).toEqual(['/portal/license/search'])
  })
  it('falls back to the contracts, and explains a rejected key', async () => {
    portalState = { licenses: [], contracts: [goodContract], issueResult: {} }
    expect((await lookup({ base: `${base}/portal`, key: KEY }, HOST)).contracts.map((c) => c.id)).toEqual(['c1'])
    await expect(lookup({ base: `${base}/portal`, key: 'wrong' }, HOST)).rejects.toThrow(/did not accept this API key/)
  })
})

describe('extractZip', () => {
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
    expect(r.program).toEqual({ product: 'thor-macos', name: 'Pretty thor-macos', version: '11.0.0-rc.1', channel: 'techpreview' })
    // A server-supplied file name cannot place the license outside the folder.
    expect(path.dirname(r.licenseFile)).toBe(dir)
    expect(fs.readFileSync(r.licenseFile)).toEqual(LIC)
    expect(fs.existsSync(path.join(dir, 'thor-macosx'))).toBe(true)
    expect(new Set(seen)).toEqual(new Set(['license', 'download', 'extract']))
    const dl = requests.find((q) => q.url.startsWith('/api/v2/products/download'))!
    const q = new URL(dl.url, 'http://x').searchParams
    expect(q.get('lic')).toBe(MD5)
    expect(q.get('product')).toBe('thor-macos')
    expect(q.get('with')).toBe('signatures-thor')
    expect(dl.auth).toBeUndefined()
  })
  it('takes THOR Lite when the license is not valid for THOR', async () => {
    offered = ['thor-lite-macos|techpreview']
    asked = []
    const r = await install(opts(path.join(tmp(), 'THOR')))
    expect(r.program).toMatchObject({ product: 'thor-lite-macos', channel: 'techpreview' })
    expect(asked).toEqual(['thor-macos|techpreview', 'thor-lite-macos|techpreview'])
  })
  it('falls back to the development channel while THOR 11 is not in tech preview', async () => {
    offered = ['thor-macos|development']
    asked = []
    const r = await install(opts(path.join(tmp(), 'THOR')))
    expect(r.program).toMatchObject({ product: 'thor-macos', channel: 'development' })
    expect(asked).toEqual(['thor-macos|techpreview', 'thor-lite-macos|techpreview', 'thor-macos|development'])
  })
  it('says what the update server answered when nothing is offered', async () => {
    offered = []
    await expect(install(opts(path.join(tmp(), 'THOR')))).rejects.toThrow(/no THOR 11 for this license[\s\S]*thor-lite-macos \(development\)/)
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
    const r = await installForLicenseFile({ file, updateBase: base, thorDir, platform: 'darwin', arch: 'arm64' })
    expect(r.program?.product).toBe('thor-macos')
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
    await install(opts(tmp(), { program: false, pick: { contractId: 'c1' } }))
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

describe('thorProducts', () => {
  it('maps this computer to the update server products: THOR first, then THOR Lite', () => {
    expect(thorProducts('win32', 'x64').map((p) => p.product)).toEqual(['thor-windows', 'thor-lite-windows'])
    expect(thorProducts('win32', 'arm64')[0].product).toBe('thor-windows-arm')
    expect(thorProducts('linux', 'arm64')[1]).toEqual({ product: 'thor-lite-linux-arm', signatures: 'signatures-thor-lite' })
    expect(thorProducts('darwin', 'arm64')[0]).toEqual({ product: 'thor-macos', signatures: 'signatures-thor' })
  })
})
