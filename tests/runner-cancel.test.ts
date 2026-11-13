import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { RunManager } from '../src/main/runner'
import type { RunConfig, Settings } from '../src/shared/types'

const until = async (f: () => boolean) => {
  const deadline = Date.now() + 4000
  while (!f()) {
    if (Date.now() > deadline) throw new Error('scan did not finish')
    await delay(20)
  }
}

// A scanner that ignores SIGINT and SIGTERM: Windows has no such signals for a child process (cancel ends it at once there).
describe.skipIf(process.platform === 'win32')('unresponsive cancellation', () => {
  it('force-stops a scanner ignoring both signals, keeps findings and starts the queued scan', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-cancel-test-'))
    const script = path.join(dir, 'scanner.cjs')
    fs.writeFileSync(script, `const fs = require('node:fs'); const path = require('node:path'); const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('THOR 11.0.0-fake'); process.exit(0) }
const json = args[args.indexOf('--json') + 1];
if (path.basename(path.dirname(json)) === 'next') {
  fs.writeFileSync(json, JSON.stringify({ type: 'THOR message', meta: { level: 'Info', module: 'Report' }, message: 'Thor Scan finished' }) + '\\n');
} else {
  process.on('SIGINT', () => {}); process.on('SIGTERM', () => {});
  fs.writeFileSync(json, JSON.stringify({ type: 'THOR assessment', meta: { level: 'Alert', module: 'Filescan' }, subject: { path: '/evidence/file' }, reasons: [] }) + '\\n');
  setInterval(() => {}, 1000);
}`)
    for (const binary of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(dir, binary), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o755 })
    const settings: Settings = { thorDir: dir, resultsDir: dir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }
    const manager = new RunManager(() => settings, { command: false, sampler: async () => new Map() })
    const config = (id: string): RunConfig => ({ id, sourceHostname: 'test', evidenceLabel: 'test', roots: [{ path: dir }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: path.join(dir, id), createdAt: new Date().toISOString() })
    try {
      manager.enqueue(config('stuck'))
      manager.enqueue(config('next'))
      await until(() => manager.get('stuck')?.counts.Alert === 1)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      manager.cancel('stuck')
      await vi.advanceTimersByTimeAsync(15_000)
      expect(manager.get('stuck')?.state).toBe('Cancelling')
      await vi.advanceTimersByTimeAsync(5000)
      await until(() => manager.activeCount() === 0)
      expect(manager.get('stuck')).toMatchObject({ state: 'Cancelled', signal: 'SIGKILL', partial: true, counts: { Alert: 1 } })
      expect(manager.issues('stuck')).toEqual([expect.objectContaining({ origin: 'process', message: expect.stringContaining('force-terminated') })])
      expect(manager.get('next')?.state).toBe('Completed')
      const restored = new RunManager(() => settings)
      await restored.restore([path.join(dir, 'stuck')])
      expect(restored.issues('stuck')[0].message).toContain('force-terminated')
    } finally {
      vi.useRealTimers()
      // Cleanup must also work if the regression fails before escalation.
      const pid = (manager as unknown as { runs: Map<string, { child?: { pid?: number } }> }).runs.get('stuck')?.child?.pid
      if (pid) { try { process.kill(pid, 'SIGKILL') } catch { /* already exited */ } }
      manager.cancelAll()
      await until(() => manager.activeCount() === 0)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
