import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NotificationTracker, type ScanNotification } from '../src/main/notifications'
import { WorkflowEngine } from '../src/main/workflows/engine'
import { detectShells, runScript, type ExecRequest } from '../src/main/workflows/exec'
import { WorkflowStore } from '../src/main/workflows/store'
import { DEFAULT_NOTIFICATIONS } from '../src/shared/notifications'
import { moveOutOfLoop } from '../src/shared/workflow/edit'
import { isTerminal, listEntry, loopOf, outstanding } from '../src/shared/workflow/status'
import { newStep } from '../src/shared/workflow/steps'
import type { ForEachNode, ItemRun, RunListEntry, RunStatus, WorkflowDefinition, WorkflowParameter } from '../src/shared/workflow/types'
import { FakeScans } from './helpers/fake-scans'
import { cleanup, command, definition, loop, step } from './helpers/workflows'

// Audit 2026-11-12, wave 5.4: runs that wait for the person, fail or end (M-42, M-46, M-50, M-51, L-56, L-60, L-75). REAL bash commands;
// no scans are started.

const shells = detectShells()
let base: string
let results: string
let scans: FakeScans
let store: WorkflowStore
let engine: WorkflowEngine
const engines: WorkflowEngine[] = []

function newEngine(o: { exec?: (r: ExecRequest) => ReturnType<typeof runScript>; preflight?: (def: WorkflowDefinition) => { message: string; severity: 'error' }[] } = {}) {
  const e = new WorkflowEngine({ store, scans, shells: () => shells, exec: o.exec ?? runScript, waitRecheckMs: 30, killGraceMs: 300, minuteMs: 1000, ...(o.preflight ? { preflight: o.preflight } : {}) } as ConstructorParameters<typeof WorkflowEngine>[0])
  engines.push(e)
  return e
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-attention-'))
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
const runOf = (id: string, e = engine) => e.get(id)!.run
const statusOf = (id: string, e = engine) => runOf(id, e).status
const itemsOf = (id: string, e = engine): ItemRun[] => loopOf(runOf(id, e))!.items
const settle = (id: string, e = engine) => until(() => isTerminal(statusOf(id, e)), 10000, `run ${id} to end (now ${statusOf(id, e)})`)
const waitFor = (id: string, s: RunStatus, e = engine) => until(() => statusOf(id, e) === s, 8000, `run ${id} to be ${s} (now ${statusOf(id, e)})`)
function start(def: WorkflowDefinition, secrets: Record<string, string> = {}, e = engine) {
  const r = e.start(def, {}, secrets)
  if ('issues' in r) throw new Error(r.issues.map((i) => i.message).join('\n'))
  return r.run.id
}
const values = (...v: string[]) => step('input-list', 'items', { columns: ['value'], rows: v.map((x) => [x]) })
const loopNodeOf = (def: WorkflowDefinition) => def.steps.find((n) => n.kind === 'for-each') as ForEachNode
/** THOR UI ends and starts again: a new engine reads the runs from disk, without the secrets. */
function restart(o: Parameters<typeof newEngine>[0] = {}) {
  engine.flush()
  const next = newEngine(o)
  next.restore()
  return next
}

const SECRET = 'longsecret1'
const secretParam: WorkflowParameter = { name: 'pw', label: 'Password', type: 'secret', required: true }
/** Each item runs a command that needs the secret; item `failing` fails. */
function withSecret(failing: string, onFailure: 'pause' | 'skip-item' | 'stop', extra: Partial<ForEachNode> = {}) {
  return definition(
    [
      values('a', 'b', 'c'),
      loop(
        'each',
        '{{ steps.items.items }}',
        [command('use', `test "$ITEM" != "${failing}" && test "$PW" = "${SECRET}"`, { inputs: [{ name: 'ITEM', value: '{{ item }}' }, { name: 'PW', value: '{{ params.pw }}' }] }, { onFailure })],
        [],
        extra
      )
    ],
    { parameters: [secretParam] }
  )
}

describe('M-42: after a restart, a decision that lets the run go on asks for its secrets first', () => {
  it('Skip the item: refused with needSecrets, nothing moves; with the secret the other items run with it', async () => {
    const def = withSecret('a', 'pause')
    const id = start(def, { pw: SECRET })
    await waitFor(id, 'needs-attention')
    const next = restart()
    expect(statusOf(id, next)).toBe('needs-attention')
    expect(next.get(id)!.missingSecrets).toEqual(['pw'])
    expect(next.skipItem(id, 0)).toEqual({ ok: false, needSecrets: ['pw'] })
    expect(itemsOf(id, next).map((i) => i.status)).toEqual(['attention', 'pending', 'pending'])
    expect((next.skipItem as (id: string, index: number, s: Record<string, string>) => unknown)(id, 0, { pw: SECRET })).toEqual({ ok: true })
    await settle(id, next)
    expect(itemsOf(id, next).map((i) => i.status)).toEqual(['skipped', 'completed', 'completed'])
  })

  it('Choose the items: refused with needSecrets until the secret is entered again', async () => {
    const def = withSecret('none', 'skip-item', { confirmItems: true })
    const id = start(def, { pw: SECRET })
    await until(() => loopOf(runOf(id))?.status === 'choosing')
    const next = restart()
    expect(next.chooseItems(id, [0, 1])).toEqual({ ok: false, needSecrets: ['pw'] })
    expect(loopOf(runOf(id, next))!.status).toBe('choosing')
    expect((next.chooseItems as (id: string, i: number[], s: Record<string, string>) => unknown)(id, [0, 1], { pw: SECRET })).toEqual({ ok: true })
    await settle(id, next)
    expect(itemsOf(id, next).map((i) => i.status)).toEqual(['completed', 'completed', 'not-run'])
  })

  it('A decision about a step whose end is not known: refused with needSecrets', async () => {
    // The command of item a "could not be confirmed to have ended": its outcome is not known and the run waits for a decision.
    const unconfirmed = (o: { exec?: (r: ExecRequest) => ReturnType<typeof runScript> } = {}) => ({
      ...o,
      exec: async (req: ExecRequest) => {
        const r = await runScript(req)
        return req.env.ITEM === 'a' ? { ...r, timedOut: true, terminationUnconfirmed: true } : r
      }
    })
    const def = withSecret('none', 'skip-item')
    const first = newEngine(unconfirmed())
    const id = start(def, { pw: SECRET }, first)
    await until(() => itemsOf(id, first)[0]?.steps[0].status === 'uncertain', 8000, 'an unknown outcome')
    first.flush()
    const next = newEngine()
    next.restore()
    const t = { stepId: loopNodeOf(def).steps[0].id, item: 0 }
    expect(next.resolve(id, t, 'treated-as-failed')).toEqual({ ok: false, needSecrets: ['pw'] })
    expect(itemsOf(id, next)[0].steps[0].status).toBe('uncertain')
  })
})

describe('M-50: one item that cannot be fixed does not block the others', () => {
  it('a new step inside the For each is set to skip the item; outside it, to stop the workflow', () => {
    const def = definition([])
    expect((newStep as (...a: unknown[]) => { onFailure: string })('command', def, 'linux', 'Mount', 'loop').onFailure).toBe('skip-item')
    expect(newStep('command', def, 'linux').onFailure).toBe('stop')
  })

  it('a step moved out of the For each no longer says “skip the item”, which only works inside it', () => {
    const inner = command('mount', 'true', {}, { onFailure: 'skip-item' })
    const def = definition([values('a'), loop('each', '{{ steps.items.items }}', [inner, command('scan', 'true')])])
    const moved = moveOutOfLoop(def, inner.id)
    expect(moved.steps.find((n) => n.id === inner.id)).toMatchObject({ onFailure: 'stop' })
  })

  it('“Skip this item and continue” after a stop by the failure setting: the remaining items run', async () => {
    const def = definition([values('a', 'b', 'c'), loop('each', '{{ steps.items.items }}', [command('job', 'test "$ITEM" != b', { inputs: [{ name: 'ITEM', value: '{{ item }}' }] })])])
    const id = start(def)
    await settle(id)
    expect(statusOf(id)).toBe('failed')
    expect(itemsOf(id).map((i) => i.status)).toEqual(['completed', 'failed', 'not-run'])
    const entry = outstanding(runOf(id)).find((o) => o.item === 1)!
    expect(entry.actions).toContain('skip-continue')
    expect((engine as unknown as { skipAndContinue(id: string, i: number): unknown }).skipAndContinue(id, 1)).toEqual({ ok: true })
    await settle(id)
    expect(itemsOf(id).map((i) => i.status)).toEqual(['completed', 'skipped', 'completed'])
    expect(statusOf(id)).toBe('completed-with-failures')
    expect(runOf(id).actions.map((a) => a.action)).toContain('skip item and continue')
  })

  it('refuses to continue when what the items use was undone by the workflow cleanup', async () => {
    const def = definition(
      [
        command('connect', 'echo "dir=/tmp" >> "$THOR_UI_OUTPUT"', { outputs: [{ name: 'dir', kind: 'path', required: true }] }),
        values('a', 'b'),
        loop('each', '{{ steps.items.items }}', [command('job', 'test "$ITEM" != a', { inputs: [{ name: 'ITEM', value: '{{ item }}' }, { name: 'DIR', value: '{{ steps.connect.dir }}' }] })])
      ],
      { cleanup: [cleanup(command('disconnect', 'true'), ['connect'])] }
    )
    const id = start(def)
    await settle(id)
    const r = (engine as unknown as { skipAndContinue(id: string, i: number): { ok: boolean; error?: string } }).skipAndContinue(id, 0)
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/connect.*Start the workflow again/s) })
    expect(itemsOf(id).map((i) => i.status)).toEqual(['failed', 'not-run'])
  })
})

