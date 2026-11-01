import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RunManager } from '../src/main/runner'
import { WorkflowEngine } from '../src/main/workflows/engine'
import { detectShells } from '../src/main/workflows/exec'
import { runManagerScans } from '../src/main/workflows/scans'
import { WorkflowStore } from '../src/main/workflows/store'
import { isTerminal, loopOf } from '../src/shared/workflow/status'
import type { RunConfig, RunSummary, ScanDraft, ScanOrigin, Settings } from '../src/shared/types'
import type { ForEachNode } from '../src/shared/workflow/types'
import { step, subdirectories } from './helpers/workflows'

// SIMULATED scanner (tests/helpers/fake-thor.cjs, POSIX only) behind the REAL scan queue (RunManager): workflow scans wait in the same
// queue as every other scan, keep their origin in run.json and are read only when THOR has finished writing.
const FAKE = path.join(__dirname, 'helpers', 'fake-thor.cjs')
const shells = detectShells()
const cleanups: (() => void)[] = []

function setup(over: Partial<Settings> = {}, cores = 4) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-scans-'))
  const thor = path.join(base, 'thor')
  fs.mkdirSync(thor)
  for (const name of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(thor, name), `#!/bin/sh\nexec node ${JSON.stringify(FAKE)} "$@"\n`, { mode: 0o755 })
  const results = path.join(base, 'results')
  fs.mkdirSync(results)
  const settings: Settings = { thorDir: thor, resultsDir: results, maxConcurrent: 1, threadBudget: 2, auditTrail: false, ...over }
  const runs = new RunManager(() => settings, { cores, command: false, sourceCheck: async (p) => ({ path: p, status: 'available', checkedAt: new Date().toISOString() }) })
  // The license and flag checks of prepareScan need a real THOR; what matters here is the queue, so the configuration is built directly.
  const prepare = async (draft: ScanDraft, origin: ScanOrigin) => {
    const id = crypto.randomBytes(4).toString('hex')
    const config: RunConfig = { id, mode: 'lab', evidenceLabel: draft.sourceHostname, sourceHostname: draft.sourceHostname, roots: draft.roots.map((p) => ({ path: p })), mappings: [], targetOs: 'auto', threads: settings.threadBudget, threadsAuto: true, excludePaths: [], auditTrail: false, outputDir: path.join(results, `${draft.sourceHostname}_${id}`), createdAt: new Date().toISOString(), origin }
    return { config, issues: [] }
  }
  const engine = new WorkflowEngine({ store: new WorkflowStore(path.join(base, 'defs'), () => path.join(results, 'workflow-runs')), scans: runManagerScans(runs, prepare), shells: () => shells, killGraceMs: 300 })
  cleanups.push(() => {
    engine.killAll()
    engine.dispose()
    runs.cancelAll()
  })
  const ev = path.join(base, 'ev')
  for (const n of ['A', 'B', 'C']) {
    fs.mkdirSync(path.join(ev, n), { recursive: true })
    fs.writeFileSync(path.join(ev, n, 'f.txt'), n)
  }
  return { base, results, runs, engine, ev, settings }
}

const until = async (f: () => boolean, ms = 15000) => {
  const t = Date.now()
  while (!f()) {
    if (Date.now() - t > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 40))
  }
}

afterEach(async () => {
  for (const c of cleanups.splice(0)) c()
  delete process.env.FAKE_MS
  delete process.env.FAKE_HTML
  await new Promise((r) => setTimeout(r, 200))
})

