import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import type { RunConfig, Settings } from '../src/shared/types'

describe('enqueueing a scan whose results folder cannot be created', () => {
  it('says which folder and where to change it, and registers nothing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-enqueue-'))
    try {
      // A file where the results folder should be: as with a drive that is gone, the scan's folder cannot be created below it.
      const blocker = path.join(dir, 'results')
      fs.writeFileSync(blocker, 'not a folder')
      const settings: Settings = { thorDir: '', resultsDir: blocker, maxConcurrent: 1, threadBudget: 1, auditTrail: false }
      const mgr = new RunManager(() => settings, { command: false })
      const outputDir = path.join(blocker, 'WKS_20261022_abcd')
      const config: RunConfig = { id: 'abcd', evidenceLabel: 'WKS', sourceHostname: 'WKS', roots: [{ path: dir }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir, createdAt: new Date().toISOString() }
      const updates: unknown[] = []
      mgr.on('update', (s) => updates.push(s))
      expect(() => mgr.enqueue(config)).toThrow(/could not be created \(E[A-Z]+\): .*WKS_20261022_abcd\. Check the results folder in Settings\./)
      expect(mgr.get('abcd')).toBeUndefined()
      expect(mgr.list()).toEqual([])
      expect(updates).toEqual([])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