describe('M-51: failed items are retried together', () => {
  // A minute is a second here (minuteMs), so the default time limit of 1 would end item a after 1 s: three bash processes starting at once
  // on a Windows runner took longer than that with its 0.8 s, and item a was skipped instead of completed (main 5e07971, run 43710834642).
  const flaky = (marker: string) =>
    definition([
      values('a', 'b', 'c'),
      loop('each', '{{ steps.items.items }}', [command('job', `if [ -f "${marker}" ]; then [ "$ITEM" = a ] && sleep 0.8; exit 0; fi; exit 1`, { inputs: [{ name: 'ITEM', value: '{{ item }}' }], timeoutMin: 30 }, { onFailure: 'skip-item' })], [], { maxActive: 3 })
    ])

  it('while one failed item is retried, the other failed items keep their Retry', async () => {
    const marker = path.join(base, 'fixed')
    const def = flaky(marker)
    const id = start(def)
    await settle(id)
    expect(itemsOf(id).map((i) => i.status)).toEqual(['skipped', 'skipped', 'skipped'])
    fs.writeFileSync(marker, '')
    expect(engine.retry(id, { stepId: loopNodeOf(def).steps[0].id, item: 0 })).toEqual({ ok: true })
    await until(() => itemsOf(id)[0].steps[0].status === 'running')
    const retryable = outstanding(runOf(id)).filter((o) => o.actions.includes('retry')).map((o) => o.item)
    expect(retryable).toEqual([1, 2])
    expect(engine.retry(id, { stepId: loopNodeOf(def).steps[0].id, item: 1 })).toEqual({ ok: true })
    await settle(id)
  })

  it('“Retry all failed items” starts every failed item again', async () => {
    const marker = path.join(base, 'fixed')
    const def = flaky(marker)
    const id = start(def)
    await settle(id)
    fs.writeFileSync(marker, '')
    const r = (engine as unknown as { retryFailedItems(id: string): unknown }).retryFailedItems(id)
    expect(r).toMatchObject({ ok: true, retried: 3 })
    await settle(id)
    expect(itemsOf(id).map((i) => i.status)).toEqual(['completed', 'completed', 'completed'])
    expect(statusOf(id)).toBe('completed')
  })
})

