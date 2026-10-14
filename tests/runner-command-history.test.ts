import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import { formatCommand } from '../src/main/args'
import { findBinary } from '../src/main/thor'
import type { RunConfig, Settings } from '../src/shared/types'

const until = async (f: () => boolean) => {
  const deadline = Date.now() + 4000
  while (!f()) {
    if (Date.now() > deadline) throw new Error('scan did not finish')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

describe.skipIf(process.platform === 'win32')('historical commands', () => {
  it('persists the actual invocation and keeps it after settings and output locations change', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-command-history-'))
    const scanner = path.join(dir, 'THOR')
    fs.mkdirSync(scanner)
    const script = path.join(scanner, 'scanner.cjs')
    fs.writeFileSync(script, `const fs = require('node:fs'); const path = require('node:path'); const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('THOR 11.0.0-fake'); process.exit(0) }
const json = args[args.indexOf('--json') + 1];
fs.writeFileSync(path.join(path.dirname(json), 'invocation.json'), JSON.stringify({ args, cwd: process.cwd() }));
fs.writeFileSync(json, JSON.stringify({ type: 'THOR message', meta: { level: 'Info', module: 'Report' }, message: 'Thor Scan finished' }) + '\\n');`)
    for (const binary of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(scanner, binary), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o755 })
    const settings: Settings = { thorDir: scanner, resultsDir: dir, maxConcurrent: 1, threadBudget: 1, auditTrail: false }
    const manager = new RunManager(() => settings, { command: false, sampler: async () => new Map() })
    const config: RunConfig = { id: 'history', sourceHostname: 'test', evidenceLabel: 'test', roots: [{ path: dir }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: path.join(dir, 'original results'), createdAt: new Date().toISOString() }
    try {
      manager.enqueue(config)
      await until(() => manager.get(config.id)?.state === 'Completed')
      const invocation = JSON.parse(fs.readFileSync(path.join(config.outputDir, 'invocation.json'), 'utf8'))
      const launch = manager.get(config.id)!.launch!
      expect(launch).toMatchObject({ binary: findBinary(scanner), args: invocation.args, cwd: scanner })
      expect(fs.realpathSync(launch.cwd!)).toBe(invocation.cwd)
      const command = formatCommand(launch.binary!, invocation.args)
      expect(manager.command(config.id)).toBe(command)
      settings.thorDir = path.join(dir, 'different THOR')
      expect(manager.command(config.id)).toBe(command)

      const moved = path.join(dir, 'moved results')
      fs.renameSync(config.outputDir, moved)
      fs.rmSync(scanner, { recursive: true, force: true })
      const restored = new RunManager(() => settings)
      await restored.restore([moved])
      expect(restored.get(config.id)?.config.outputDir).toBe(moved)
      expect(restored.command(config.id)).toBe(command)
      expect(restored.get(config.id)?.launch).toEqual(launch)
      const manifest = JSON.parse(fs.readFileSync(path.join(moved, 'run.json'), 'utf8'))
      expect(manifest.launch).toEqual(launch)

      // Older manifests remain readable, but their unknown executable is shown as a placeholder.
      delete manifest.launch.binary
      delete manifest.launch.args
      delete manifest.launch.cwd
      fs.writeFileSync(path.join(moved, 'run.json'), JSON.stringify(manifest))
      const legacy = new RunManager(() => settings)
      await legacy.restore([moved])
      expect(legacy.command(config.id)).toMatch(/^thor /)
    } finally {
      manager.cancelAll()
      await until(() => manager.activeCount() === 0)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
