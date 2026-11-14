import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQuitGuard } from '../src/main/quitGuard'
import { WorkflowEngine } from '../src/main/workflows/engine'
import { detectShells, runScript } from '../src/main/workflows/exec'
import { publishReports } from '../src/main/workflows/publish'
import { WorkflowStore } from '../src/main/workflows/store'
import { isTerminal, listEntry, loopOf, outstanding } from '../src/shared/workflow/status'
import type { ForEachNode, ItemRun, LoopExec, RunStatus, StepExec, WorkflowDefinition } from '../src/shared/workflow/types'
import { FakeScans } from './helpers/fake-scans'
import { cleanup, command, definition, loop, step } from './helpers/workflows'

// Audit 2026-11-12, wave 5.2: stopping a workflow and closing THOR UI while one runs (M-43, M-44, L-39, L-57, L-59). REAL bash commands,
// SIMULATED scans (helpers/fake-scans.ts).

const shells = detectShells()
let base: string
let results: string
let scans: FakeScans
let store: WorkflowStore
let engine: WorkflowEngine
const engines: WorkflowEngine[] = []

function newEngine(o: { killGraceMs?: number } = {}) {
  const e = new WorkflowEngine({ store, scans, shells: () => shells, exec: runScript, waitRecheckMs: 30, killGraceMs: o.killGraceMs ?? 300, minuteMs: 1000 })
  engines.push(e)
  return e
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-quit-'))
  results = path.join(base, 'results')
  fs.mkdirSync(results)
  scans = new FakeScans(results)
  store = new WorkflowStore(path.join(base, 'defs'), () => path.join(results, 'workflow-runs'))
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
const runOf = (id: string, e = engine) => e.get(id)!.run
const statusOf = (id: string, e = engine) => runOf(id, e).status
const itemsOf = (id: string): ItemRun[] => loopOf(runOf(id))!.items
const settle = (id: string, ms = 10000) => until(() => isTerminal(statusOf(id)), ms, `run ${id} to end (now ${statusOf(id)})`)
const waitFor = (id: string, s: RunStatus) => until(() => statusOf(id) === s, 8000, `run to be ${s} (now ${statusOf(id)})`)
function start(def: WorkflowDefinition) {
  const r = engine.start(def, {}, {})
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
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e: any) {
    return e?.code === 'EPERM'
  }
}

describe.skipIf(process.platform === 'win32')('closing THOR UI while a workflow stops (M-43)', () => {
  /** Two items at work, item cleanup, and a workflow cleanup that leaves a mark. */
  const stoppable = (mark: string) =>
    definition([values('a', 'b'), loop('each', '{{ steps.items.items }}', [command('job', 'sleep 20')], [cleanup(command('release', 'sleep 0.1'))], { maxActive: 2 })], {
      cleanup: [cleanup(command('disconnect', 'sleep 0.1; touch "$MARK"', { inputs: [{ name: 'MARK', value: mark }] }))]
    })

  it('a stopping run counts as active until its end is recorded, without a gap between its phases', async () => {
    const mark = path.join(base, 'disconnected')
    const id = start(stoppable(mark))
    await until(() => itemsOf(id).filter((i) => i.steps[0].status === 'running').length === 2, 8000, 'both items to run')
    engine.stopAll('app-quit')
    let gap = false
    while (!runOf(id).endedAt) {
      if (engine.activeCount() === 0) gap = true
      await new Promise((r) => setImmediate(r))
    }
    expect(gap).toBe(false)
    expect(fs.existsSync(mark)).toBe(true)
  })

  it('"Stop and exit" leaves only after the workflow cleanup has run and the end is recorded', async () => {
    const mark = path.join(base, 'disconnected')
    const id = start(stoppable(mark))
    await until(() => itemsOf(id).filter((i) => i.steps[0].status === 'running').length === 2, 8000, 'both items to run')
    let left: { cleanedUp: boolean; ended: boolean } | undefined
    const guard = createQuitGuard({
      activeCount: () => engine.activeCount(),
      ask: async () => true,
      cancelAll: (waiting) => engine.stopAll('app-quit', waiting),
      exit: () => {
        left ??= { cleanedUp: fs.existsSync(mark), ended: !!runOf(id).endedAt }
      },
      pollMs: 1
    })
    expect(guard.allow()).toBe(false)
    await until(() => !!left, 15000, 'the application to leave')
    expect(left).toEqual({ cleanedUp: true, ended: true })
    expect(statusOf(id)).toBe('stopped')
  })
})