describe('L-56: starting a workflow', () => {
  it('checks THOR before the start: a workflow with a scan step does not start without a THOR folder or a license', async () => {
    const { thorPreflight } = await import('../src/main/workflows/preflight')
    const scanDef = definition([values('a'), loop('each', '{{ steps.items.items }}', [step('thor-scan', 'scan', {})])])
    const noScan = definition([command('job', 'true')])
    expect(thorPreflight(noScan, '')).toEqual([])
    expect(thorPreflight(scanDef, '').map((i) => i.message).join(' ')).toMatch(/No THOR folder/)
    const dir = path.join(base, 'thor')
    fs.mkdirSync(dir)
    expect(thorPreflight(scanDef, dir).map((i) => i.message).join(' ')).toMatch(/No THOR executable/)
    const bin = path.join(dir, process.platform === 'win32' ? 'thor64.exe' : process.platform === 'darwin' ? 'thor-macosx' : 'thor-linux-64')
    fs.writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 })
    expect(thorPreflight(scanDef, dir).map((i) => i.message).join(' ')).toMatch(/No THOR license/)
  })

  it('the engine refuses a start the pre-flight check refuses, before anything is written', () => {
    const e = newEngine({ preflight: () => [{ message: 'No THOR license in /x.', severity: 'error' }] })
    const r = e.start(definition([command('job', 'true')]), {}, {})
    expect(r).toEqual({ issues: [{ message: 'No THOR license in /x.', severity: 'error' }] })
    expect(e.list()).toEqual([])
  })

  it('rows pasted from a spreadsheet or a text fill a table parameter', async () => {
    const { pasteRows } = await import('../src/shared/workflow/params')
    // Tabs (a spreadsheet), from the second row on; a third row is added.
    expect(pasteRows([['h1', 's1'], ['', '']], 2, 'h2\ts2\nh3\ts3\n', { row: 1, col: 0 })).toEqual([
      ['h1', 's1'],
      ['h2', 's2'],
      ['h3', 's3']
    ])
    // Commas or semicolons when there is no tab; a value with a space stays whole.
    expect(pasteRows([['', '']], 2, 'host a, C$\r\nhost b; D$', { row: 0, col: 0 })).toEqual([
      ['host a', 'C$'],
      ['host b', 'D$']
    ])
    // One value without a line break or separator is not a paste of rows.
    expect(pasteRows([['', '']], 2, 'single', { row: 0, col: 0 })).toBeUndefined()
  })

  it('the values of an earlier run fill the start form, by name and type; secrets are not taken over', async () => {
    const { valuesFromRun } = await import('../src/shared/workflow/params')
    const def = definition([], {
      parameters: [
        { name: 'hosts', label: 'Hosts', type: 'table', columns: ['host', 'share'], required: true },
        { name: 'dest', label: 'Destination', type: 'path', required: true },
        { name: 'pw', label: 'Password', type: 'secret', required: true },
        { name: 'added', label: 'Added later', type: 'text', required: false }
      ]
    })
    const from = valuesFromRun(def, { hosts: [['a', 'C$']], dest: '/r', pw: { secret: true }, gone: 'x', added: ['not', 'a', 'text'] } as never)
    expect(from).toEqual({ hosts: [['a', 'C$']], dest: '/r' })
  })
})

