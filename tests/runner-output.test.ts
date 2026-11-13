import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'
import { RunManager } from '../src/main/runner'
import type { RunConfig, Settings } from '../src/shared/types'
import { standInThor } from './helpers/standin-thor'

const dirs: string[] = []
const managers: RunManager[] = []
// Generous: several megabytes go through the pipes of a stand-in started by node, which takes longer on a busy Windows runner.
const until = async (f: () => boolean) => {
  const deadline = Date.now() + 15000
  while (!f()) {
    if (Date.now() > deadline) throw new Error('scan did not finish')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-output-test-'))
  dirs.push(dir)
  // Simulated scanner: several megabytes on both pipes exceed their buffers if either stops being drained.
  const script = path.join(dir, 'scanner.cjs')
  fs.writeFileSync(script, `const fs = require('node:fs'); const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('THOR 11.0.0-fake'); process.exit(0) }
const json = args[args.indexOf('--json') + 1];
const chunk = Buffer.alloc(65536, 'x'); let left = 32;
function write() {
  if (!left--) {
    fs.writeFileSync(json, JSON.stringify({ type: 'THOR message', meta: { level: 'Info', module: 'Report' }, message: 'Thor Scan finished' }) + '\\n');
    return;
  }
  process.stdout.write(chunk, () => process.stderr.write(chunk, write));
}
write();`)
  standInThor(dir, script)
  const settings: Settings = { thorDir: dir, resultsDir: dir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }
  const manager = new RunManager(() => settings, { command: false, sampler: async () => new Map() })
  managers.push(manager)
  const config = (id: string): RunConfig => ({ id, sourceHostname: 'test', evidenceLabel: 'test', roots: [{ path: dir }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: path.join(dir, id), createdAt: new Date().toISOString() })
  return { dir, manager, config }
}

afterEach(async () => {
  vi.restoreAllMocks()
  for (const manager of managers.splice(0)) {
    manager.cancelAll()
    await until(() => manager.activeCount() === 0)
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('process output failures', () => {
  it('records an open failure, drains both pipes and releases the queue slot', async () => {
    const { dir, manager, config } = fixture()
    fs.mkdirSync(path.join(dir, 'bad', 'process-output.txt'), { recursive: true })
    manager.enqueue(config('bad'))
    manager.enqueue(config('next'))
    await until(() => manager.get('next')?.state === 'Completed')
    expect(manager.get('bad')?.state).toBe('Completed with issues')
    expect(manager.issues('bad')).toEqual([expect.objectContaining({ origin: 'launcher', level: 'Error', message: expect.stringContaining('Could not save THOR') })])
    const restored = new RunManager(() => ({ thorDir: dir, resultsDir: dir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }))
    await restored.restore([path.join(dir, 'bad')])
    expect(restored.issues('bad')).toHaveLength(1)
  })

  it('keeps draining after a write stream fails during a scan', async () => {
    const { manager, config } = fixture()
    const create = fs.createWriteStream
    vi.spyOn(fs, 'createWriteStream').mockImplementation((...args) => {
      const stream = create(...args)
      if (String(args[0]).endsWith('process-output.txt')) {
        stream.once('open', () => stream.destroy(Object.assign(new Error('disk full'), { code: 'ENOSPC' })))
      }
      return stream
    })
    manager.enqueue(config('midway'))
    await until(() => manager.activeCount() === 0)
    expect(manager.get('midway')?.state).toBe('Completed with issues')
    expect(manager.issues('midway')[0].message).toContain('disk full')
  })

  it('persists an output error that arrives while final writes are being flushed', async () => {
    const { dir, manager, config } = fixture()
    const create = fs.createWriteStream
    vi.spyOn(fs, 'createWriteStream').mockImplementation((...args) => {
      if (!String(args[0]).endsWith('process-output.txt')) return create(...args)
      return new Writable({
        write(_chunk, _encoding, callback) { callback() },
        final(callback) { setTimeout(() => callback(new Error('final flush failed')), 200) }
      }) as fs.WriteStream
    })
    manager.enqueue(config('flush'))
    // Completed, and Completed with issues once the late flush error has arrived (the first can be too short to be seen).
    await until(() => manager.get('flush')?.state === 'Completed with issues')
    const restored = new RunManager(() => ({ thorDir: dir, resultsDir: dir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }))
    await restored.restore([path.join(dir, 'flush')])
    expect(restored.get('flush')?.state).toBe('Completed with issues')
    expect(restored.issues('flush')[0].message).toContain('final flush failed')
  })
})
