import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { RunManager } from '../src/main/runner'
import { JsonlTailer, MAX_LINE_BYTES } from '../src/main/tailer'
import type { RunConfig, RunState, Settings } from '../src/shared/types'

const temps: string[] = []
afterEach(() => {
  for (const d of temps.splice(0)) {
    for (const f of fs.readdirSync(d, { recursive: true }) as string[]) {
      try {
        fs.chmodSync(path.join(d, f), 0o755)
      } catch {
        /* gone */
      }
    }
    fs.rmSync(d, { recursive: true, force: true })
  }
})
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-restore-log-'))
  temps.push(d)
  return d
}
const until = async (f: () => boolean, ms = 8000) => {
  const deadline = Date.now() + ms
  while (!f()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await delay(20)
  }
}

const finding = (level: string, p: string, extra: object = {}) => ({ type: 'THOR assessment', meta: { level, module: 'Filescan', time: '2026-10-23T09:43:51Z' }, message: 'Suspicious file found', score: 70, subject: { type: 'file', path: p }, reasons: [], ...extra })
const line = (o: object) => JSON.stringify(o) + '\n'

/** One scan in a results folder, as an earlier session of the app left it. */
function scan(opts: { state?: RunState; counts?: object; logBytes?: number; log?: string | Buffer | null }) {
  const resultsDir = tmp()
  const outputDir = path.join(resultsDir, 'WKS_20261023094351_abc123')
  fs.mkdirSync(outputDir)
  const config: RunConfig = { id: 'abc123', sourceHostname: 'WKS', evidenceLabel: 'WKS', roots: [{ path: '/evidence' }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir, createdAt: '2026-10-23T09:43:51Z' }
  const manifest = { config, state: opts.state ?? 'Completed', startedAt: config.createdAt, endedAt: config.createdAt, partial: false, progress: { stale: true }, counts: opts.counts ?? { Alert: 0, Warning: 0, Notice: 0 }, ...(opts.logBytes ? { logBytes: opts.logBytes } : {}) }
  fs.writeFileSync(path.join(outputDir, 'run.json'), JSON.stringify(manifest, null, 2))
  if (opts.log !== null) fs.writeFileSync(path.join(outputDir, 'thor.jsonl'), opts.log ?? '')
  const settings: Settings = { thorDir: '', resultsDir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }
  return { outputDir, manifestFile: path.join(outputDir, 'run.json'), manager: new RunManager(() => settings) }
}
const errorsOf = (m: RunManager) => m.issues('abc123').filter((i) => i.level === 'Error').map((i) => i.message)

describe('a scan from an earlier session whose log is gone, unreadable or cut', () => {
  it('is not shown as clean when the log is missing: an Error issue, partial, and the counts of its record are kept', async () => {
    const { manifestFile, manager } = scan({ counts: { Alert: 6, Warning: 17, Notice: 27 }, log: null })
    const before = fs.readFileSync(manifestFile, 'utf8')
    await manager.restore([path.dirname(manifestFile)])
    expect(manager.get('abc123')).toMatchObject({ state: 'Completed', partial: true, counts: { Alert: 6, Warning: 17, Notice: 27 }, issueErrors: 1 })
    expect(errorsOf(manager)).toEqual(["THOR's log of this scan is missing"])
    expect(manager.issues('abc123')[0].detail).toMatch(/6 Alerts, 17 Warnings and 27 Notices.*Do not take this scan as clean/)
    expect(fs.readFileSync(manifestFile, 'utf8')).toBe(before)
  })

  it('says so for a completed scan without findings as well (THOR always writes a log when it scans)', async () => {
    const { outputDir, manager } = scan({ log: null })
    await manager.restore([outputDir])
    expect(errorsOf(manager)).toEqual(["THOR's log of this scan is missing"])
  })

  it('does not complain about a scan that never ran (cancelled in the queue)', async () => {
    const { outputDir, manager } = scan({ state: 'Cancelled', log: null })
    await manager.restore([outputDir])
    expect(manager.issues('abc123')).toEqual([])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('names a log that cannot be read', async () => {
    const { outputDir, manager } = scan({ counts: { Alert: 2, Warning: 0, Notice: 0 }, log: line(finding('Alert', '/e/a')) + line(finding('Alert', '/e/b')) })
    fs.chmodSync(path.join(outputDir, 'thor.jsonl'), 0o000)
    await manager.restore([outputDir])
    expect(errorsOf(manager)).toEqual(["THOR's log of this scan cannot be read (EACCES)"])
    expect(manager.get('abc123')?.counts.Alert).toBe(2)
  })

  it('notices a log that is shorter than when the scan was last recorded, and shows the counts of the record', async () => {
    const full = line(finding('Alert', '/e/a')) + line(finding('Warning', '/e/b')) + line(finding('Warning', '/e/c'))
    const { outputDir, manager } = scan({ counts: { Alert: 1, Warning: 2, Notice: 0 }, logBytes: Buffer.byteLength(full), log: line(finding('Alert', '/e/a')) })
    await manager.restore([outputDir])
    expect(errorsOf(manager)[0]).toMatch(/shorter than when the scan was last recorded/)
    expect(manager.get('abc123')?.counts).toEqual({ Alert: 1, Warning: 2, Notice: 0 })
  })

  it('keeps the counts when the state changes at the start, instead of writing zeros (a scan that was running when the app closed)', async () => {
    const { manifestFile, manager } = scan({ state: 'Running', counts: { Alert: 3, Warning: 1, Notice: 0 }, log: null })
    await manager.restore([path.dirname(manifestFile)])
    const m = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
    expect(m).toMatchObject({ state: 'Interrupted', counts: { Alert: 3, Warning: 1, Notice: 0 } })
  })

  it('records how much of the log was read, so a later start can tell that it was cut', async () => {
    const log = line(finding('Alert', '/e/a'))
    const { manifestFile, manager } = scan({ state: 'Running', log })
    await manager.restore([path.dirname(manifestFile)])
    expect(JSON.parse(fs.readFileSync(manifestFile, 'utf8')).logBytes).toBe(Buffer.byteLength(log))
  })

  it('reports a log that ends in the middle of a record', async () => {
    const { outputDir, manager } = scan({ counts: { Alert: 1, Warning: 0, Notice: 0 }, log: line(finding('Alert', '/e/a')) + '{"type":"THOR assess' })
    await manager.restore([outputDir])
    expect(manager.issues('abc123').map((i) => i.message)).toEqual(['Log ends with an incomplete record'])
  })
})

describe('reading a log with damaged records', () => {
  it('goes on after a record that cannot be handled (an issue pointer such as /subject/constructor used to stop the reading)', async () => {
    const odd = finding('Alert', '/e/odd', { issues: [{ category: 'odd', description: 'x', affected: '/subject/constructor' }] })
    const { outputDir, manager } = scan({ counts: { Alert: 2, Warning: 0, Notice: 0 }, log: line(odd) + line(finding('Alert', '/e/after')) })
    await manager.restore([outputDir])
    expect(manager.get('abc123')?.counts.Alert).toBe(2)
    expect(manager.issues('abc123').filter((i) => i.level === 'Error')).toEqual([])
  })

  it('finds every record after a byte that is not valid UTF-8 at its exact place (details and Raw JSON)', async () => {
    const bad = Buffer.concat([Buffer.from(line(finding('Alert', '/e/first')).replace('Suspicious', 'Susp')), Buffer.from([0xff]), Buffer.from(line({ type: 'THOR message', meta: { level: 'Info', module: 'x' }, message: 'after a bad byte' }))])
    const log = Buffer.concat([bad, Buffer.from(line(finding('Warning', '/e/second')))])
    const { outputDir, manager } = scan({ counts: { Alert: 1, Warning: 1, Notice: 0 }, log })
    await manager.restore([outputDir])
    const page = manager.findings('abc123', { offset: 0, limit: 10 } as any)
    const second = page.rows.find((r: any) => r.path === '/e/second')!
    expect(JSON.parse(await manager.raw('abc123', second.seq)).subject.path).toBe('/e/second')
  })

  it('lists a finding of a level this version does not know as an Alert and says so once', async () => {
    const log = line(finding('Critical', '/e/a')) + line(finding('Critical', '/e/b')) + line(finding('Warning', '/e/c'))
    const { outputDir, manager } = scan({ counts: { Alert: 2, Warning: 1, Notice: 0 }, log })
    await manager.restore([outputDir])
    expect(manager.get('abc123')?.counts).toEqual({ Alert: 2, Warning: 1, Notice: 0 })
    expect(manager.issues('abc123').map((i) => i.message)).toEqual(['Findings with a level this version does not know ("Critical") are listed as Alerts'])
  })

  it('sorts by module when a record has a module that is not text', async () => {
    const log = line({ ...finding('Alert', '/e/a'), meta: { level: 'Alert', module: 42, time: 't' } }) + line({ ...finding('Alert', '/e/b'), meta: { level: 'Alert', module: 7, time: 't' } }) + line(finding('Alert', '/e/c'))
    const { outputDir, manager } = scan({ counts: { Alert: 3, Warning: 0, Notice: 0 }, log })
    await manager.restore([outputDir])
    expect(() => manager.findings('abc123', { offset: 0, limit: 10, sort: 'module' } as any)).not.toThrow()
  })
})

describe('the log reader', () => {
  const read = async (content: Buffer | string) => {
    const file = path.join(tmp(), 'thor.jsonl')
    fs.writeFileSync(file, content)
    const records: { obj: any; offset: number; length: number }[] = []
    const malformed: { raw: string; offset: number }[] = []
    const t = new JsonlTailer(file, { onRecord: (obj, _raw, offset, length) => records.push({ obj, offset, length }), onMalformed: (raw, offset) => malformed.push({ raw, offset }) })
    await t.poll()
    return { records, malformed, t, file }
  }

  it('skips a byte order mark and the CR of CRLF lines, with exact offsets', async () => {
    const { records } = await read(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"a":1}\r\n{"b":"ä"}\r\n')]))
    expect(records).toEqual([
      { obj: { a: 1 }, offset: 3, length: 7 },
      { obj: { b: 'ä' }, offset: 12, length: 10 }
    ])
  })

  it('reads records that span many reads, and a multi-byte character split between two reads', async () => {
    const big = 'é'.repeat((1 << 20) / 2 + 1)
    const { records } = await read(`{"x":"${big}"}\n{"y":2}\n`)
    expect(records.map((r) => Object.keys(r.obj)[0])).toEqual(['x', 'y'])
    expect(records[0].obj.x).toBe(big)
    expect(records[1].offset).toBe(Buffer.byteLength(`{"x":"${big}"}\n`))
  })

  it('skips a line too long to keep and reports it, and goes on with the next one', async () => {
    const file = path.join(tmp(), 'thor.jsonl')
    const fd = fs.openSync(file, 'w')
    const block = Buffer.alloc(1 << 20, 0x61)
    fs.writeSync(fd, '{"x":"')
    for (let i = 0; i < MAX_LINE_BYTES / block.length + 1; i++) fs.writeSync(fd, block)
    fs.writeSync(fd, '"}\n{"y":2}\n')
    fs.closeSync(fd)
    const records: any[] = []
    const malformed: string[] = []
    await new JsonlTailer(file, { onRecord: (obj) => records.push(obj), onMalformed: (raw) => malformed.push(raw) }).poll()
    expect(records).toEqual([{ y: 2 }])
    expect(malformed).toHaveLength(1)
    expect(malformed[0]).toMatch(/^\{"x":"a+… \(a line of more than \d+ bytes; skipped\)$/)
    expect(malformed[0].length).toBeLessThan(700)
  })

  it('keeps an unterminated last line as partial', async () => {
    const { t } = await read('{"a":1}\n{"b":')
    expect(t.partial).toBe('{"b":')
  })
})

describe.skipIf(process.platform === 'win32')('cancelling', () => {
  /** A stand-in THOR: "fast" finishes cleanly at once but leaves a helper that holds its output open; anything else runs for a while. */
  function scanner() {
    const dir = tmp()
    const script = path.join(dir, 'scanner.cjs')
    fs.writeFileSync(script, `const fs = require('node:fs'); const path = require('node:path'); const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('THOR 11.0.0-fake'); process.exit(0) }
const json = args[args.indexOf('--json') + 1];
const name = path.basename(path.dirname(json));
if (name === 'fast') {
  fs.writeFileSync(json, JSON.stringify({ type: 'THOR message', meta: { level: 'Info', module: 'Report' }, message: 'Thor Scan finished' }) + '\\n');
  require('node:child_process').spawn('sleep', ['6'], { stdio: 'inherit' });
  setTimeout(() => process.exit(0), 50);
} else { setTimeout(() => process.exit(0), name === 'slow' ? 3000 : 300) }`)
    for (const binary of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(dir, binary), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o755 })
    const settings: Settings = { thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 1, auditTrail: false }
    const manager = new RunManager(() => settings, { command: false, sampler: async () => new Map() })
    const config = (id: string, mode: 'lab' | 'filescan' = 'lab'): RunConfig => ({ id, mode, sourceHostname: 'test', evidenceLabel: 'test', roots: [{ path: dir }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: path.join(dir, id), createdAt: new Date().toISOString() })
    return { manager, config }
  }

  it('keeps a scan that THOR finished by itself Completed when Cancel comes while its end is being read', async () => {
    const { manager, config } = scanner()
    manager.enqueue(config('fast'))
    const child = () => (manager as unknown as { runs: Map<string, { child?: { exitCode: number | null } }> }).runs.get('fast')?.child
    await until(() => child()?.exitCode === 0)
    manager.cancel('fast')
    await until(() => manager.activeCount() === 0)
    expect(manager.get('fast')?.state).toBe('Completed')
  })

  it('starts a scan that waited behind a queued scan that was cancelled', async () => {
    const { manager, config } = scanner()
    manager.enqueue(config('slow'))
    await until(() => manager.get('slow')?.state === 'Running')
    // Without lab mode a scan waits until nothing else runs, and holds up the lab scan behind it.
    manager.enqueue(config('alone', 'filescan'))
    manager.enqueue(config('behind'))
    await delay(100)
    expect(manager.get('behind')?.state).toBe('Queued')
    manager.cancel('alone')
    await until(() => ['Starting', 'Running', 'Finalizing', 'Completed'].includes(manager.get('behind')?.state ?? ''), 2000)
    manager.cancelAll()
    await until(() => manager.activeCount() === 0)
  })
})