describe.skipIf(process.platform === 'win32')('a cleanup command that hangs (M-44)', () => {
  it('End this command ends it; the step counts as failed and stays in the open actions', async () => {
    const d = definition([values('a'), loop('each', '{{ steps.items.items }}', [command('job', 'true')], [cleanup(command('release', 'sleep 30'))])])
    const id = start(d)
    await until(() => !!itemsOf(id)[0] && execOf(itemsOf(id)[0], d, 'release').status === 'running', 8000, 'the cleanup to run')
    expect(engine.endCommand(id, { item: 0, stepId: idOf(d, 'release') })).toEqual({ ok: true })
    await settle(id)
    const e = execOf(itemsOf(id)[0], d, 'release')
    expect(e.status).toBe('failed')
    expect(e.reason).toMatch(/^Ended by you after \d+ s\. What it should have undone may still be in place/)
    expect(outstanding(runOf(id)).find((o) => o.kind === 'cleanup')?.actions).toEqual(['retry', 'mark-handled'])
    expect(runOf(id).actions.map((a) => a.action)).toContain('ended a cleanup command')
  })

  it('also the workflow cleanup of a run that is stopping, which Stop cannot end', async () => {
    const d = definition([values('a'), loop('each', '{{ steps.items.items }}', [command('job', 'sleep 20')])], { cleanup: [cleanup(command('disconnect', 'sleep 30'))] })
    const id = start(d)
    await until(() => itemsOf(id)[0]?.steps[0]?.status === 'running', 8000, 'the item to run')
    engine.stop(id)
    await until(() => runOf(id).cleanup[0].status === 'running', 8000, 'the workflow cleanup to run')
    expect(statusOf(id)).toBe('stopping')
    expect(engine.endCommand(id, { stepId: d.cleanup[0].id }).ok).toBe(true)
    await settle(id)
    expect(statusOf(id)).toBe('stopped')
    expect(runOf(id).cleanup[0].status).toBe('failed')
  })

  it('is refused for a step that is not a running cleanup step', async () => {
    const d = definition([values('a'), loop('each', '{{ steps.items.items }}', [command('job', 'sleep 20')], [cleanup(command('release', 'true'))])])
    const id = start(d)
    await until(() => itemsOf(id)[0]?.steps[0]?.status === 'running', 8000, 'the item to run')
    expect(engine.endCommand(id, { item: 0, stepId: idOf(d, 'job') }).ok).toBe(false)
    expect(engine.endCommand(id, { item: 0, stepId: idOf(d, 'release') }).ok).toBe(false)
  })

  it('nothing new starts once THOR UI is closing', async () => {
    const d = definition([values('a'), loop('each', '{{ steps.items.items }}', [command('job', 'exit 1', {}, { onFailure: 'pause' })])])
    const id = start(d)
    await waitFor(id, 'needs-attention')
    engine.stopAll('app-quit')
    const again = engine.start(d, {}, {})
    expect('issues' in again && again.issues[0].message).toBe('THOR UI is closing: nothing new starts now.')
    expect(engine.retry(id, { item: 0, stepId: idOf(d, 'job') })).toEqual({ ok: false, error: 'THOR UI is closing: nothing new starts now.' })
  })
})

