import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkManifest, RUN_FORMAT, RUN_FORMAT_VERSION, writeManifest } from '../src/main/manifest'
import { RunManager } from '../src/main/runner'
import type { RunConfig, RunState, Settings } from '../src/shared/types'

const temps: string[] = []
afterEach(() => {
  for (const d of temps.splice(0)) {
    try {
      fs.chmodSync(d, 0o755)
    } catch {
      /* gone */
    }
    fs.rmSync(d, { recursive: true, force: true })
  }
})
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-manifest-'))
  temps.push(d)
  return d
}

const config = (outputDir: string, id = 'abc123'): RunConfig => ({
  id, sourceHostname: 'WKS', evidenceLabel: 'WKS', roots: [{ path: '/evidence' }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir, createdAt: '2026-10-23T09:43:51Z'
})
const alert = (p: string) => JSON.stringify({ type: 'THOR assessment', meta: { level: 'Alert', module: 'Filescan' }, subject: { path: p }, reasons: [] }) + '\n'

/** A results folder with scans in it, as an earlier session of the app (0.7.0: no format in run.json) left them. */
function results(scans: { name?: string; id?: string; state?: RunState; manifest?: string; report?: boolean }[]) {
  const resultsDir = tmp()
  const dirs = scans.map((x, i) => {
    const dir = path.join(resultsDir, x.name ?? `WKS_2026102309435${i}_${x.id ?? 'abc123'}`)
    fs.mkdirSync(dir)
    const c = config(dir, x.id)
    fs.writeFileSync(path.join(dir, 'run.json'), x.manifest ?? JSON.stringify({ config: c, state: x.state ?? 'Completed', startedAt: c.createdAt, endedAt: c.createdAt, partial: false, progress: { stale: true }, counts: { Alert: 1, Warning: 0, Notice: 0 } }, null, 2))
    fs.writeFileSync(path.join(dir, 'thor.jsonl'), alert('/evidence/a'))
    if (x.report) fs.writeFileSync(path.join(dir, 'thor.html'), '<html></html>')
    return dir
  })
  const settings: Settings = { thorDir: '', resultsDir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }
  return { resultsDir, dirs, settings, manager: new RunManager(() => settings) }
}

describe('checking a run.json', () => {
  const ok = (extra: object = {}) => JSON.stringify({ config: config('/r/x'), state: 'Completed', ...extra })

  it('accepts a record of 0.7.0 and earlier (no format named) and one of this version', () => {
    expect(checkManifest(ok()).ok).toBe(true)
    const r = checkManifest(ok({ format: RUN_FORMAT, formatVersion: RUN_FORMAT_VERSION }))
    expect(r.ok && 'format' in r.run).toBe(false)
  })

  it('names what is wrong with everything else', () => {
    const reason = (text: string) => {
      const r = checkManifest(text)
      return r.ok ? '' : r.reason
    }
    expect(reason('')).toMatch(/empty/)
    expect(reason(ok().slice(0, 40))).toMatch(/cut short or not valid JSON/)
    expect(reason('[]')).toMatch(/does not hold a scan record/)
    expect(reason('{"config":{"id":"zz"}}')).toMatch(/no creation time/)
    expect(reason(JSON.stringify({ config: { ...config('/r/x'), id: '../x' }, state: 'Completed' }))).toMatch(/no usable scan id/)
    expect(reason(ok({ state: 'Paused' }))).toMatch(/state this version does not know \(Paused\)/)
    expect(reason(ok({ formatVersion: RUN_FORMAT_VERSION + 1 }))).toMatch(/newer version of THOR UI/)
    expect(reason(ok({ format: 'something-else' }))).toMatch(/another program/)
  })

  it('reads a record with a byte order mark', () => {
    expect(checkManifest(String.fromCharCode(0xfeff) + ok()).ok).toBe(true)
  })
})

describe('writing a run.json', () => {
  it('writes the whole record with its format and leaves no temporary file', () => {
    const dir = tmp()
    writeManifest(path.join(dir, 'run.json'), { config: config(dir), state: 'Completed' } as any)
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'))).toMatchObject({ format: RUN_FORMAT, formatVersion: RUN_FORMAT_VERSION, state: 'Completed' })
    expect(fs.readdirSync(dir)).toEqual(['run.json'])
  })

  it('never creates a scan folder that is gone', () => {
    const dir = path.join(tmp(), 'deleted')
    expect(() => writeManifest(path.join(dir, 'run.json'), { config: config(dir), state: 'Completed' } as any)).toThrow(/ENOENT/)
    expect(fs.existsSync(dir)).toBe(false)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('leaves the old record whole when the new one cannot be written', () => {
    const dir = tmp()
    const file = path.join(dir, 'run.json')
    fs.writeFileSync(file, '{"old": true}')
    fs.chmodSync(dir, 0o555)
    expect(() => writeManifest(file, { config: config(dir), state: 'Completed' } as any)).toThrow(/EACCES/)
    expect(fs.readFileSync(file, 'utf8')).toBe('{"old": true}')
  })
})

describe('listing the scans of a results folder', () => {
  it('lists a folder whose run.json was cut short as unreadable, with the reason, and does not touch it', async () => {
    const good = JSON.stringify({ config: config('/x'), state: 'Completed' }, null, 2)
    const { dirs, manager } = results([{ id: 'aaaa1111' }, { id: 'bbbb2222', manifest: good.slice(0, good.length / 2) }])
    const before = fs.readFileSync(path.join(dirs[1], 'run.json'), 'utf8')
    await manager.restore(dirs)
    expect(manager.list().map((r) => r.config.id)).toEqual(['aaaa1111'])
    expect(manager.unreadable()).toEqual([{ dir: dirs[1], reason: 'its run.json is cut short or not valid JSON' }])
    expect(fs.readFileSync(path.join(dirs[1], 'run.json'), 'utf8')).toBe(before)
  })

  it('does not take over the run.json of another program, and still lists the others (it used to stop the whole start)', async () => {
    const { dirs, manager } = results([{ id: 'aaaa1111' }, { name: 'A-foreign', manifest: '{"config":{"id":"zz"}}' }])
    await manager.restore(dirs)
    expect(() => manager.list()).not.toThrow()
    expect(manager.list()).toHaveLength(1)
    expect(manager.unreadable()[0]).toMatchObject({ dir: dirs[1], reason: expect.stringMatching(/no creation time/) })
    expect(fs.readFileSync(path.join(dirs[1], 'run.json'), 'utf8')).toBe('{"config":{"id":"zz"}}')
  })

  it('leaves a record of a newer version and one with an unknown state alone', async () => {
    const c = config('/x', 'cccc3333')
    const { dirs, manager } = results([
      { id: 'cccc3333', manifest: JSON.stringify({ config: c, state: 'Completed', formatVersion: RUN_FORMAT_VERSION + 1 }) },
      { id: 'dddd4444', manifest: JSON.stringify({ config: { ...c, id: 'dddd4444' }, state: 'Paused' }) }
    ])
    await manager.restore(dirs)
    expect(manager.list()).toEqual([])
    expect(manager.unreadable().map((u) => u.reason)).toEqual([expect.stringMatching(/newer version/), expect.stringMatching(/state this version does not know/)])
  })

  it('reports a copied scan folder instead of hiding one of the two', async () => {
    const { dirs, manager } = results([{ name: 'WKS_1_abc123' }, { name: 'WKS_1_abc123 copy' }])
    await manager.restore(dirs)
    expect(manager.list()).toHaveLength(1)
    expect(manager.unreadable()).toEqual([{ dir: dirs[1], reason: expect.stringMatching(/same scan id \(abc123\) as WKS_1_abc123, which is listed/) }])
  })

  it('does not rewrite the record of a scan that ended (a full disk at the start used to cut every record)', async () => {
    const { dirs, manager } = results([{ state: 'Completed' }, { id: 'eeee5555', state: 'Cancelled' }])
    const before = dirs.map((d) => fs.readFileSync(path.join(d, 'run.json'), 'utf8'))
    await manager.restore(dirs)
    expect(manager.list()).toHaveLength(2)
    expect(dirs.map((d) => fs.readFileSync(path.join(d, 'run.json'), 'utf8'))).toEqual(before)
  })

  it('writes the record of a scan that was running when the app closed, because its state changed, atomically and with its format', async () => {
    const { dirs, manager } = results([{ state: 'Running' }])
    await manager.restore(dirs)
    const m = JSON.parse(fs.readFileSync(path.join(dirs[0], 'run.json'), 'utf8'))
    expect(m).toMatchObject({ format: RUN_FORMAT, formatVersion: RUN_FORMAT_VERSION, state: 'Interrupted' })
    expect(fs.readdirSync(dirs[0]).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('links the report of a scan that has one, also when the record does not name it (THOR finished while the app was closed)', async () => {
    const { dirs, manager } = results([{ state: 'Running', report: true }])
    fs.appendFileSync(path.join(dirs[0], 'thor.jsonl'), JSON.stringify({ type: 'THOR message', meta: { level: 'Info', module: 'Thor' }, message: 'Thor Scan finished' }) + '\n')
    await manager.restore(dirs)
    expect(manager.get('abc123')?.reportPath).toBe(path.join(dirs[0], 'thor.html'))
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('records a scan issue when run.json cannot be written, once, and the scan is still listed', async () => {
    const { dirs, manager } = results([{ state: 'Completed' }])
    await manager.restore(dirs)
    fs.chmodSync(dirs[0], 0o555)
    try {
      expect(manager.archive('abc123', true).ok).toBe(false)
      expect(manager.archive('abc123', true).ok).toBe(false)
    } finally {
      fs.chmodSync(dirs[0], 0o755)
    }
    const issues = manager.issues('abc123') ?? []
    expect(issues.filter((i) => /run\.json could not be written \(EACCES\)/.test(i.message))).toHaveLength(1)
    expect(manager.get('abc123')?.state).toBe('Completed')
  })
})
