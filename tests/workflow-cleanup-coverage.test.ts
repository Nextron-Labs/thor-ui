import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkflowEngine } from '../src/main/workflows/engine'
import { detectShells, runScript, type ExecResult } from '../src/main/workflows/exec'
import { findFiles, findFolders } from '../src/main/workflows/find'
import { WorkflowStore } from '../src/main/workflows/store'
import * as status from '../src/shared/workflow/status'
import { validateDefinition } from '../src/shared/workflow/validate'
import type { ForEachNode, ItemRun, RunStatus, StepExec, WorkflowDefinition } from '../src/shared/workflow/types'
import { FakeScans } from './helpers/fake-scans'
import { cleanup, command, definition, loop, scan, step } from './helpers/workflows'

// Audit 2026-11-12, wave 5.1: what a workflow's cleanup can see and do, and what its run says about coverage (M-37, M-38, M-39, M-40,
// M-41, M-45, M-52, L-24, L-58). REAL bash commands, SIMULATED scans (helpers/fake-scans.ts).

const { isTerminal, itemCounts, listEntry, loopOf, outstanding } = status
const shells = detectShells()
let base: string
let results: string
let scans: FakeScans
let store: WorkflowStore
let engine: WorkflowEngine
let execCalls: string[]
const engines: WorkflowEngine[] = []

/** Commands whose script holds UNCERTAIN end as if they could not be confirmed to have stopped; the rest run for real. */
const exec: typeof runScript = async (req) => {
  execCalls.push(req.script)
  if (!req.script.includes('UNCERTAIN')) return runScript(req)
  const t = new Date().toISOString()
  return { exitCode: null, signal: 'SIGKILL', timedOut: false, cancelled: false, terminationUnconfirmed: true, startedAt: t, endedAt: t, durationMs: 1, outputTail: '', outputBytes: 0, sawText: false, scriptFile: '' } as ExecResult
}

function newEngine(s = store) {
  const e = new WorkflowEngine({ store: s, scans, shells: () => shells, exec, waitRecheckMs: 30, killGraceMs: 300, minuteMs: 1000 })
  engines.push(e)
  return e
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-cleanup-'))
  results = path.join(base, 'results')
  fs.mkdirSync(results)
  scans = new FakeScans(results)
  store = new WorkflowStore(path.join(base, 'defs'), () => path.join(results, 'workflow-runs'))
  execCalls = []
  engine = newEngine()
})

afterEach(() => {
  for (const e of engines.splice(0)) {
    e.killAll()
    e.dispose()
  }
  scans.stopAll()
  fs.rmSync(base, { recursive: true, force: true })
})

