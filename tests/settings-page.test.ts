import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import { normaliseSettings } from '../src/main/settingsFile'
import { cpuFloor, MAX_CONCURRENT_SCANS } from '../src/shared/resources'
import type { RunConfig, Settings } from '../src/shared/types'

// Audit 2026-11-12, wave 4.2: another results folder is listed at once (M-14), THOR's CPU floor (L-48), a bound on scans at a time (L-69).

const temps: string[] = []
afterEach(() => {
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-settings-'))
  temps.push(d)
  return d
}

/** A results folder with ended scans in it, as an earlier session left them. */
function resultsFolder(hosts: string[]) {
  const dir = tmp()
  const dirs = hosts.map((host, i) => {
    const out = path.join(dir, `${host}_2026111401000${i}_${host.toLowerCase()}${i}`)
    fs.mkdirSync(out)
    const config: RunConfig = { id: `${host.toLowerCase()}${i}`, sourceHostname: host, evidenceLabel: host, roots: [{ path: '/evidence' }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: out, createdAt: `2026-11-14T01:00:0${i}Z` }
    fs.writeFileSync(path.join(out, 'run.json'), JSON.stringify({ config, state: 'Completed', startedAt: config.createdAt, endedAt: config.createdAt, partial: false, progress: { stale: true }, counts: { Alert: 0, Warning: 0, Notice: 0 } }))
    fs.writeFileSync(path.join(out, 'thor.jsonl'), '')
    return out
  })
  return { dir, dirs }
}

describe('another results folder (M-14)', () => {
  it('lists the scans of the new folder instead of the old one, without a restart', async () => {
    const a = resultsFolder(['WKS-A1', 'WKS-A2'])
    const b = resultsFolder(['WKS-B1'])
    fs.mkdirSync(path.join(a.dir, 'broken'))
    fs.writeFileSync(path.join(a.dir, 'broken', 'run.json'), '{ not json')
    const settings: Settings = { thorDir: '', resultsDir: a.dir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }
    const runs = new RunManager(() => settings)
    await runs.restore([...a.dirs, path.join(a.dir, 'broken')])
    expect(runs.list().map((r) => r.config.sourceHostname).sort()).toEqual(['WKS-A1', 'WKS-A2'])
    expect(runs.unreadable()).toHaveLength(1)
    expect(runs.busyCount()).toBe(0)
    settings.resultsDir = b.dir
    await runs.reload(b.dirs)
    expect(runs.list().map((r) => r.config.sourceHostname)).toEqual(['WKS-B1'])
    // What could not be read in the old folder is not said about the new one.
    expect(runs.unreadable()).toEqual([])
    // The old folder's scans are untouched on disk and come back when it is chosen again.
    settings.resultsDir = a.dir
    await runs.reload(a.dirs)
    expect(runs.list().map((r) => r.config.sourceHostname).sort()).toEqual(['WKS-A1', 'WKS-A2'])
  })
})

describe('the CPU floor of THOR (L-48)', () => {
  it('says when THOR is held to more than the budget, and to how much', () => {
    expect(cpuFloor(4, 64)).toEqual({ limit: 15, cores: 9.6 })
    expect(cpuFloor(1, 8)).toEqual({ limit: 15, cores: 1.2 })
    expect(cpuFloor(2, 8)).toBeUndefined()
    expect(cpuFloor(8, 8)).toBeUndefined()
    expect(cpuFloor(1, 4)).toBeUndefined()
  })
})

describe('scans at a time (L-69)', () => {
  it('more than the bound in settings.json is brought down to it, not dropped', () => {
    const defaults: Settings = { thorDir: '', resultsDir: '/r', maxConcurrent: 2, threadBudget: 4, auditTrail: false }
    const { settings, replaced } = normaliseSettings({ ...defaults, maxConcurrent: 500 }, defaults, 8)
    expect(settings.maxConcurrent).toBe(MAX_CONCURRENT_SCANS)
    expect(replaced).toEqual([])
  })
})
