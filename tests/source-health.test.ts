import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { SourceProbe, compareSource, explainSourceError, utilityProbeProcess } from '../src/main/sourceHealth'
import { RunManager } from '../src/main/runner'
import type { RunConfig, SourceHealth } from '../src/shared/types'
import { standInThor } from './helpers/standin-thor'

const until = async (f: () => boolean) => { const start = Date.now(); while (!f()) { if (Date.now() - start > 8000) throw new Error('timeout'); await new Promise(r => setTimeout(r, 25)) } }

it('distinguishes an empty directory, a readable source, a missing source and a replaced directory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-health-'))
  const p = new SourceProbe()
  try {
    const empty = await p.check(dir)
    expect(empty.status).toBe('empty')
    fs.writeFileSync(path.join(dir, 'evidence'), 'sample')
    expect(compareSource(await p.check(dir), empty).status).toBe('available')
    fs.renameSync(dir, dir + '-old')
    const missing = await p.check(dir)
    expect(missing.status).toBe('unavailable')
    expect(missing.detail).toBe('The directory does not exist or is no longer mounted (ENOENT).')
    fs.mkdirSync(dir)
    expect(compareSource(await p.check(dir), empty).status).toBe('changed')
    expect((await p.check(path.join(dir + '-old', 'evidence'))).status).toBe('unavailable')
  } finally { p.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dir + '-old', { recursive: true, force: true }) }
})

it('says in words why a source cannot be read', () => {
  expect(explainSourceError('EACCES')).toBe('THOR UI is not allowed to read this directory (EACCES).')
  expect(explainSourceError('EWHATEVER')).toBe('The directory could not be read (EWHATEVER).')
  expect(explainSourceError('Not a directory')).toBe('Not a directory.')
})

it('times out a blocked helper and shares overlapping checks', async () => {
  const p = new SourceProbe(process.execPath, 100, 'setInterval(() => {}, 1000)')
  try {
    const first = p.check('/blocked')
    expect(p.check('/blocked')).toBe(first)
    expect((await first).status).toBe('timeout')
  } finally { p.close() }
})

it('drains utility-process stdout when exit arrives before the response', async () => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: () => true })
  const probe = new SourceProbe()
  probe.setLauncher(() => utilityProbeProcess(child))
  const result = probe.check('/source')
  child.emit('exit', 0)
  child.stdout.end(JSON.stringify({ status: 'empty' }))
  expect((await result).status).toBe('empty')
})

describe('runner source health (one slow check)', () => {
  it('does not call a source lost when only one check fails while THOR scans', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-run-once-'))
    standInThor(dir, path.resolve('tests/helpers/fake-thor.cjs'))
    let checks = 0
    const check = async (): Promise<SourceHealth> => ({ path: '/evidence', status: ++checks === 2 ? 'timeout' : 'available', checkedAt: new Date().toISOString(), identity: { realPath: '/evidence', device: '1', inode: '2' } })
    const mgr = new RunManager(() => ({ thorDir: dir, resultsDir: dir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }), { command: false, sourceCheck: check, sourceCheckMs: 1 })
    const config: RunConfig = { id: 'once', sourceHostname: 'host', evidenceLabel: 'host', roots: [{ path: '/evidence' }], targetOs: 'auto', threads: 1, mappings: [], excludePaths: [], auditTrail: false, outputDir: path.join(dir, 'out'), createdAt: new Date().toISOString() }
    try {
      mgr.enqueue(config)
      await until(() => (mgr.get('once')?.state ?? '').startsWith('Completed'))
      expect(checks).toBeGreaterThan(2)
      expect(mgr.get('once')?.sourceCoverageUncertain).toBeFalsy()
      expect(mgr.issues('once').filter((i) => i.module === 'Source health')).toEqual([])
    } finally {
      mgr.cancelAll()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('runner source health', () => {
  function setup(check: () => Promise<SourceHealth>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-run-'))
    const fake = path.resolve('tests/helpers/fake-thor.cjs')
    standInThor(dir, fake)
    const mgr = new RunManager(() => ({ thorDir: dir, resultsDir: dir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }), { command: false, sourceCheck: check, sourceCheckMs: 1 })
    const config: RunConfig = { id: 'test', sourceHostname: 'host', evidenceLabel: 'host', roots: [{ path: '/evidence' }], targetOs: 'auto', threads: 1, mappings: [], excludePaths: [], auditTrail: false, outputDir: path.join(dir, 'out'), createdAt: new Date().toISOString() }
    return { dir, mgr, config }
  }
  const sample = (status: SourceHealth['status']): SourceHealth => ({ path: '/evidence', status, checkedAt: new Date().toISOString(), identity: { realPath: '/evidence', device: '1', inode: '2' } })

  it('does not launch THOR if a source disappears while queued', async () => {
    const { dir, mgr, config } = setup(async () => sample('unavailable'))
    try {
      mgr.enqueue(config)
      await until(() => mgr.get('test')?.state === 'Failed')
      expect(fs.existsSync(path.join(config.outputDir, 'args.json'))).toBe(false)
      expect(mgr.get('test')?.sourceCoverageUncertain).toBe(true)
    } finally { mgr.cancelAll(); fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('keeps coverage uncertain after a source recovers and after reopening the run', async () => {
    let checks = 0
    // Lost: two checks in a row fail while THOR scans; the scan runs long enough for later checks to find the source again.
    process.env.FAKE_MS = '3500'
    const { dir, mgr, config } = setup(async () => sample([2, 3].includes(++checks) ? 'unavailable' : 'available'))
    try {
      mgr.enqueue(config)
      await until(() => mgr.get('test')?.state === 'Completed with issues')
      expect(mgr.get('test')).toMatchObject({ partial: true, sourceCoverageUncertain: true })
      expect(mgr.get('test')?.sourceHealth?.[0].status).toBe('available')
      const again = setup(async () => sample('available'))
      await again.mgr.restore([config.outputDir])
      expect(again.mgr.get('test')).toMatchObject({ partial: true, sourceCoverageUncertain: true })
      expect(again.mgr.issues('test').filter(i => i.module === 'Source health')).toHaveLength(2)
      fs.rmSync(again.dir, { recursive: true, force: true })
    } finally { delete process.env.FAKE_MS; mgr.cancelAll(); fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