describe('L-60: the run page', () => {
  it('shows the output of a command while it runs', async () => {
    // Its own time limit: the default of 1 is 1 s here (minuteMs), shorter than the command.
    const def = definition([command('slow', 'echo first line; sleep 1.5; echo second line', { timeoutMin: 30 })])
    const id = start(def)
    await until(() => runOf(id).nodes[0] && 'attempts' in runOf(id).nodes[0] && (runOf(id).nodes[0] as { status: string }).status === 'running')
    const key = `run:${def.steps[0].id}`
    await until(() => !!(engine.get(id) as { liveOutput?: Record<string, { tail: string }> }).liveOutput?.[key]?.tail.includes('first line'), 3000, 'the live output')
    await settle(id)
    expect((engine.get(id) as { liveOutput?: Record<string, unknown> }).liveOutput?.[key]).toBeUndefined()
  })

  it('items found in different folders with the same name are told apart by their path below the folder searched', async () => {
    const ev = path.join(base, 'ev')
    for (const d of ['case1', 'case2/host']) {
      fs.mkdirSync(path.join(ev, d), { recursive: true })
      fs.writeFileSync(path.join(ev, d, 'disk.E01'), '')
    }
    fs.mkdirSync(path.join(ev, 'case3'))
    fs.writeFileSync(path.join(ev, 'case3', 'other.E01'), '')
    const def = definition([step('find-files', 'images', { directory: ev, include: ['*.E01'], recursive: true }), loop('each', '{{ steps.images.files }}', [command('job', 'true')])])
    const id = start(def)
    await settle(id)
    // All of them, so that the labels read alike.
    expect(itemsOf(id).map((i) => i.label).sort()).toEqual(['case1/disk.E01', 'case2/host/disk.E01', 'case3/other.E01'])
  })

  it('labels that differ stay as they are; rows of a list that share their first value show their other values', async () => {
    const { itemLabels } = await import('../src/shared/workflow/labels')
    expect(itemLabels([{ path: '/e/a/x.E01', name: 'x.E01' }, { path: '/e/b/y.E01', name: 'y.E01' }])).toEqual(['x.E01', 'y.E01'])
    expect(itemLabels([{ host: 'srv1', share: 'C$' }, { host: 'srv1', share: 'D$' }, { host: 'srv2', share: 'C$' }])).toEqual(['srv1 · C$', 'srv1 · D$', 'srv2'])
    expect(itemLabels(['same', 'same'])).toEqual(['same (1)', 'same (2)'])
  })
})

