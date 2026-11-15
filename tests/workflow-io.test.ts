import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findFiles, findFolders } from '../src/main/workflows/find'
import { decodeOutputLines, parseOutputs } from '../src/main/workflows/outputs'
import { publishReports, safeFileName, sha256, type PublishRequest } from '../src/main/workflows/publish'
import type { FindFoldersConfig, OutputDecl, WfRecord } from '../src/shared/workflow/types'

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
    expect(decodeOutputLines(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`dir=${value}`)]))).toEqual([`dir=${value}`])
    expect(decodeOutputLines(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`dir=${value}\r\n`, 'utf16le')]))).toEqual([`dir=${value}`])
    expect(decodeOutputLines(Buffer.from(`dir=${value}\r\n`, 'utf16le'))).toEqual([`dir=${value}`])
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

  it('gives every folder its path below the directory as label and itself as evidence', async () => {
    touch('sub/deeper/x.txt')
    const two = await findFolders(dir, { directory: dir, include: ['*'], exclude: [], depth: 2, hidden: false, limit: 100 }, 'linux')
    const deeper = two.items.find((i) => i.name === 'deeper')!
    expect(deeper).toEqual({ path: path.join(dir, 'sub', 'deeper'), name: 'deeper', label: 'sub/deeper', evidence: path.join(dir, 'sub', 'deeper') })
  })

  it('says why a directory cannot be searched', async () => {
    await expect(findFolders(path.join(dir, 'gone'), { directory: '', include: ['*'], exclude: [], depth: 1, hidden: false, limit: 10 })).rejects.toThrow(/not available/)
    await expect(findFiles(path.join(dir, 'notes.txt'), { directory: '', include: ['*'], exclude: [], recursive: false, hidden: false, limit: 10 })).rejects.toThrow(/not a directory/)
  })
})