describe.skipIf(process.platform === 'win32')('Stop reaches every step, and quitting ends every command (L-39)', () => {
  it('Stop ends a Find step whose directory does not answer', async () => {
    const slow = path.join(base, 'share')
    fs.mkdirSync(slow)
    const readdir = fs.promises.readdir
    const spy = vi.spyOn(fs.promises, 'readdir').mockImplementation(((p: fs.PathLike, o?: unknown) => (String(p) === slow ? new Promise(() => undefined) : (readdir as any)(p, o))) as any)
    try {
      const d = definition([step('find-files', 'find', { directory: slow })])
      const id = start(d)
      await until(() => (runOf(id).nodes[0] as StepExec).status === 'running', 8000, 'the search to run')
      await pause(100)
      engine.stop(id)
      await settle(id, 3000)
      expect(statusOf(id)).toBe('stopped')
      expect((runOf(id).nodes[0] as StepExec).status).toBe('cancelled')
    } finally {
      spy.mockRestore()
    }
  })

  it('Stop ends a publication before its next report', async () => {
    const scan = path.join(base, 'scan')
    fs.mkdirSync(scan)
    fs.writeFileSync(path.join(scan, 'thor.html'), '<html></html>')
    fs.writeFileSync(path.join(scan, 'thor.jsonl'), '{}\n')
    const ctrl = new AbortController()
    const res = await publishReports({ resultsFolder: scan, reports: ['html', 'jsonl'], destination: path.join(base, 'out'), nameFor: (f) => f.name, onCollision: 'fail', previous: [], onFile: () => ctrl.abort(), signal: ctrl.signal })
    expect(res.stopped).toBe(true)
    expect(res.files.map((f) => f.report)).toEqual(['html'])
  })

  it('killAll leaves no command running when THOR UI ends, also one that ignores the request to end', async () => {
    // A grace time far longer than the test: the normal end of a command would only kill it after that.
    const e = newEngine({ killGraceMs: 60_000 })
    const pidFile = path.join(base, 'pid')
    const d = definition([command('job', `trap '' TERM; sleep 30 & echo $! > "$PIDFILE"; wait`, { inputs: [{ name: 'PIDFILE', value: pidFile }] })])
    const r = e.start(d, {}, {})
    if ('issues' in r) throw new Error(r.issues[0].message)
    await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim() !== '', 8000, 'the command to start')
    const pid = Number(fs.readFileSync(pidFile, 'utf8'))
    expect(alive(pid)).toBe(true)
    e.killAll()
    await pause(500)
    expect(alive(pid)).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('what the run says matches what happened (L-57)', () => {
  /** The item's cleanup fails the first time and succeeds, after half a second, when it is tried again. */
  const failsOnce = (flag: string) =>
    definition([
      values('a'),
      loop('each', '{{ steps.items.items }}', [command('job', 'true')], [cleanup(command('release', 'if [ -f "$FLAG" ]; then sleep 0.5; else touch "$FLAG"; exit 1; fi', { inputs: [{ name: 'FLAG', value: flag }] }))])
    ])

  it('a run that completed with cleanup outstanding says so in its list entry, for the badge', async () => {
    const id = start(failsOnce(path.join(base, 'tried')))
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    expect(listEntry(runOf(id)).cleanupOutstanding).toBe(1)
  })

  it('Stop is refused on a run that has ended, while a cleanup step runs again; the run keeps its status', async () => {
    const d = failsOnce(path.join(base, 'tried'))
    const id = start(d)
    await settle(id)
    expect(engine.retry(id, { item: 0, stepId: idOf(d, 'release') }).ok).toBe(true)
    await until(() => execOf(itemsOf(id)[0], d, 'release').status === 'running', 8000, 'the cleanup to run again')
    expect(engine.stop(id).ok).toBe(false)
    expect(engine.pause(id).ok).toBe(false)
    await until(() => execOf(itemsOf(id)[0], d, 'release').status === 'succeeded', 8000, 'the cleanup to succeed')
    expect(runOf(id).control.stop).toBeUndefined()
    expect(statusOf(id)).toBe('completed')
    expect(listEntry(runOf(id)).cleanupOutstanding).toBeUndefined()
  })

  it('while only the workflow cleanup is left, Stop and Pause are refused, and closing waits for it without relabelling the run', async () => {
    const d = definition([command('connect', 'true')], { cleanup: [cleanup(command('disconnect', 'sleep 0.5'))] })
    const id = start(d)
    await until(() => runOf(id).cleanup[0].status === 'running', 8000, 'the workflow cleanup to run')
    expect(engine.stop(id).ok).toBe(false)
    expect(engine.pause(id).ok).toBe(false)
    engine.stopAll('app-quit')
    expect(engine.activeCount()).toBe(1)
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    expect(runOf(id).control).toEqual({})
  })

  it('a For each that a retry reopens no longer says that the stop left it out', async () => {
    const flag = path.join(base, 'ready')
    const d = definition([command('check', '[ -f "$FLAG" ]', { inputs: [{ name: 'FLAG', value: flag }] }), values('a'), loop('each', '{{ steps.items.items }}', [command('job', 'true')])])
    const id = start(d)
    await settle(id)
    const loopExec = () => runOf(id).nodes[2] as LoopExec
    expect(loopExec().reason).toBe('Not run: the run was stopped.')
    fs.writeFileSync(flag, '')
    expect(engine.retry(id, { stepId: d.steps[0].id }).ok).toBe(true)
    await until(() => loopExec().status !== 'skipped', 3000, 'the For each to reopen')
    expect(loopExec().reason).toBeUndefined()
    expect((runOf(id).nodes[1] as StepExec).reason).toBeUndefined()
    await settle(id)
    expect(statusOf(id)).toBe('completed')
  })
})

describe.skipIf(process.platform === 'win32')('pausing, waiting and quitting (L-59)', () => {
  it('Resume after a manual pause keeps the run held while an item waits for a decision', async () => {
    const d = definition([
      values('a', 'b', 'c'),
      loop('each', '{{ steps.items.items }}', [command('job', 'if [ "$NAME" = a ]; then sleep 0.3; exit 1; fi; sleep 0.6', { inputs: [{ name: 'NAME', value: '{{ item }}' }] }, { onFailure: 'pause' })], [], { maxActive: 2 })
    ])
    const id = start(d)
    await until(() => itemsOf(id)[1]?.steps[0]?.status === 'running', 8000, 'two items to run')
    expect(engine.pause(id).ok).toBe(true)
    await until(() => itemsOf(id)[0].status === 'attention' && itemsOf(id)[1].status === 'completed', 8000, 'a to wait and b to complete')
    expect(engine.resume(id).ok).toBe(true)
    await pause(400)
    expect(itemsOf(id)[2].status).toBe('pending')
    expect(statusOf(id)).toBe('needs-attention')
  })

  it('a pause does not outlive the run', async () => {
    const d = definition([values('a'), loop('each', '{{ steps.items.items }}', [command('job', 'sleep 0.4')])])
    const id = start(d)
    await until(() => itemsOf(id)[0]?.steps[0]?.status === 'running', 8000, 'the item to run')
    expect(engine.pause(id).ok).toBe(true)
    await settle(id)
    expect(runOf(id).control.pause).toBeUndefined()
  })

  it('closing THOR UI leaves a run that its last end interrupted as it is', async () => {
    // The item waits to try its command again when THOR UI ends: after the next start it is interrupted, with an item still active.
    const d = definition([values('a'), loop('each', '{{ steps.items.items }}', [command('job', 'exit 1', {}, { retry: { count: 1, delaySec: 30 } })])])
    const id = start(d)
    await until(() => itemsOf(id)[0]?.steps[0]?.status === 'retry-wait', 8000, 'the retry wait')
    engine.flush()
    const next = newEngine()
    next.restore()
    expect(statusOf(id, next)).toBe('interrupted')
    next.stopAll('app-quit')
    expect(statusOf(id, next)).toBe('interrupted')
    expect(runOf(id, next).control.stop).toBeUndefined()
  })

  it('a run that waits for a decision is named, not counted as at work, and stopped on quit only when asked', async () => {
    const d = definition([values('a'), loop('each', '{{ steps.items.items }}', [command('job', 'exit 1', {}, { onFailure: 'pause' })], [cleanup(command('release', 'true'))])], { name: 'Triage images' })
    const id = start(d)
    await waitFor(id, 'needs-attention')
    expect(engine.activeCount()).toBe(0)
    expect(engine.waiting()).toEqual(['Triage images'])
    engine.stopAll('app-quit')
    expect(statusOf(id)).toBe('needs-attention')
    engine.stopAll('app-quit', true)
    await settle(id)
    expect(statusOf(id)).toBe('stopped')
    expect(execOf(itemsOf(id)[0], d, 'release').status).toBe('succeeded')
    expect(engine.waiting()).toEqual([])
  })
})