async function until(pred: () => boolean, ms = 8000, what = 'condition') {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const runOf = (id: string) => engine.get(id)!.run
const statusOf = (id: string) => runOf(id).status
const itemsOf = (id: string): ItemRun[] => loopOf(runOf(id))!.items
const settle = (id: string) => until(() => isTerminal(statusOf(id)), 10000, `run ${id} to end (now ${statusOf(id)})`)
const waitFor = (id: string, s: RunStatus) => until(() => statusOf(id) === s, 8000, `run to be ${s} (now ${statusOf(id)})`)
function start(def: WorkflowDefinition, params: Record<string, any> = {}) {
  const r = engine.start(def, params, {})
  if ('issues' in r) throw new Error(r.issues.map((i) => i.message).join('\n'))
  return r.run.id
}
const loopNodeOf = (def: WorkflowDefinition) => def.steps.find((n) => n.kind === 'for-each') as ForEachNode
const execOf = (item: ItemRun, def: WorkflowDefinition, key: string): StepExec => {
  const node = loopNodeOf(def)
  const i = node.steps.findIndex((s) => s.key === key)
  return i >= 0 ? item.steps[i] : item.cleanup[node.cleanup.findIndex((s) => s.key === key)]
}
const idOf = (def: WorkflowDefinition, key: string) => [...loopNodeOf(def).steps, ...loopNodeOf(def).cleanup].find((s) => s.key === key)!.id
const values = (...v: string[]) => step('input-list', 'items', { columns: ['value'], rows: v.map((x) => [x]) })

describe.skipIf(process.platform === 'win32')('cleanup sees what a failed or stopped step reported (M-37)', () => {
  const mounting = (script: string, mark: string) =>
    definition([
      values('a'),
      loop('each', '{{ steps.items.items }}', [command('mount', script, { inputs: [{ name: 'NAME', value: '{{ item }}' }], outputs: [{ name: 'device', kind: 'text', required: false }] }, { onFailure: 'skip-item' })], [
        cleanup(command('release', 'printf %s "$DEVICE" > "$MARK"', { inputs: [{ name: 'DEVICE', value: '{{ steps.mount.device ?? "" }}' }, { name: 'MARK', value: mark }] }), ['mount'])
      ])
    ])
  it('a step that failed after reporting its device', async () => {
    const mark = path.join(base, 'mark')
    const id = start(mounting('echo "device=dev-$NAME" >> "$THOR_UI_OUTPUT"; exit 1', mark))
    await settle(id)
    expect(fs.readFileSync(mark, 'utf8')).toBe('dev-a')
  })
  it('a step that was stopped after reporting its device', async () => {
    const mark = path.join(base, 'mark')
    const id = start(mounting('echo "device=dev-$NAME" >> "$THOR_UI_OUTPUT"; sleep 20', mark))
    await until(() => itemsOf(id)[0]?.steps[0]?.status === 'running', 8000, 'the mount to run')
    await pause(300)
    engine.stop(id)
    await settle(id)
    expect(fs.readFileSync(mark, 'utf8')).toBe('dev-a')
  })
})

describe.skipIf(process.platform === 'win32')('a retry after a cleanup that released what a step prepared (M-38)', () => {
  const def = (release: string) =>
    definition([
      values('a'),
      loop(
        'each',
        '{{ steps.items.items }}',
        [
          command('mount', 'mkdir -p "$THOR_UI_WORK_DIR/m" && echo x > "$THOR_UI_WORK_DIR/m/f" && echo "dir=$THOR_UI_WORK_DIR/m" >> "$THOR_UI_OUTPUT"', { outputs: [{ name: 'dir', kind: 'path', required: true }] }, { onFailure: 'skip-item' }),
          scan('scan', '{{ item }}', '{{ steps.mount.dir }}', { onFailure: 'skip-item' })
        ],
        // It uses the mount's value but does not say that it undoes it (the default of a new cleanup step).
        [cleanup(command('unmount', release, { inputs: [{ name: 'DIR', value: '{{ steps.mount.dir }}' }] }), [])]
      )
    ])
  it('runs the step that prepared it again first, instead of scanning the released folder', async () => {
    scans.plans = [{ state: 'Failed', error: 'stand-in failure' }]
    const d = def('rm -r "$DIR"')
    const id = start(d)
    await settle(id)
    const plan = engine.retryPlan(id, { item: 0, stepId: idOf(d, 'scan') })
    expect(plan.ok).toBe(true)
    expect(plan.mode).toBe('from')
    expect(plan.steps.map((s) => s.title)).toEqual(['mount', 'scan'])
  })
  it('also when the cleanup was marked as handled', async () => {
    scans.plans = [{ state: 'Failed', error: 'stand-in failure' }]
    const d = def('exit 1')
    const id = start(d)
    await settle(id)
    expect(engine.markHandled(id, { item: 0, stepId: idOf(d, 'unmount') }).ok).toBe(true)
    await pause(200)
    expect(engine.retryPlan(id, { item: 0, stepId: idOf(d, 'scan') }).steps.map((s) => s.title)).toEqual(['mount', 'scan'])
  })
})

describe.skipIf(process.platform === 'win32')('links in Find files and Find folders (M-39)', () => {
  it('takes a link to a file, and names a link to a folder and a link that leads nowhere', async () => {
    const dir = path.join(base, 'images')
    const elsewhere = path.join(base, 'elsewhere')
    fs.mkdirSync(path.join(elsewhere, 'sub'), { recursive: true })
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'a.img'), 'a')
    fs.writeFileSync(path.join(elsewhere, 'b.img'), 'b')
    fs.symlinkSync(path.join(elsewhere, 'b.img'), path.join(dir, 'linked.img'))
    fs.symlinkSync(path.join(elsewhere, 'sub'), path.join(dir, 'linked-folder'))
    fs.symlinkSync(path.join(base, 'nothing-here.img'), path.join(dir, 'broken.img'))
    const files = await findFiles(dir, { directory: dir, include: ['*.img'], exclude: [], recursive: true, hidden: false, limit: 100 })
    expect(files.items.map((i) => i.name)).toEqual(['a.img', 'linked.img'])
    expect(files.warnings.join('\n')).toMatch(/linked-folder/)
    expect(files.warnings.join('\n')).toMatch(/broken\.img/)
    const folders = await findFolders(dir, { directory: dir, include: ['*'], exclude: [], depth: 1, hidden: false, limit: 100 })
    expect(folders.items).toEqual([])
    expect(folders.warnings.join('\n')).toMatch(/linked-folder/)
  })
  it('on Windows, the recycle bin and System Volume Information count as hidden', async () => {
    const dir = path.join(base, 'drive')
    for (const n of ['$RECYCLE.BIN', 'System Volume Information', 'Users']) fs.mkdirSync(path.join(dir, n), { recursive: true })
    const found = await findFolders(dir, { directory: dir, include: ['*'], exclude: [], depth: 1, hidden: false, limit: 100 }, 'win32')
    expect(found.items.map((i) => i.name)).toEqual(['Users'])
  })
})

