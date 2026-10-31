import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findFiles, findFolders } from '../src/main/workflows/find'
import { decodeOutputFile, parseOutputs } from '../src/main/workflows/outputs'
import { publishReports, safeFileName, sha256, type PublishRequest } from '../src/main/workflows/publish'
import type { OutputDecl } from '../src/shared/workflow/types'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-io-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const touch = (rel: string, content = 'x') => {
  const p = path.join(dir, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
  return p
}

describe('outputs a command reports', () => {
  const decls: OutputDecl[] = [
    { name: 'dir', kind: 'path', required: true },
    { name: 'disks', kind: 'list', required: false },
    { name: 'note', kind: 'text', required: false }
  ]

  it('reads name=value, lists, values over several lines and = inside values', () => {
    const text = 'dir=/mnt/case 1\r\ndisks=/dev/a\ndisks=/dev/b\nnote<<END\nfirst\nsecond=2\nEND\n\nextra=1\nnot a line\n'
    const r = parseOutputs(Buffer.from(text), decls)
    expect(r.values).toEqual({ dir: '/mnt/case 1', disks: ['/dev/a', '/dev/b'], note: 'first\nsecond=2' })
    expect(r.missing).toEqual([])
    expect(r.warnings).toEqual([expect.stringMatching(/“extra” is not one of this step's outputs/), expect.stringMatching(/Line 10 is not name=value/)])
  })

  it('reports required outputs that are missing or empty, and gives an unreported list as empty', () => {
    expect(parseOutputs(Buffer.from(''), decls)).toMatchObject({ missing: ['dir'], values: { disks: [] } })
    expect(parseOutputs(Buffer.from('dir=\n'), decls).missing).toEqual(['dir'])
  })

  it('reads UTF-8 with a byte order mark and UTF-16 as Windows PowerShell writes it', () => {
    const value = 'C:\\Fälle\\Bild 1'
    expect(decodeOutputFile(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`dir=${value}`)]))).toBe(`dir=${value}`)
    expect(decodeOutputFile(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`dir=${value}\r\n`, 'utf16le')]))).toBe(`dir=${value}\r\n`)
    expect(decodeOutputFile(Buffer.from(`dir=${value}\r\n`, 'utf16le'))).toBe(`dir=${value}\r\n`)
    expect(parseOutputs(Buffer.from(`dir=${value}\r\n`, 'utf16le'), decls).values.dir).toBe(value)
  })
})

describe('Find files and Find folders', () => {
  beforeEach(() => {
    touch('a.E01')
    touch('b.e01')
    touch('notes.txt')
    touch('.hidden.E01')
    touch('sub/c.E01')
    touch('sub/deeper/d.E01')
    touch('$RECYCLE.BIN/e.E01')
    fs.mkdirSync(path.join(dir, 'empty'))
  })

  it('finds matching files in the directory only, unless asked to go deeper', async () => {
    const top = await findFiles(dir, { directory: dir, include: ['*.E01'], exclude: [], recursive: false, hidden: false, limit: 100 }, 'linux')
    expect(top.items.map((i) => i.name)).toEqual(['a.E01'])
    expect(top.items[0]).toMatchObject({ path: path.join(dir, 'a.E01'), stem: 'a', ext: 'E01', dir, size: '1' })
    const deep = await findFiles(dir, { directory: dir, include: ['*.E01'], exclude: ['$RECYCLE.BIN'], recursive: true, hidden: false, limit: 100 }, 'win32')
    expect(deep.items.map((i) => path.relative(dir, i.path).split(path.sep).join('/'))).toEqual(['a.E01', 'b.e01', 'sub/c.E01', 'sub/deeper/d.E01'])
  })

  it('stops at the limit instead of starting work on everything', async () => {
    await expect(findFiles(dir, { directory: dir, include: ['*'], exclude: [], recursive: true, hidden: true, limit: 3 }, 'linux')).rejects.toThrow(/More than 3 files match/)
  })

  it('does not follow links', async () => {
    fs.symlinkSync(path.join(dir, 'sub'), path.join(dir, 'link'))
    const r = await findFiles(dir, { directory: dir, include: ['*.E01'], exclude: [], recursive: true, hidden: false, limit: 100 }, 'linux')
    expect(r.items.some((i) => i.path.includes(`${path.sep}link${path.sep}`))).toBe(false)
    const f = await findFolders(dir, { directory: dir, include: ['*'], exclude: [], depth: 1, hidden: false, limit: 100 }, 'linux')
    expect(f.items.map((i) => i.name)).not.toContain('link')
  })

  it('lists immediate subdirectories by default, deeper ones when asked', async () => {
    const one = await findFolders(dir, { directory: dir, include: ['*'], exclude: [], depth: 1, hidden: false, limit: 100 }, 'linux')
    expect(one.items.map((i) => i.name)).toEqual(['$RECYCLE.BIN', 'empty', 'sub'])
    const two = await findFolders(dir, { directory: dir, include: ['*'], exclude: ['$RECYCLE.BIN'], depth: 2, hidden: false, limit: 100 }, 'linux')
    expect(two.items.map((i) => i.name)).toEqual(['empty', 'sub', 'deeper'])
  })

  it('says why a directory cannot be searched', async () => {
    await expect(findFolders(path.join(dir, 'gone'), { directory: '', include: ['*'], exclude: [], depth: 1, hidden: false, limit: 10 })).rejects.toThrow(/not available/)
    await expect(findFiles(path.join(dir, 'notes.txt'), { directory: '', include: ['*'], exclude: [], recursive: false, hidden: false, limit: 10 })).rejects.toThrow(/not a directory/)
  })
})