describe.skipIf(process.platform === 'win32')('workflow scans in the scan queue (simulated scanner)', () => {
  it('gives scans with automatic threads their share of the budget when THOR starts them, also those of a workflow', async () => {
    process.env.FAKE_MS = '1500'
    const { runs, engine, ev, results } = setup({ maxConcurrent: 3, threadBudget: 12 }, 12)
    const argsOf = (dir: string): string[] => JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8'))
    const threadsOf = (s: RunSummary) => Number(argsOf(s.config.outputDir)[argsOf(s.config.outputDir).indexOf('--threads') + 1])
    const auto = (id: string): RunConfig => ({ id, mode: 'lab', evidenceLabel: id, sourceHostname: id, roots: [{ path: ev }], mappings: [], targetOs: 'auto', threads: 12, threadsAuto: true, excludePaths: [], auditTrail: false, outputDir: path.join(results, id), createdAt: new Date().toISOString() })
    // A scan alone gets the whole budget.
    runs.enqueue(auto('alone'))
    await until(() => runs.get('alone')?.state === 'Completed')
    expect(threadsOf(runs.get('alone')!)).toBe(12)
    // Two queued together share it.
    runs.enqueue(auto('one'))
    runs.enqueue(auto('two'))
    await until(() => ['one', 'two'].every((id) => runs.get(id)?.state === 'Completed'))
    expect([threadsOf(runs.get('one')!), threadsOf(runs.get('two')!)]).toEqual([6, 6])
    expect(runs.get('one')!.config.threadsShared).toBe(2)
    // A workflow that runs three items at once: each of its scans takes a third, though they start a moment apart.
    const def = subdirectories(ev)
    ;(def.steps[1] as ForEachNode).maxActive = 3
    const r = engine.start(def, {}, {})
    if ('issues' in r) throw new Error(JSON.stringify(r.issues))
    await until(() => isTerminal(engine.get(r.run.id)!.run.status))
    const wf = runs.list().filter((s) => s.config.origin?.workflowRunId === r.run.id)
    expect(wf).toHaveLength(3)
    expect(wf.map((s) => s.config.origin?.together)).toEqual([3, 3, 3])
    expect(wf.map(threadsOf)).toEqual([4, 4, 4])
  }, 20000)

  it('waits in the queue like any scan, publishes the finished report and keeps the origin in run.json', async () => {
    process.env.FAKE_MS = '300'
    process.env.FAKE_HTML = '1'
    const { base, runs, engine, ev } = setup({ maxConcurrent: 1 })
    const def = subdirectories(ev)
    const each = def.steps[1] as ForEachNode
    each.maxActive = 3
    each.steps.push(step('publish-reports', 'publish', { scanStep: 'scan', destination: path.join(base, 'out') }))
    let most = 0
    runs.on('update', () => {
      most = Math.max(most, runs.list().filter((s) => ['Starting', 'Running', 'Finalizing'].includes(s.state)).length)
    })
    const r = engine.start(def, {}, {})
    if ('issues' in r) throw new Error(JSON.stringify(r.issues))
    const id = r.run.id
    await until(() => isTerminal(engine.get(id)!.run.status))
    expect(engine.get(id)!.run.status).toBe('completed')
    // Three items at a time were allowed, but only one scan may run: the queue decided.
    expect(most).toBe(1)
    const scans = runs.list()
    expect(scans.map((s) => s.state)).toEqual(['Completed', 'Completed', 'Completed'])
    const manifest = JSON.parse(fs.readFileSync(path.join(scans[0].config.outputDir, 'run.json'), 'utf8')) as RunSummary
    expect(manifest.config.origin).toMatchObject({ kind: 'workflow', workflowRunId: id, stepKey: 'scan' })
    expect(fs.readdirSync(path.join(base, 'out'))).toHaveLength(3)
    expect(fs.readFileSync(path.join(base, 'out', fs.readdirSync(path.join(base, 'out'))[0]), 'utf8')).toContain('SIMULATED THOR report')
    expect(loopOf(engine.get(id)!.run)!.items.every((i) => i.steps[0].outputs?.htmlReport)).toBe(true)
  })

  it('cancels its running scan on Stop; the scan ends Cancelled, not Failed', async () => {
    process.env.FAKE_MS = '20000'
    const { runs, engine, ev } = setup()
    const r = engine.start(subdirectories(ev), {}, {})
    if ('issues' in r) throw new Error(JSON.stringify(r.issues))
    await until(() => runs.list().some((s) => s.state === 'Running'))
    engine.stop(r.run.id)
    await until(() => isTerminal(engine.get(r.run.id)!.run.status))
    expect(engine.get(r.run.id)!.run.status).toBe('stopped')
    expect(runs.list().map((s) => s.state).sort()).toEqual(['Cancelled'])
  })
})
