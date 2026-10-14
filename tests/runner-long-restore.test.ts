import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import type { RunConfig, RunSummary, Settings } from '../src/shared/types'

describe('restoring long scans', () => {
  it('restores findings and the peak from hundreds of thousands of samples', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-long-restore-'))
    const settings: Settings = { thorDir: '', resultsDir: dir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }
    const config: RunConfig = { id: 'long', sourceHostname: 'test', evidenceLabel: 'test', roots: [{ path: '/evidence' }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: dir, createdAt: new Date().toISOString() }
    const summary: RunSummary = { config, state: 'Running', startedAt: config.createdAt, counts: { Alert: 0, Warning: 0, Notice: 0 }, issueCount: 0, issueErrors: 0, infoAssessments: 0, partial: false, progress: { stale: false }, jsonPath: path.join(dir, 'thor.jsonl'), resources: { control: 'none', peakMemoryMiB: 100 } }
    try {
      fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(summary))
      fs.writeFileSync(summary.jsonPath, JSON.stringify({ type: 'THOR assessment', meta: { level: 'Alert', module: 'Filescan' }, subject: { path: '/evidence/finding' }, reasons: [] }) + '\n')
      const samples = Array.from({ length: 200_000 }, (_, i) => JSON.stringify({ t: i * 3000, m: i === 150_000 ? 4096 : 1 }))
      fs.writeFileSync(path.join(dir, 'usage.jsonl'), samples.join('\n') + '\n')
      const manager = new RunManager(() => settings)
      await manager.restore([dir])
      expect(manager.get('long')).toMatchObject({ state: 'Interrupted', partial: true, counts: { Alert: 1 }, resources: { peakMemoryMiB: 4096 } })
      expect(manager.findings('long', { offset: 0, limit: 10 }).rows[0].path).toBe('/evidence/finding')
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')).state).toBe('Interrupted')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps an already recorded peak when only newer lower samples remain on disk', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-peak-restore-'))
    const config: RunConfig = { id: 'peak', sourceHostname: 'test', evidenceLabel: 'test', roots: [], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: dir, createdAt: new Date().toISOString() }
    try {
      fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ config, state: 'Running', resources: { control: 'none', peakMemoryMiB: 4096 } }))
      fs.writeFileSync(path.join(dir, 'usage.jsonl'), '{"t":1,"m":100}\n')
      const manager = new RunManager(() => ({ thorDir: '', resultsDir: dir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }))
      await manager.restore([dir])
      expect(manager.get('peak')?.resources?.peakMemoryMiB).toBe(4096)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