describe.skipIf(process.platform === 'win32')('coverage of workflow scans at item and run level (M-40)', () => {
  it('an incomplete scan is said on its item, in the run summary and in the run list', async () => {
    scans.plans = [{ state: 'Completed', partial: true }]
    const ev = path.join(base, 'ev')
    fs.mkdirSync(path.join(ev, 'WKS1'), { recursive: true })
    const d = definition([step('find-folders', 'find', { directory: ev }), loop('each', '{{ steps.find.folders }}', [scan('scan', '{{ item.name }}', '{{ item.path }}')])])
    const id = start(d)
    await settle(id)
    const run = runOf(id)
    expect(status.itemWarnings(itemsOf(id)[0]).join(' ')).toMatch(/incomplete/)
    expect(status.runWarnings(run)).toMatchObject({ items: 1 })
    expect(listEntry(run).warnings).toBe(1)
  })
})

describe.skipIf(process.platform === 'win32')('items a failure setting stopped while they were in flight (M-41)', () => {
  it('are listed as stopped, and processed by the retry', async () => {
    const ev = path.join(base, 'ev')
    for (const n of ['A', 'B', 'C', 'D']) fs.mkdirSync(path.join(ev, n), { recursive: true })
    scans.plans = [{ state: 'Failed', ms: 300, error: 'stand-in failure' }, { state: 'Completed', ms: 4000 }]
    const d = definition([step('find-folders', 'find', { directory: ev }), loop('each', '{{ steps.find.folders }}', [scan('scan', '{{ item.name }}', '{{ item.path }}', { onFailure: 'stop' })], [], { maxActive: 2 })])
    const id = start(d)
    await settle(id)
    expect(itemsOf(id).map((i) => i.status)).toEqual(['failed', 'cancelled', 'not-run', 'not-run'])
    expect(listEntry(runOf(id)).items).toMatchObject({ total: 4, completed: 0, failed: 1, cancelled: 1 })
    expect(engine.retryPlan(id, { item: 0, stepId: idOf(d, 'scan') }).notes?.join(' ')).toMatch(/1 item that the stop cancelled while in progress starts again from the first step/)
    scans.plans = []
    expect(engine.retry(id, { item: 0, stepId: idOf(d, 'scan') }).ok).toBe(true)
    await until(() => itemsOf(id).every((i) => i.status === 'completed'), 10000, 'all items to complete')
    expect(itemCounts(runOf(id))).toMatchObject({ total: 4, completed: 4 })
  })
})

describe.skipIf(process.platform === 'win32')('a cleanup step whose outcome is not known (M-45, L-24)', () => {
  const def = () => definition([values('a'), loop('each', '{{ steps.items.items }}', [command('job', 'true')], [cleanup(command('release', 'echo UNCERTAIN'), [])])])
  it('"Treat as done" does not run it again', async () => {
    const d = def()
    const id = start(d)
    await until(() => itemsOf(id)[0] && execOf(itemsOf(id)[0], d, 'release').status === 'uncertain', 8000, 'the cleanup to be uncertain')
    expect(engine.resolve(id, { item: 0, stepId: idOf(d, 'release') }, 'treated-as-done').ok).toBe(true)
    await pause(400)
    expect(execCalls.filter((s) => s.includes('UNCERTAIN'))).toHaveLength(1)
    expect(execOf(itemsOf(id)[0], d, 'release').status).toBe('succeeded')
  })
  it('a decision holds for the attempt it was made about, not for the next one', async () => {
    const d = definition([command('top', 'echo UNCERTAIN')])
    const id = start(d)
    const exec = () => runOf(id).nodes[0] as StepExec
    await until(() => exec().status === 'uncertain', 8000, 'the step to be uncertain')
    expect(engine.resolve(id, { stepId: d.steps[0].id }, 'run-again').ok).toBe(true)
    await until(() => exec().attempts.length === 2 && exec().status === 'uncertain', 8000, 'the second attempt')
    expect(exec().resolution).toBeUndefined()
  })
})