describe('Find folders splitting a directory', () => {
  const cfg = (depth: number, more: Partial<FindFoldersConfig> = {}): FindFoldersConfig => ({ directory: dir, include: ['*'], exclude: [], depth, split: true, hidden: false, limit: 1000, ...more })
  const rel = (p: string) => path.relative(dir, p).split(path.sep).join('/') || '.'
  const shape = (items: WfRecord[]) => items.map((i) => `${rel(i.path)}${i.evidence.endsWith(':NOWALK') ? ' (own files)' : ''}`)

  /** The files THOR scans for each result: a whole folder, or with :NOWALK only the files directly in it. */
  const covered = (items: WfRecord[]) => {
    const files: string[] = []
    const walk = (d: string, deep: boolean) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isSymbolicLink()) continue
        if (e.isFile()) files.push(rel(path.join(d, e.name)))
        else if (e.isDirectory() && deep) walk(path.join(d, e.name), true)
      }
    }
    for (const i of items) walk(i.evidence.replace(/:NOWALK$/, ''), !i.evidence.endsWith(':NOWALK'))
    return files.sort()
  }

  /** A case share: departments with systems below them, files at every level, and a folder that ends early. */
  const share = () => {
    for (const f of ['readme.txt', 'Sales/budget.xlsx', 'Sales/WKS1/Users/a.txt', 'Sales/WKS1/b.txt', 'Sales/WKS2/c.txt', 'IT/SRV1/d/e/f.txt', 'Scans/scan1.pdf', 'Scans/scan2.pdf']) touch(f)
    fs.mkdirSync(path.join(dir, 'IT', 'SRV2'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'Empty'))
  }
  const all = () => {
    const files: string[] = []
    const walk = (d: string) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isSymbolicLink() ? undefined : e.isDirectory() ? walk(path.join(d, e.name)) : files.push(rel(path.join(d, e.name)))))
    walk(dir)
    return files.sort()
  }

  it('returns no folder that holds another result, and every file in exactly one result, at depth 1, 2 and 3', async () => {
    share()
    for (const depth of [1, 2, 3]) {
      const { items } = await findFolders(dir, cfg(depth), 'linux')
      const whole = items.filter((i) => !i.evidence.endsWith(':NOWALK')).map((i) => i.path)
      for (const a of whole) for (const b of whole) if (a !== b) expect(b.startsWith(a + path.sep), `${rel(a)} holds ${rel(b)} at depth ${depth}`).toBe(false)
      expect(covered(items), `depth ${depth}`).toEqual(all())
    }
  })

  it('splits at depth 2 into the systems, the folders that end early and the files above them', async () => {
    share()
    const { items } = await findFolders(dir, cfg(2), 'linux')
    expect(shape(items)).toEqual(['. (own files)', 'Empty', 'IT/SRV1', 'IT/SRV2', 'Sales (own files)', 'Sales/WKS1', 'Sales/WKS2', 'Scans'])
    const sales = items.find((i) => i.label.startsWith('Sales ('))!
    expect(sales).toEqual({ path: path.join(dir, 'Sales'), name: 'Sales', label: 'Sales (files directly in it)', evidence: `${path.join(dir, 'Sales')}:NOWALK` })
    expect(items[0]).toMatchObject({ name: path.basename(dir), label: `${path.basename(dir)} (files directly in it)`, evidence: `${dir}:NOWALK` })
    expect(items.find((i) => i.label === 'Sales/WKS1')).toMatchObject({ name: 'WKS1', evidence: path.join(dir, 'Sales', 'WKS1') })
  })

  it('without splitting, a depth of 2 returns the departments and the systems in them (each would be scanned twice)', async () => {
    share()
    const { items } = await findFolders(dir, { ...cfg(2), split: false }, 'linux')
    expect(items.map((i) => i.label)).toEqual(['Empty', 'IT', 'IT/SRV1', 'IT/SRV2', 'Sales', 'Sales/WKS1', 'Sales/WKS2', 'Scans'])
    expect(covered(items).filter((f) => f === 'Sales/WKS1/b.txt')).toHaveLength(2)
  })

  it('leaves out what is excluded or hidden, and does not follow links, at every level', async () => {
    share()
    touch('Sales/Old/WKS0/z.txt')
    touch('.snapshot/Sales/WKS1/b.txt')
    touch('Sales/.cache/q.txt')
    fs.symlinkSync(path.join(dir, 'Sales'), path.join(dir, 'IT', 'link'))
    const { items } = await findFolders(dir, cfg(2, { exclude: ['Old'] }), 'linux')
    expect(shape(items)).toEqual(['. (own files)', 'Empty', 'IT/SRV1', 'IT/SRV2', 'Sales (own files)', 'Sales/WKS1', 'Sales/WKS2', 'Scans'])
    expect(covered(items)).toEqual(all().filter((f) => !f.startsWith('Sales/Old/') && !f.startsWith('.snapshot/') && !f.startsWith('Sales/.cache/')))
    const hidden = await findFolders(dir, cfg(2, { exclude: ['Old'], hidden: true }), 'linux')
    expect(shape(hidden.items)).toEqual(expect.arrayContaining(['.snapshot/Sales', 'Sales/.cache']))
  })

  it('makes no result for files of a folder above the depth when they are all hidden, unless hidden names are searched', async () => {
    touch('.DS_Store')
    touch('A/WKS1/a.txt')
    expect(shape((await findFolders(dir, cfg(2), 'linux')).items)).toEqual(['A/WKS1'])
    expect(shape((await findFolders(dir, cfg(2, { hidden: true }), 'linux')).items)).toEqual(['. (own files)', 'A/WKS1'])
  })

  it('ignores the name patterns to include, which would leave files out', async () => {
    share()
    const { items } = await findFolders(dir, cfg(2, { include: ['WKS*'] }), 'linux')
    expect(covered(items)).toEqual(all())
  })

  it('counts the results with the files above the depth against the limit', async () => {
    share()
    await expect(findFolders(dir, cfg(2, { limit: 7 }), 'linux')).rejects.toThrow(/More than 7 folders match/)
    expect((await findFolders(dir, cfg(2, { limit: 8 }), 'linux')).items).toHaveLength(8)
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