describe('M-46: runs that need a decision, fail or end are announced', () => {
  const entry = (status: RunStatus, extra: Partial<RunListEntry> = {}): RunListEntry => ({ id: 'r1', workflowId: 'w1', name: 'Process images', status, createdAt: '2026-11-15T10:00:00Z', scanIds: [], outstanding: 0, ...extra })

  it('desktop notifications for a decision, a failure and an end, once each, with a setting', () => {
    const sent: ScanNotification[] = []
    let settings = { ...DEFAULT_NOTIFICATIONS, enabled: true }
    const t = new NotificationTracker(() => settings, (n) => sent.push(n)) as NotificationTracker & { workflow(e: RunListEntry): void; seedWorkflows(e: RunListEntry[]): void }
    t.seedWorkflows([entry('needs-attention', { id: 'old' })])
    t.workflow(entry('needs-attention', { id: 'old' }))
    expect(sent).toEqual([])
    t.workflow(entry('running'))
    t.workflow(entry('needs-attention'))
    t.workflow(entry('needs-attention'))
    t.workflow(entry('running'))
    t.workflow(entry('failed', { endedAt: '2026-11-15T11:00:00Z' }))
    expect(sent.map((n) => n.title)).toEqual(['THOR UI - Workflow needs you', 'THOR UI - Workflow failed'])
    expect(sent[0]).toMatchObject({ workflowRunId: 'r1', body: expect.stringContaining('Process images') })
    t.workflow(entry('running', { id: 'r2' }))
    t.workflow(entry('completed', { id: 'r2', endedAt: '2026-11-15T11:00:00Z' }))
    expect(sent.at(-1)!.title).toBe('THOR UI - Workflow completed')
    settings = { ...settings, workflows: false } as typeof settings
    t.workflow(entry('running', { id: 'r3' }))
    t.workflow(entry('needs-attention', { id: 'r3' }))
    expect(sent).toHaveLength(3)
  })

  it('counts the runs that wait for the person, for the navigation and the window title', async () => {
    const { waitingForYou } = await import('../src/shared/workflow/status')
    expect(
      (waitingForYou as (e: RunListEntry[]) => RunListEntry[])([entry('needs-attention'), entry('running', { id: 'b' }), entry('needs-attention', { id: 'c', choosing: true }), entry('interrupted', { id: 'd' })]).map((e) => e.id)
    ).toEqual(['r1', 'c', 'd'])
  })

  it('the list entry of a run that waits says so after a restart too', async () => {
    const def = withSecret('a', 'pause')
    const id = start(def, { pw: SECRET })
    await waitFor(id, 'needs-attention')
    const next = restart()
    expect(listEntry(runOf(id, next)).status).toBe('needs-attention')
  })
})
