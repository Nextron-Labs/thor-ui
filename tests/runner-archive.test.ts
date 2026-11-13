import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import type { RunConfig, RunState, Settings } from '../src/shared/types'
import { standInThorFromSource } from './helpers/standin-thor'

const temps: string[] = []
afterEach(() => {
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

/** A results folder with one scan in it, as an earlier session of the app left it. */
function results(state: RunState = 'Completed') {
  const resultsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-archive-'))
  temps.push(resultsDir)
  const outputDir = path.join(resultsDir, 'WKS_20261023094351_abc123')
  fs.mkdirSync(outputDir)
  const config: RunConfig = { id: 'abc123', sourceHostname: 'WKS', evidenceLabel: 'WKS', roots: [{ path: '/evidence' }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir, createdAt: '2026-10-23T09:43:51Z' }
  fs.writeFileSync(path.join(outputDir, 'run.json'), JSON.stringify({ config, state, startedAt: config.createdAt, endedAt: config.createdAt, partial: false, progress: { stale: true } }))
  fs.writeFileSync(path.join(outputDir, 'thor.jsonl'), JSON.stringify({ type: 'THOR assessment', meta: { level: 'Alert', module: 'Filescan' }, subject: { path: '/evidence/a' }, reasons: [] }) + '\n')
  const settings: Settings = { thorDir: '', resultsDir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }
  return { resultsDir, outputDir, settings, manager: new RunManager(() => settings) }
}

describe('archiving a scan', () => {
  it('marks it in run.json, so it is still archived after a restart, and takes the mark off again', async () => {
    const { outputDir, settings, manager } = results()
    await manager.restore([outputDir])
    const updates: unknown[] = []
    manager.on('update', (s) => updates.push(s))
    expect(manager.archive('abc123', true)).toEqual({ ok: true })
    expect(manager.get('abc123')?.archivedAt).toBeTruthy()
    expect(updates).toHaveLength(1)
    const again = new RunManager(() => settings)
    await again.restore([outputDir])
    expect(again.get('abc123')).toMatchObject({ archivedAt: expect.any(String), counts: { Alert: 1 } })
    expect(again.archive('abc123', false)).toEqual({ ok: true })
    expect(JSON.parse(fs.readFileSync(path.join(outputDir, 'run.json'), 'utf8')).archivedAt).toBeUndefined()
  })

  it('says so when the mark cannot be written, and leaves the scan as it was', async () => {
    const { outputDir, manager } = results()
    await manager.restore([outputDir])
    fs.rmSync(outputDir, { recursive: true })
    const r = manager.archive('abc123', true)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/run\.json could not be written/)
    expect(manager.get('abc123')?.archivedAt).toBeUndefined()
  })

  it('refuses a scan it does not know', () => {
    expect(results().manager.archive('nope', true).ok).toBe(false)
  })
})

describe('deleting a scan', () => {
  it('names the folder of a scan that has ended, and how much is in it', async () => {
    const { outputDir, manager } = results('Cancelled')
    await manager.restore([outputDir])
    expect(manager.removableFolder('abc123')).toEqual({ dir: outputDir })
    const bytes = fs.readdirSync(outputDir).reduce((sum, f) => sum + fs.statSync(path.join(outputDir, f)).size, 0)
    // Measured when the scan was restored (run.json was rewritten then), for the Size column, and again on request.
    expect(manager.get('abc123')?.diskBytes).toBeGreaterThan(0)
    expect(await manager.folderBytes('abc123')).toBe(bytes)
  })

  it('never follows a manifest to a folder that is not this scan’s own', async () => {
    const { resultsDir, outputDir, manager } = results()
    await manager.restore([outputDir])
    // Another scan's results in the folder: the run.json there names another id.
    const m = JSON.parse(fs.readFileSync(path.join(outputDir, 'run.json'), 'utf8'))
    fs.writeFileSync(path.join(outputDir, 'run.json'), JSON.stringify({ ...m, config: { ...m.config, id: 'other' } }))
    expect(manager.removableFolder('abc123')).toEqual({ error: expect.stringMatching(/another scan/) })
    // A manifest that points at the results folder itself (restored from there, or edited by hand).
    fs.writeFileSync(path.join(resultsDir, 'run.json'), JSON.stringify({ ...m, config: { ...m.config, outputDir: resultsDir } }))
    const top = new RunManager(() => ({ thorDir: '', resultsDir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }))
    await top.restore([resultsDir])
    expect(top.removableFolder('abc123')).toEqual({ error: expect.stringMatching(/not the folder of one scan/) })
    // No run.json at all.
    fs.rmSync(path.join(outputDir, 'run.json'))
    expect(manager.removableFolder('abc123')).toEqual({ error: expect.stringMatching(/could not be checked/) })
  })

  it('deletes the folder for good and drops the scan', async () => {
    const { outputDir, manager } = results()
    await manager.restore([outputDir])
    fs.mkdirSync(path.join(outputDir, 'sub'))
    fs.writeFileSync(path.join(outputDir, 'sub', 'f'), 'x')
    expect(await manager.remove('abc123')).toEqual({ ok: true })
    expect(fs.existsSync(outputDir)).toBe(false)
    expect(manager.get('abc123')).toBeUndefined()
    expect(await manager.remove('abc123')).toEqual({ ok: false, error: 'This scan is not available.' })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a deletion that stops half way keeps run.json, so the scan stays listed and a second try finishes it', async () => {
    const { outputDir, manager } = results()
    await manager.restore([outputDir])
    const locked = path.join(outputDir, 'locked')
    fs.mkdirSync(locked)
    fs.writeFileSync(path.join(locked, 'f'), 'x')
    fs.chmodSync(locked, 0o500) // its file cannot be removed
    try {
      const r = await manager.remove('abc123')
      expect(r.ok).toBe(false)
      expect(r.error).toMatch(/could not be deleted completely.*try again/)
      expect(fs.existsSync(path.join(outputDir, 'run.json'))).toBe(true)
      expect(manager.get('abc123')).toBeDefined()
    } finally {
      fs.chmodSync(locked, 0o700)
    }
    expect(await manager.remove('abc123')).toEqual({ ok: true })
    expect(fs.existsSync(outputDir)).toBe(false)
  })

  it('reports a folder that is already gone, so the scan can just leave the list', async () => {
    const { outputDir, manager } = results()
    await manager.restore([outputDir])
    fs.rmSync(outputDir, { recursive: true })
    expect(manager.removableFolder('abc123')).toEqual({ dir: outputDir, gone: true })
    manager.forget('abc123')
    expect(manager.list()).toEqual([])
    expect(manager.get('abc123')).toBeUndefined()
  })
})

// SIMULATED scanner (posix only): a script that answers --version and otherwise waits, so a scan stays queued or running for the test.
describe('a scan that has not ended', () => {
  it('can be neither archived nor deleted', async () => {
    const thorDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-archive-bin-'))
    temps.push(thorDir)
    // A THOR that answers its version and otherwise takes three seconds.
    standInThorFromSource(thorDir, "if (process.argv.includes('--version')) { console.log('THOR 11.0.0-fake'); process.exit(0) }\nsetTimeout(() => {}, 3000)\n")
    const settings: Settings = { thorDir, resultsDir: thorDir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }
    const manager = new RunManager(() => settings, { command: false })
    const cfg = (id: string): RunConfig => ({ id, sourceHostname: 'H', evidenceLabel: 'H', roots: [{ path: thorDir }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: path.join(thorDir, id), createdAt: new Date().toISOString() })
    manager.enqueue(cfg('first'))
    manager.enqueue(cfg('second'))
    expect(manager.get('first')?.state).toBe('Starting')
    expect(manager.get('second')?.state).toBe('Queued')
    for (const id of ['first', 'second']) {
      expect(manager.archive(id, true)).toEqual({ ok: false, error: expect.stringMatching(/has ended/) })
      expect(manager.removableFolder(id)).toEqual({ error: expect.stringMatching(/Cancel it first/) })
    }
    manager.cancelAll()
    const t = Date.now()
    while (manager.activeCount() > 0 && Date.now() - t < 20_000) await new Promise((r) => setTimeout(r, 100))
    expect(manager.activeCount()).toBe(0)
  }, 30_000)
})