describe.skipIf(process.platform === 'win32')('Publish reports as a cleanup step (M-52)', () => {
  it('runs with the default file name', async () => {
    const dest = path.join(base, 'published')
    fs.mkdirSync(dest)
    const ev = path.join(base, 'ev')
    fs.mkdirSync(path.join(ev, 'WKS1'), { recursive: true })
    const d = definition([
      step('find-folders', 'find', { directory: ev }),
      loop('each', '{{ steps.find.folders }}', [scan('scan', '{{ item.name }}', '{{ item.path }}')], [cleanup(step('publish-reports', 'publish', { scanStep: 'scan', destination: dest }), [], ['success'])])
    ])
    const id = start(d)
    await settle(id)
    expect(execOf(itemsOf(id)[0], d, 'publish').status).toBe('succeeded')
    expect(fs.readdirSync(dest)).toHaveLength(1)
  })
})

describe.skipIf(process.platform === 'win32')('a command is not started when the run cannot record that it starts (L-24)', () => {
  it('is reported as not started', async () => {
    const mark = path.join(base, 'ran')
    const failing = new WorkflowStore(path.join(base, 'defs'), () => path.join(results, 'workflow-runs'))
    const save = failing.saveRun.bind(failing)
    failing.saveRun = (run, sync) => {
      if (JSON.stringify(run).includes('"phase":"launching"')) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      return save(run, sync)
    }
    engine = newEngine(failing)
    const d = definition([command('touch', 'touch "$MARK"', { inputs: [{ name: 'MARK', value: mark }] })])
    const id = start(d)
    await settle(id)
    expect(fs.existsSync(mark)).toBe(false)
    expect((runOf(id).nodes[0] as StepExec).reason).toMatch(/not started/i)
  })
})

describe.skipIf(process.platform === 'win32')('open actions that clear and output that opens (L-58)', () => {
  it('a work folder left in place is no longer an open action once it is gone', async () => {
    const d = definition([values('a'), loop('each', '{{ steps.items.items }}', [command('leave', 'mkdir -p "$THOR_UI_WORK_DIR/x" && echo f > "$THOR_UI_WORK_DIR/x/f"')])])
    const id = start(d)
    await settle(id)
    const left = itemsOf(id)[0].workDirLeft!
    expect(outstanding(runOf(id)).some((o) => o.kind === 'work-dir')).toBe(true)
    fs.rmSync(left, { recursive: true, force: true })
    expect(outstanding(engine.get(id)!.run).some((o) => o.kind === 'work-dir')).toBe(false)
  })
  it('the output of an earlier round can still be opened', async () => {
    const d = definition([values('a'), loop('each', '{{ steps.items.items }}', [command('fail', 'echo first; exit 1', {}, { onFailure: 'skip-item' })])])
    const id = start(d)
    await settle(id)
    const log = itemsOf(id)[0].steps[0].attempts[0].logFile!
    expect(engine.retry(id, { item: 0, stepId: idOf(d, 'fail') }).ok).toBe(true)
    await until(() => itemsOf(id)[0].round === 2 && isTerminal(statusOf(id)), 8000, 'the retry to end')
    expect(itemsOf(id)[0].history[0].steps[0].attempts[0].logFile).toBe(log)
    expect(engine.runLog(id, log)).toBeTruthy()
  })
})

describe('the editor says when a cleanup uses a command it does not undo (M-38)', () => {
  const def = (undoes: string[]) =>
    definition([
      values('a'),
      loop('each', '{{ steps.items.items }}', [command('mount', 'echo "dir=/m" >> "$THOR_UI_OUTPUT"', { outputs: [{ name: 'dir', kind: 'path', required: true }] })], [
        cleanup(command('unmount', 'umount "$DIR"', { inputs: [{ name: 'DIR', value: '{{ steps.mount.dir }}' }] }), undoes)
      ])
    ])
  const warned = (undoes: string[]) => validateDefinition(def(undoes), { shells }).some((i) => i.severity === 'warning' && /does not say that it undoes it/.test(i.message))
  it('warns without Undoes, and not with it', () => {
    expect(warned([])).toBe(true)
    expect(warned(['mount'])).toBe(false)
  })
})