describe('publishing reports', () => {
  let results: string
  let dest: string
  const req = (extra: Partial<PublishRequest> = {}): PublishRequest => ({
    resultsFolder: results,
    reports: ['html', 'jsonl'],
    destination: dest,
    nameFor: (f) => `WKS1_ab12_${f.name}`,
    onCollision: 'fail',
    previous: [],
    ...extra
  })

  beforeEach(() => {
    results = path.join(dir, 'results')
    dest = path.join(dir, 'share', 'reports')
    touch('results/thor.html', '<html>report</html>')
    touch('results/thor.jsonl', '{"a":1}\n')
  })

  it('copies the reports and records size and SHA-256', async () => {
    const r = await publishReports(req())
    expect(r.errors).toEqual([])
    expect(r.files.map((f) => path.basename(f.path))).toEqual(['WKS1_ab12_thor.html', 'WKS1_ab12_thor.jsonl'])
    expect(r.files[0]).toMatchObject({ report: 'html', bytes: 19, sha256: await sha256(path.join(results, 'thor.html')) })
    expect(fs.readFileSync(path.join(dest, 'WKS1_ab12_thor.html'), 'utf8')).toBe('<html>report</html>')
    // No temporary file is left behind.
    expect(fs.readdirSync(dest).sort()).toEqual(['WKS1_ab12_thor.html', 'WKS1_ab12_thor.jsonl'])
  })

  it('never overwrites a file: fails, or numbers the copy', async () => {
    fs.mkdirSync(dest, { recursive: true })
    fs.writeFileSync(path.join(dest, 'WKS1_ab12_thor.html'), 'someone else')
    const failed = await publishReports(req())
    expect(failed.errors).toEqual([expect.stringMatching(/exists already.*never overwritten/)])
    expect(failed.files.map((f) => f.report)).toEqual(['jsonl'])
    expect(fs.readFileSync(path.join(dest, 'WKS1_ab12_thor.html'), 'utf8')).toBe('someone else')
    const numbered = await publishReports(req({ reports: ['html'], onCollision: 'number' }))
    expect(numbered.files.map((f) => path.basename(f.path))).toEqual(['WKS1_ab12_thor-2.html'])
  })

  it('counts what an earlier attempt published as done when it is retried', async () => {
    fs.mkdirSync(dest, { recursive: true })
    fs.writeFileSync(path.join(dest, 'WKS1_ab12_thor.jsonl'), 'in the way')
    const first = await publishReports(req())
    expect(first.files.map((f) => f.report)).toEqual(['html'])
    fs.rmSync(path.join(dest, 'WKS1_ab12_thor.jsonl'))
    const retry = await publishReports(req({ previous: first.files }))
    expect(retry.errors).toEqual([])
    expect(retry.files).toEqual([expect.objectContaining({ report: 'html', already: true }), expect.objectContaining({ report: 'jsonl' })])
  })

  it('counts its own copy from an attempt that ended before it could say so, and clears its temporary files', async () => {
    fs.mkdirSync(dest, { recursive: true })
    fs.copyFileSync(path.join(results, 'thor.html'), path.join(dest, 'WKS1_ab12_thor.html'))
    fs.writeFileSync(path.join(dest, 'WKS1_ab12_thor.html.0a1b2c3d.part'), 'half')
    fs.writeFileSync(path.join(dest, 'other.html.0a1b2c3d.part'), 'not ours to touch')
    const seen: string[] = []
    const r = await publishReports(req({ reports: ['html'], onFile: (f) => seen.push(path.basename(f.path)) }))
    expect(r.errors).toEqual([])
    expect(r.files).toEqual([expect.objectContaining({ report: 'html', already: true })])
    expect(seen).toEqual(['WKS1_ab12_thor.html'])
    expect(fs.readdirSync(dest).sort()).toEqual(['WKS1_ab12_thor.html', 'other.html.0a1b2c3d.part'])
  })

  it('says which report the scan does not have', async () => {
    const r = await publishReports(req({ reports: ['csv', 'audit'] }))
    expect(r.errors).toEqual([expect.stringMatching(/no CSV file \(thor\.csv\)/), expect.stringMatching(/no audit trail.*switched on/)])
  })

  it('makes names safe for every file system', () => {
    expect(safeFileName('a/b\\c:d*e?.html')).toBe('a_b_c_d_e_.html')
    expect(safeFileName('report. ')).toBe('report')
    expect(safeFileName('CON.html')).toBe('_CON.html')
  })
})
