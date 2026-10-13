import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import type { RunConfig, Settings } from '../src/shared/types'

// SIMULATED scanner (tests/helpers/fake-thor.cjs, POSIX only) standing for the FIRST version of the command channel, which the
// application recognises by the variable names inside the executable (here: a marker comment in the wrapper script): THOR dials in
// to a socket the application listens on. The second version is covered by runner-command.test.ts, whose wrappers carry no marker.
const FAKE = path.join(__dirname, 'helpers', 'fake-thor.cjs')

const managers: RunManager[] = []
function setup(over: Partial<Settings> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-thor-listen-'))
  for (const name of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n# ENVPASS_KEY ENVPASS_CERT: the first version of the command channel\nexec node ${JSON.stringify(FAKE)} "$@"\n`, { mode: 0o755 })
  const settings: Settings = { thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4, auditTrail: false, ...over }
  const mgr = new RunManager(() => settings, { cores: 8 })
  managers.push(mgr)
  return { dir, mgr, settings }
}
const cfg = (dir: string, id: string, threads = 4): RunConfig => ({
  id, evidenceLabel: 'H', sourceHostname: 'HOST', roots: [{ path: dir }], mappings: [], targetOs: 'auto', threads,
  excludePaths: [], auditTrail: false, outputDir: path.join(dir, id), createdAt: new Date().toISOString()
})
const until = async (f: () => boolean, ms = 10000) => {
  const t = Date.now()
  while (!f()) {
    if (Date.now() - t > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 40))
  }
}
const calls = (dir: string, id: string) => {
  try {
    return fs.readFileSync(path.join(dir, id, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { method: string; limit?: number })
  } catch {
    return []
  }
}
const argsOf = (dir: string, id: string): string[] => JSON.parse(fs.readFileSync(path.join(dir, id, 'args.json'), 'utf8'))
const after = (a: string[], flag: string) => a[a.indexOf(flag) + 1]

afterEach(async () => {
  for (const m of managers.splice(0)) {
    m.cancelAll()
    await until(() => m.activeCount() === 0, 8000).catch(() => undefined)
  }
  delete process.env.FAKE_MS
  delete process.env.FAKE_TASKS
})

describe.skipIf(process.platform === 'win32')('RunManager with the first version of the command channel (simulated scanner)', () => {
  it('listens on the socket itself, which THOR dials, and sets the CPU limit over it', async () => {
    process.env.FAKE_MS = '4000'
    const { dir, mgr } = setup({ threadBudget: 4 })
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => fs.existsSync(path.join(dir, 'a', 'args.json')))
    const pipe = after(argsOf(dir, 'a'), '--command-pipe')
    // the application owns the socket in this version: it exists before THOR has connected
    expect(fs.existsSync(pipe)).toBe(true)
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    await until(() => calls(dir, 'a').some((c) => c.method === 'SetCPULimit'))
    expect(calls(dir, 'a').filter((c) => c.method === 'SetCPULimit')).toEqual([{ method: 'SetCPULimit', limit: 50 }])
  })

  it('applies a changed budget to the running scan', async () => {
    process.env.FAKE_MS = '5000'
    const { dir, mgr, settings } = setup({ threadBudget: 8 })
    mgr.enqueue(cfg(dir, 'a', 8))
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    settings.threadBudget = 2
    mgr.applyBudget()
    await until(() => mgr.get('a')!.resources?.cpuLimit === 25)
    expect(calls(dir, 'a').filter((c) => c.method === 'SetCPULimit').map((c) => c.limit)).toEqual([100, 25])
  })

  it('skips an element a worker is on', async () => {
    process.env.FAKE_MS = '6000'
    process.env.FAKE_TASKS = JSON.stringify([[{ id: 'task-1', start: Math.floor(Date.now() / 1000), element: { type: 'file', path: '/ev/stuck.bin', size: 10 } }]])
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    const w = await mgr.workers('a')
    expect(w?.source).toBe('command')
    expect(w?.canSkip).toBe(true)
    const r = await mgr.skipElement('a', 'task-1')
    expect(r.ok).toBe(true)
    expect(calls(dir, 'a').some((c) => c.method === 'CancelTask')).toBe(true)
  })
})
