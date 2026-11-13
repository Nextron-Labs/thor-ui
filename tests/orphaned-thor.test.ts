import { afterEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { RunManager } from '../src/main/runner'
import { commandLine, logArgOf, processExists, thorStillRuns } from '../src/main/thorProcess'
import type { RunConfig, Settings } from '../src/shared/types'

const temps: string[] = []
const children: ChildProcess[] = []
afterEach(() => {
  for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL')
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const until = async (f: () => boolean, ms = 8000) => {
  const deadline = Date.now() + ms
  while (!f()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await delay(20)
  }
}

/**
 * The state THOR UI leaves behind when it is killed while a scan runs: a record that says Running, with THOR's process id and arguments,
 * and THOR still running. The stand-in writes a finding at once, a second one after `secondMs`, then its completion message, and ends.
 */
function crashedWhileScanning(opts: { secondMs?: number; endMs?: number } = {}) {
  const resultsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-orphan-'))
  temps.push(resultsDir)
  const outputDir = path.join(resultsDir, 'WKS_20261112230000_abc123')
  fs.mkdirSync(outputDir)
  const jsonl = path.join(outputDir, 'thor.jsonl')
  const script = path.join(resultsDir, 'thor.cjs')
  fs.writeFileSync(
    script,
    `const fs = require('node:fs'); const args = process.argv.slice(2); const json = args[args.indexOf('--json') + 1];
const rec = (o) => fs.appendFileSync(json, JSON.stringify(o) + '\\n');
const finding = (p) => ({ type: 'THOR assessment', meta: { level: 'Alert', module: 'Filescan' }, subject: { type: 'file', path: p }, reasons: [] });
process.on('SIGINT', () => { rec({ type: 'THOR message', meta: { level: 'Warning', module: 'SignalHandler' }, message: 'Received SIGINT' }); process.exit(130) });
rec(finding('/evidence/first'));
setTimeout(() => rec(finding('/evidence/second')), ${opts.secondMs ?? 300});
setTimeout(() => { rec({ type: 'THOR message', meta: { level: 'Info', module: 'Report' }, message: 'Thor Scan finished' }); process.exit(0) }, ${opts.endMs ?? 60000});`
  )
  const args = ['--lab', '--json', jsonl, '--html', path.join(outputDir, 'thor.html')]
  const thor = spawn(process.execPath, [script, ...args], { stdio: 'ignore', detached: true })
  children.push(thor)
  const config: RunConfig = { id: 'abc123', sourceHostname: 'WKS', evidenceLabel: 'WKS', roots: [{ path: '/evidence' }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir, createdAt: '2026-11-12T23:00:00Z' }
  const record = { config, state: 'Running', startedAt: config.createdAt, partial: false, progress: { stale: false }, counts: { Alert: 1, Warning: 0, Notice: 0 }, thorPid: thor.pid, launch: { binary: process.execPath, args: [script, ...args], cwd: resultsDir } }
  fs.writeFileSync(path.join(outputDir, 'run.json'), JSON.stringify(record, null, 2))
  const settings: Settings = { thorDir: '', resultsDir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }
  return { thor, outputDir, jsonl, manifest: path.join(outputDir, 'run.json'), manager: new RunManager(() => settings, { followMs: 100, followGraceMs: 0, command: false }) }
}

describe('finding THOR again', () => {
  it('knows a process by the log on its command line, not by its id alone', async () => {
    expect(processExists(process.pid)).toBe(true)
    expect(processExists(2 ** 22 + 12345)).toBe(false)
    expect(await commandLine(process.pid)).toBeTruthy()
    // This test process exists, but it is not THOR scanning into that folder (a reused process id).
    expect(await thorStillRuns(process.pid, '/results/WKS_1_abc/thor.jsonl')).toBe(false)
    expect(logArgOf(['--lab', '--json', '/r/thor.jsonl'])).toBe('/r/thor.jsonl')
  })
})

describe('a scan whose THOR kept running after THOR UI closed', () => {
  it('is followed instead of being called interrupted: it stays Running, findings keep arriving, it cannot be deleted, and its end is recorded', async () => {
    const { thor, outputDir, manifest, manager } = crashedWhileScanning({ secondMs: 400, endMs: 900 })
    await until(() => fs.existsSync(path.join(outputDir, 'thor.jsonl')))
    const before = fs.readFileSync(manifest, 'utf8')
    await manager.restore([outputDir])
    expect(manager.get('abc123')).toMatchObject({ state: 'Running', detached: true })
    expect(fs.readFileSync(manifest, 'utf8')).toBe(before)
    expect(manager.activeCount()).toBe(1)
    expect((await manager.remove('abc123')).ok).toBe(false)
    expect(manager.archive('abc123', true).ok).toBe(false)
    await until(() => manager.get('abc123')?.counts.Alert === 2)
    await until(() => thor.exitCode !== null)
    await until(() => manager.get('abc123')?.state === 'Completed')
    expect(manager.get('abc123')).toMatchObject({ detached: undefined, partial: false, counts: { Alert: 2 } })
    const m = JSON.parse(fs.readFileSync(manifest, 'utf8'))
    expect(m.state).toBe('Completed')
    expect(m.detached).toBeUndefined()
  })

  it('stops THOR on Cancel and records the scan as Cancelled', async () => {
    const { thor, outputDir, manager } = crashedWhileScanning()
    await until(() => fs.existsSync(path.join(outputDir, 'thor.jsonl')))
    await manager.restore([outputDir])
    manager.cancel('abc123')
    expect(manager.get('abc123')?.state).toBe('Cancelling')
    await until(() => thor.exitCode !== null || thor.signalCode !== null, 30000)
    await until(() => manager.get('abc123')?.state === 'Cancelled', 30000)
    expect(manager.get('abc123')?.partial).toBe(true)
  })

  it('takes over the end that the window which started the scan recorded, instead of writing over it', async () => {
    const { thor, outputDir, manifest, manager } = crashedWhileScanning({ endMs: 1500 })
    await until(() => fs.existsSync(path.join(outputDir, 'thor.jsonl')))
    await manager.restore([outputDir])
    expect(manager.get('abc123')?.detached).toBe(true)
    // The other window has recorded the end by the time this one notices that THOR has gone (it is read only then).
    const m = JSON.parse(fs.readFileSync(manifest, 'utf8'))
    fs.writeFileSync(manifest, JSON.stringify({ ...m, state: 'Completed with issues', exitCode: 0, endedAt: '2026-11-12T23:01:00Z', extraIssues: [{ origin: 'process', level: 'Warning', message: 'from the other window', time: 't', seq: 0 }] }))
    await until(() => thor.exitCode !== null)
    await until(() => manager.get('abc123')?.state === 'Completed with issues')
    expect(manager.get('abc123')).toMatchObject({ exitCode: 0, endedAt: '2026-11-12T23:01:00Z' })
    expect(manager.issues('abc123').map((i) => i.message)).toContain('from the other window')
  })

  it('still calls the scan interrupted when THOR is gone', async () => {
    const { thor, outputDir, manifest, manager } = crashedWhileScanning()
    await until(() => fs.existsSync(path.join(outputDir, 'thor.jsonl')))
    thor.kill('SIGKILL')
    await until(() => thor.signalCode !== null || thor.exitCode !== null)
    await manager.restore([outputDir])
    expect(manager.get('abc123')).toMatchObject({ state: 'Interrupted', partial: true })
    expect(manager.get('abc123')?.detached).toBeUndefined()
    expect(JSON.parse(fs.readFileSync(manifest, 'utf8')).state).toBe('Interrupted')
  })
})
