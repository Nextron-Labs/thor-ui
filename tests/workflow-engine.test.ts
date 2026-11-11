import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkflowEngine } from '../src/main/workflows/engine'
import { runScript } from '../src/main/workflows/exec'
import { detectShells } from '../src/main/workflows/exec'
import { WorkflowStore } from '../src/main/workflows/store'
import { exampleDefinition } from '../src/shared/workflow/examples'
import { isTerminal, itemCounts, loopOf, outstanding } from '../src/shared/workflow/status'
import type { ForEachNode, ItemRun, RunStatus, Step, StepExec, WorkflowDefinition, WorkflowRun } from '../src/shared/workflow/types'
import { FakeScans } from './helpers/fake-scans'
import { cleanup, command, definition, images, loop, remote, scan, step, subdirectories } from './helpers/workflows'

// REAL commands (bash) with SIMULATED scans (helpers/fake-scans.ts). The scenarios of the brief use stand-in commands: copying a file
// "prepares" an image, creating a folder "connects" a share.

const shells = detectShells()
let base: string
let results: string
let scans: FakeScans
let store: WorkflowStore
let engine: WorkflowEngine
const engines: WorkflowEngine[] = []

function newEngine() {
  const e = new WorkflowEngine({ store: new WorkflowStore(path.join(base, 'defs'), () => path.join(results, 'workflow-runs')), scans, shells: () => shells, waitRecheckMs: 30, killGraceMs: 300, minuteMs: 1000 })
  engines.push(e)
  return e
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-engine-'))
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
const settle = (id: string, e = engine) => until(() => isTerminal(statusOf(id, e)), 8000, `run ${id} to end (now ${statusOf(id, e)})`)
const waitFor = (id: string, status: RunStatus, e = engine) => until(() => statusOf(id, e) === status, 8000, `run ${id} to be ${status} (now ${statusOf(id, e)})`)

function start(def: WorkflowDefinition, params: Record<string, any> = {}, secrets: Record<string, string> = {}, e = engine): string {
  const r = e.start(def, params, secrets)
  if ('issues' in r) throw new Error(r.issues.map((i) => i.message).join('\n'))
  return r.run.id
}

function folders(...names: string[]) {
  const ev = path.join(base, 'ev')
  for (const n of names) {
    fs.mkdirSync(path.join(ev, n), { recursive: true })
    fs.writeFileSync(path.join(ev, n, 'file.txt'), n)
  }
  return ev
}

function imageDir(...names: string[]) {
  const dir = path.join(base, 'images')
  fs.mkdirSync(dir, { recursive: true })
  for (const n of names) fs.writeFileSync(path.join(dir, n), `image ${n}`)
  return dir
}

const stepExec = (item: ItemRun, def: WorkflowDefinition, key: string): StepExec => {
  const node = def.steps.find((n) => n.kind === 'for-each') as ForEachNode
  const i = node.steps.findIndex((s) => s.key === key)
  return i >= 0 ? item.steps[i] : item.cleanup[node.cleanup.findIndex((s) => s.key === key)]
}

describe.skipIf(process.platform === 'win32')('workflow runs', () => {
  it('scans every subdirectory as a scan of its own that knows where it came from', async () => {
    const def = subdirectories(folders('WKS1', 'WKS2', 'SRV1'))
    const id = start(def)
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    expect(scans.enqueued.map((c) => c.sourceHostname).sort()).toEqual(['SRV1', 'WKS1', 'WKS2'])
    const first = scans.enqueued.find((c) => c.sourceHostname === 'SRV1')!
    expect(first.origin).toMatchObject({ kind: 'workflow', workflowRunId: id, workflowName: 'Scan subdirectories', itemLabel: 'SRV1', stepKey: 'scan' })
    expect(first.roots).toEqual([{ path: path.join(base, 'ev', 'SRV1') }])
    expect(itemCounts(runOf(id))).toMatchObject({ total: 3, completed: 3 })
    // The run is kept with the results.
    const file = fs.readdirSync(path.join(results, 'workflow-runs')).map((d) => path.join(results, 'workflow-runs', d, 'workflow-run.json'))[0]
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).status).toBe('completed')
  })

  it('processes images: prepares each, scans what the command reports, publishes the report and cleans up', async () => {
    const dest = path.join(base, 'published')
    const def = images(imageDir('disk1.img', 'disk2.img', 'notes.txt'), dest)
    const id = start(def)
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    expect(scans.enqueued.map((c) => c.sourceHostname).sort()).toEqual(['disk1', 'disk2'])
    const item = itemsOf(id)[0]
    const prepared = stepExec(item, def, 'prepare').outputs!.dir as string
    expect(scans.enqueued[0].roots[0].path).toBe(prepared)
    expect(fs.readdirSync(dest).sort()).toEqual(expect.arrayContaining([expect.stringMatching(/^disk1_.*_thor\.html$/), expect.stringMatching(/^disk2_.*_thor\.html$/)]))
    // Cleanup removed the prepared copy, and with it the empty work folder.
    expect(fs.existsSync(prepared)).toBe(false)
    expect(stepExec(item, def, 'release').status).toBe('succeeded')
    expect(stepExec(item, def, 'prepare').effect?.state).toBe('undone')
    expect(item.workDirLeft).toBeUndefined()
    const attempt = stepExec(item, def, 'prepare').attempts[0]
    expect(attempt.preview?.inputs).toEqual([{ name: 'IMAGE', value: path.join(base, 'images', 'disk1.img') }])
    expect(attempt.checks.map((c) => [c.label, c.ok])).toEqual([['Exit code', true], ['Required outputs', true]])
    expect(attempt.exitCode).toBe(0)
  })

  it('scans remote filesystems from a host list and disconnects in cleanup', async () => {
    const shares = path.join(base, 'shares')
    for (const s of ['c$', 'data']) {
      fs.mkdirSync(path.join(shares, s), { recursive: true })
      fs.writeFileSync(path.join(shares, s, 'x.txt'), s)
    }
    const def = remote(shares)
    const id = start(def, { hosts: [['wks1', 'c$'], ['srv1', 'data']] })
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    expect(itemsOf(id).map((i) => i.label)).toEqual(['wks1', 'srv1'])
    expect(scans.enqueued.map((c) => c.sourceHostname)).toEqual(['wks1', 'srv1'])
    expect(itemsOf(id).every((i) => stepExec(i, def, 'disconnect').status === 'succeeded')).toBe(true)
  })

  it('never runs a step whose prerequisite failed, and goes on with the next item', async () => {
    const def = images(imageDir('bad.img', 'good.img'), path.join(base, 'out'))
    const each = def.steps[1] as ForEachNode
    each.steps[0] = command('prepare', '[ "$(basename "$IMAGE")" = bad.img ] && { echo "cannot read image" >&2; exit 2; }; mkdir -p "$THOR_UI_WORK_DIR/mnt" && echo "dir=$THOR_UI_WORK_DIR/mnt" >> "$THOR_UI_OUTPUT"', {
      inputs: [{ name: 'IMAGE', value: '{{ item.path }}' }],
      outputs: [{ name: 'dir', kind: 'path', required: true }]
    }, { onFailure: 'skip-item' })
    const id = start(def)
    await settle(id)
    expect(statusOf(id)).toBe('completed-with-failures')
    const [bad, good] = itemsOf(id)
    expect(bad.status).toBe('skipped')
    expect(stepExec(bad, def, 'prepare')).toMatchObject({ status: 'failed', reason: 'Exit code 2; success is 0. Last output: cannot read image' })
    expect(stepExec(bad, def, 'scan')).toMatchObject({ status: 'skipped', reason: 'Not run: “prepare” failed.' })
    expect(stepExec(bad, def, 'scan').attempts).toHaveLength(0)
    expect(stepExec(bad, def, 'prepare').attempts[0].outputTail).toContain('cannot read image')
    // The cleanup needs the prepared folder, which the failed step never reported: it waits, and says why.
    expect(stepExec(bad, def, 'release')).toMatchObject({ status: 'blocked', reason: expect.stringMatching(/^Needs the value “dir” of “prepare”, but that step failed\. \(\{\{ steps\.prepare\.dir \}\}\)$/) })
    expect(outstanding(runOf(id)).map((o) => o.kind)).toEqual(expect.arrayContaining(['cleanup', 'failed-step']))
    expect(good.status).toBe('completed')
    expect(scans.enqueued.map((c) => c.sourceHostname)).toEqual(['good'])
  })

  it('fails a command that does not report a required output, and stops the run when its policy says so', async () => {
    const def = definition([
      step('input-list', 'list', { columns: ['value'], rows: [['a'], ['b']] }),
      loop('each', '{{ steps.list.items }}', [command('mount', 'echo "mounted, but no output"', { outputs: [{ name: 'dir', kind: 'path', required: true }] }), scan('scan', '{{ item }}', '{{ steps.mount.dir }}')])
    ])
    const id = start(def)
    await settle(id)
    expect(statusOf(id)).toBe('failed')
    const [a, b] = itemsOf(id)
    expect(a.status).toBe('failed')
    expect(stepExec(a, def, 'mount').reason).toMatch(/Required outputs: Not reported: dir/)
    expect(b.status).toBe('not-run')
    expect(scans.enqueued).toHaveLength(0)
  })

  it('treats stderr as output, not as failure, and retries with a delay before giving up', async () => {
    const marker = path.join(base, 'count')
    const def = definition([command('flaky', `echo warning >&2; n=$(cat "${marker}" 2>/dev/null || echo 0); echo $((n+1)) > "${marker}"; [ $n -ge 2 ]`, {}, { retry: { count: 3, delaySec: 0.05 } })])
    const id = start(def)
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    const exec = runOf(id).nodes[0] as StepExec
    expect(exec.attempts.map((a) => a.outcome)).toEqual(['failed', 'failed', 'succeeded'])
    expect(exec.attempts[0].outputTail).toContain('warning')
  })

  it('waits for the person after a failure with "pause", and goes on after a retry', async () => {
    const marker = path.join(base, 'ready')
    const def = definition([
      step('input-list', 'list', { columns: ['value'], rows: [['a'], ['b']] }),
      loop('each', '{{ steps.list.items }}', [command('check', `[ -e "${marker}" ]`, {}, { onFailure: 'pause' })])
    ])
    const id = start(def)
    await waitFor(id, 'needs-attention')
    expect(itemsOf(id).map((i) => i.status)).toEqual(['attention', 'pending'])
    const o = outstanding(runOf(id)).find((x) => x.kind === 'attention')!
    expect(o.actions).toEqual(['retry', 'skip-item', 'stop'])
    fs.writeFileSync(marker, '')
    expect(engine.retry(id, { item: 0, stepId: o.stepId! })).toEqual({ ok: true })
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    expect(stepExec(itemsOf(id)[0], def, 'check').attempts).toHaveLength(2)
  })

  it('offers no retry for the steps of a run the person stopped while it waited: that run is started again instead', async () => {
    const def = definition([
      step('input-list', 'list', { columns: ['value'], rows: [['a'], ['b']] }),
      loop('each', '{{ steps.list.items }}', [command('check', 'echo "access denied" >&2; exit 5', {}, { onFailure: 'pause' })])
    ])
    const id = start(def)
    await waitFor(id, 'needs-attention')
    expect(outstanding(runOf(id)).find((x) => x.kind === 'attention')?.message).toBe('Exit code 5; success is 0. Last output: access denied')
    engine.stop(id)
    await settle(id)
    expect(statusOf(id)).toBe('stopped')
    expect(outstanding(runOf(id))).toEqual([])
    expect(engine.retryPlan(id, { item: 0, stepId: stepExec(itemsOf(id)[0], def, 'check').stepId })).toMatchObject({ ok: false, reason: expect.stringMatching(/Start the workflow again/) })
  })

  it('pauses at the next boundary: the active item finishes, no new one starts until resumed', async () => {
    const def = definition([
      step('input-list', 'list', { columns: ['value'], rows: [['a'], ['b'], ['c']] }),
      loop('each', '{{ steps.list.items }}', [command('job', 'sleep 0.4')])
    ])
    const id = start(def)
    await until(() => itemsOf(id)[0]?.status === 'active')
    expect(engine.pause(id)).toEqual({ ok: true })
    expect(statusOf(id)).toBe('pausing')
    await waitFor(id, 'paused')
    expect(itemsOf(id).map((i) => i.status)).toEqual(['completed', 'pending', 'pending'])
    engine.resume(id)
    await settle(id)
    expect(itemsOf(id).map((i) => i.status)).toEqual(['completed', 'completed', 'completed'])
  })

  it('stops: ends running commands and scans, runs cleanup for stopped items and marks the rest as not run', async () => {
    const def = definition([
      step('input-list', 'list', { columns: ['value'], rows: [['a'], ['b'], ['c'], ['d'], ['e']] }),
      loop(
        'each',
        '{{ steps.list.items }}',
        [command('connect', 'echo "mount=$THOR_UI_WORK_DIR" >> "$THOR_UI_OUTPUT"; sleep 30', { outputs: [{ name: 'mount', kind: 'path', required: true }] })],
        [cleanup(command('disconnect', 'echo cleaned'), ['connect'])],
        { maxActive: 3 }
      )
    ])
    const id = start(def)
    await until(() => itemsOf(id).filter((i) => i.status === 'active').length === 3 && itemsOf(id).every((i, n) => n >= 3 || stepExec(i, def, 'connect').attempts[0]?.phase === 'running'))
    const started = Date.now()
    engine.stop(id)
    expect(['stopping', 'stopped']).toContain(statusOf(id))
    await settle(id)
    expect(Date.now() - started).toBeLessThan(5000)
    expect(statusOf(id)).toBe('stopped')
    const items = itemsOf(id)
    expect(items.map((i) => i.status)).toEqual(['cancelled', 'cancelled', 'cancelled', 'not-run', 'not-run'])
    expect(items.slice(0, 3).every((i) => stepExec(i, def, 'connect').status === 'cancelled' && stepExec(i, def, 'disconnect').status === 'succeeded')).toBe(true)
  })

  it('stops a queued or running scan through the scan queue', async () => {
    scans.fallback = { state: 'Completed', ms: 5000 }
    const id = start(subdirectories(folders('A')))
    await until(() => scans.enqueued.length === 1 && scans.get(scans.enqueued[0].id)?.state === 'Running')
    engine.stop(id)
    await settle(id)
    expect(scans.get(scans.enqueued[0].id)!.state).toBe('Cancelled')
    expect(itemsOf(id)[0].status).toBe('cancelled')
  })

  it('keeps a failed cleanup as outstanding work that can be retried alone, without another scan', async () => {
    const marker = path.join(base, 'can-clean')
    const def = definition([
      step('input-list', 'list', { columns: ['value'], rows: [[path.join(folders('X'), 'X')]] }),
      loop('each', '{{ steps.list.items }}', [scan('scan', 'X', '{{ item }}')], [cleanup(command('release', `[ -e "${marker}" ] || { echo "device busy" >&2; exit 1; }`))])
    ])
    const id = start(def)
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    const o = outstanding(runOf(id))
    expect(o).toEqual([expect.objectContaining({ kind: 'cleanup', title: 'release (' + path.join(base, 'ev', 'X') + ')', actions: ['retry', 'mark-handled'], message: 'Exit code 1; success is 0. Last output: device busy' })])
    expect(engine.retryPlan(id, { item: 0, stepId: o[0].stepId! })).toMatchObject({ ok: true, mode: 'direct', notes: ['Nothing else runs.'] })
    fs.writeFileSync(marker, '')
    expect(engine.retry(id, { item: 0, stepId: o[0].stepId! })).toEqual({ ok: true })
    await until(() => stepExec(itemsOf(id)[0], def, 'release').status === 'succeeded')
    expect(outstanding(runOf(id))).toEqual([])
    expect(scans.enqueued).toHaveLength(1)
    expect(statusOf(id)).toBe('completed')
  })

  it('lets the person mark a failed cleanup as handled: it leaves the open actions without running, and the decision is recorded', async () => {
    const def = definition([
      step('input-list', 'list', { columns: ['value'], rows: [['a']] }),
      loop('each', '{{ steps.list.items }}', [command('job', 'true')], [cleanup(command('release', 'echo "device busy" >&2; exit 1'))])
    ])
    const id = start(def)
    await settle(id)
    const [o] = outstanding(runOf(id))
    expect(o.kind).toBe('cleanup')
    expect(engine.markHandled(id, { item: 0, stepId: o.stepId! })).toEqual({ ok: true })
    await until(() => outstanding(runOf(id)).length === 0)
    expect(stepExec(itemsOf(id)[0], def, 'release')).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/^Marked as handled by you/) })
    expect(stepExec(itemsOf(id)[0], def, 'release').attempts).toHaveLength(1)
    expect(runOf(id).actions.at(-1)).toMatchObject({ action: 'marked a cleanup step as handled', target: 'release (a)' })
  })

  it('retries a failed publication without another scan', async () => {
    const dest = path.join(base, 'out')
    const def = images(imageDir('disk1.img'), dest)
    const each = def.steps[1] as ForEachNode
    each.steps[2].onFailure = 'skip-item'
    // Somebody else's file has the name the report would get.
    scans.prepareReplies = []
    const id1 = start(def)
    await until(() => scans.enqueued.length === 1)
    fs.mkdirSync(dest, { recursive: true })
    const name = `disk1_${scans.enqueued[0].id}_thor.html`
    fs.writeFileSync(path.join(dest, name), 'not ours')
    await settle(id1)
    expect(statusOf(id1)).toBe('completed-with-failures')
    const item = itemsOf(id1)[0]
    const publish = stepExec(item, def, 'publish')
    expect(publish.reason).toMatch(/exists already.*never overwritten/)
    expect(scans.get(scans.enqueued[0].id)!.state).toBe('Completed')
    // The prepared copy was released by cleanup; publishing does not need it, so the retry is direct.
    const plan = engine.retryPlan(id1, { item: 0, stepId: publish.stepId })
    expect(plan).toMatchObject({ ok: true, mode: 'direct', steps: [expect.objectContaining({ title: 'publish' })] })
    fs.rmSync(path.join(dest, name))
    expect(engine.retry(id1, { item: 0, stepId: publish.stepId })).toEqual({ ok: true })
    await settle(id1)
    expect(statusOf(id1)).toBe('completed')
    expect(scans.enqueued).toHaveLength(1)
    expect(fs.readFileSync(path.join(dest, name), 'utf8')).toBe('<html>disk1</html>')
    const again = itemsOf(id1)[0]
    expect(again.round).toBe(2)
    expect(again.history).toHaveLength(1)
    // Nothing was prepared again for the retry, so the cleanup had nothing to undo.
    expect(stepExec(again, def, 'release')).toMatchObject({ status: 'not-needed', reason: expect.stringMatching(/Nothing to undo/) })
  })

  it('says that preparation has to run again before a scan is retried after cleanup undid it', async () => {
    scans.plans = [{ state: 'Failed', error: 'THOR crashed' }]
    const def = images(imageDir('disk1.img'), path.join(base, 'out'))
    ;(def.steps[1] as ForEachNode).steps[1].onFailure = 'skip-item'
    const id = start(def)
    await settle(id)
    const item = itemsOf(id)[0]
    expect(stepExec(item, def, 'scan').reason).toMatch(/ended “Failed”: THOR crashed/)
    const plan = engine.retryPlan(id, { item: 0, stepId: stepExec(item, def, 'scan').stepId })
    expect(plan).toMatchObject({ ok: true, mode: 'from' })
    expect(plan.steps.map((s) => s.title)).toEqual(['prepare', 'scan'])
    expect(plan.steps[0].reason).toMatch(/^Reversed by the cleanup step “release” at .*, so it has to run again\.$/)
    engine.retry(id, { item: 0, stepId: stepExec(item, def, 'scan').stepId })
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    expect(scans.enqueued).toHaveLength(2)
    expect(stepExec(itemsOf(id)[0], def, 'prepare').attempts[0].n).toBe(2)
    // The failed scan keeps its state.
    expect(scans.get(scans.enqueued[0].id)!.state).toBe('Failed')
  })

  it('identifies interrupted work after a restart and never runs an uncertain command again by itself', async () => {
    const def = definition([
      step('input-list', 'list', { columns: ['value'], rows: [['a']] }),
      loop('each', '{{ steps.list.items }}', [command('copy', 'sleep 30')], [cleanup(command('undo', 'echo undone'), ['copy'])])
    ])
    const id = start(def)
    await until(() => !!itemsOf(id)[0] && stepExec(itemsOf(id)[0], def, 'copy').attempts[0]?.phase === 'running')
    engine.flush()
    // THOR UI ends without a chance to stop anything: a second engine reads what the first one wrote.
    const next = newEngine()
    next.restore()
    expect(statusOf(id, next)).toBe('interrupted')
    const exec = stepExec(itemsOf(id, next)[0], def, 'copy')
    expect(exec).toMatchObject({ status: 'uncertain', reason: expect.stringMatching(/may have finished, failed or still be running/) })
    expect(itemsOf(id, next)[0].status).toBe('attention')
    expect(outstanding(runOf(id, next)).map((o) => o.kind)).toEqual(['interrupted', 'uncertain'])
    // Nothing is decided before Continue, which asks for the secrets again: a decision would otherwise start the item at once.
    const copy = { item: 0, stepId: exec.stepId }
    expect(next.resolve(id, copy, 'run-again')).toMatchObject({ ok: false, error: expect.stringMatching(/^Choose Continue first/) })
    expect(next.retryPlan(id, copy)).toMatchObject({ ok: false, reason: expect.stringMatching(/^Choose Continue first/) })
    expect(statusOf(id, next)).toBe('interrupted')
    expect(next.resume(id)).toEqual({ ok: true })
    await new Promise((r) => setTimeout(r, 200))
    expect(statusOf(id, next)).toBe('needs-attention')
    expect(stepExec(itemsOf(id, next)[0], def, 'copy').attempts).toHaveLength(1)
    // Cleanup does not run while the command may still hold what it was doing, until the person says so.
    next.stop(id)
    await settle(id, next)
    expect(stepExec(itemsOf(id, next)[0], def, 'undo')).toMatchObject({ status: 'blocked', reason: expect.stringMatching(/could not be confirmed to have ended/) })
    expect(next.runCleanupAnyway(id, { item: 0, stepId: stepExec(itemsOf(id, next)[0], def, 'undo').stepId })).toEqual({ ok: true })
    await until(() => stepExec(itemsOf(id, next)[0], def, 'undo').status === 'succeeded')
  })

  it('takes over a scan that finished while THOR UI was closed', async () => {
    scans.fallback = { state: 'Completed', ms: 400 }
    const def = subdirectories(folders('A'))
    const id = start(def)
    await until(() => scans.enqueued.length === 1 && !!itemsOf(id)[0] && stepExec(itemsOf(id)[0], def, 'scan').status === 'running')
    engine.flush()
    const snapshot = JSON.parse(JSON.stringify(runOf(id))) as WorkflowRun
    await until(() => scans.get(scans.enqueued[0].id)!.state === 'Completed')
    engine.killAll()
    engine.dispose()
    // Write back the record as it was when THOR UI "ended".
    store.saveRun(snapshot, true)
    const next = newEngine()
    next.restore()
    const exec = stepExec(itemsOf(id, next)[0], def, 'scan')
    expect(exec.status).toBe('succeeded')
    expect(exec.attempts[0].warnings).toContain('THOR finished this scan while THOR UI was closed.')
    next.resume(id)
    await settle(id, next)
    expect(statusOf(id, next)).toBe('completed')
  })

  it('never writes a secret to disk and conceals it in what it shows', async () => {
    const secret = 'pa$$ w0rd&"x'
    const def = definition([command('login', 'echo "using $PW"; echo "token=$PW" >> "$THOR_UI_OUTPUT"', { inputs: [{ name: 'PW', value: '{{ params.pw }}' }], outputs: [{ name: 'token', kind: 'text', required: true }] })], {
      parameters: [{ name: 'pw', label: 'Password', type: 'secret', required: true }]
    })
    const id = start(def, {}, { pw: secret })
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    engine.flush()
    const attempt = (runOf(id).nodes[0] as StepExec).attempts[0]
    expect(attempt.preview!.inputs).toEqual([{ name: 'PW', value: '«secret»', sensitive: true }])
    expect(attempt.outputTail).toContain('using «secret»')
    const grep = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? grep(path.join(dir, e.name)) : fs.readFileSync(path.join(dir, e.name), 'utf8').includes(secret) ? [path.join(dir, e.name)] : []))
    // The outputs file is the command's own: what it writes there is its business. Everything THOR UI writes conceals the secret.
    expect(grep(path.join(results, 'workflow-runs')).filter((f) => !f.endsWith('.outputs.txt'))).toEqual([])
    expect(runOf(id).params).toEqual({ pw: { secret: true } })
    expect(engine.start(def, {}, { pw: 'abc' })).toEqual({ issues: [expect.objectContaining({ message: expect.stringMatching(/too short/) })] })
  })

  it('waits while THOR cannot be asked, and fails a scan THOR UI refuses with the reason', async () => {
    scans.prepareReplies = [{ wait: 'thor-util is updating THOR.' }, {}]
    const def = subdirectories(folders('A'))
    const id = start(def)
    await settle(id)
    const exec = stepExec(itemsOf(id)[0], def, 'scan')
    expect(exec.status).toBe('succeeded')
    const refused = definition([scan('scan', 'X', path.join(base, 'nowhere'))])
    const id2 = start(refused)
    await settle(id2)
    expect(statusOf(id2)).toBe('failed')
    expect((runOf(id2).nodes[0] as StepExec).reason).toMatch(/The scan cannot start: Source unavailable/)
  })

  it('treats findings and incomplete coverage apart from failures', async () => {
    scans.plans = [{ state: 'Completed', partial: true }, { state: 'Completed with issues', partial: true }]
    const def = definition([scan('a', 'A', folders('A')), scan('b', 'B', path.join(base, 'ev', 'A'), {})])
    ;(def.steps[1] as any).config.incompleteCoverage = 'fail'
    const id = start(def)
    await settle(id)
    const [a, b] = runOf(id).nodes as StepExec[]
    expect(a.status).toBe('succeeded')
    expect(a.outputs).toMatchObject({ alerts: '2', coverage: 'incomplete' })
    expect(a.attempts[0].warnings?.[0]).toMatch(/coverage of this scan is incomplete/)
    expect(b).toMatchObject({ status: 'failed', reason: expect.stringMatching(/requires complete coverage/) })
    // The scan itself keeps its state.
    expect(scans.get(scans.enqueued[1].id)!.state).toBe('Completed with issues')
  })

  it('asks for the person when a workflow scan is cancelled outside the workflow', async () => {
    scans.fallback = { state: 'Completed', ms: 5000 }
    const def = subdirectories(folders('A', 'B'))
    const id = start(def)
    await until(() => scans.get(scans.enqueued[0]?.id ?? '')?.state === 'Running')
    scans.cancelFromOutside(scans.enqueued[0].id)
    await waitFor(id, 'needs-attention')
    expect(itemsOf(id)[0].status).toBe('attention')
    expect(stepExec(itemsOf(id)[0], def, 'scan').reason).toMatch(/cancelled outside the workflow/)
    engine.skipItem(id, 0)
    scans.fallback = { state: 'Completed', ms: 20 }
    await settle(id)
    expect(itemsOf(id).map((i) => i.status)).toEqual(['skipped', 'completed'])
  })

  it('starts the subdirectory example as it ships on more than 1,000 folders without asking which', async () => {
    const names = Array.from({ length: 1200 }, (_, n) => `HOST${String(n).padStart(4, '0')}`)
    const def = exampleDefinition('subdirectories', process.platform)
    const id = start(def, { folder: folders(...names) })
    await until(() => scans.enqueued.length > 0, 8000, 'the first scan')
    expect(loopOf(runOf(id))).toMatchObject({ status: 'running' })
    expect(itemsOf(id)).toHaveLength(1200)
    expect(outstanding(runOf(id)).map((o) => o.kind)).not.toContain('choose-items')
    expect(scans.enqueued[0].sourceHostname).toBe('HOST0000')
    engine.stop(id)
    await settle(id)
  })

  it('scans every file once when the subdirectory example goes to depth 2', async () => {
    const ev = path.join(base, 'share')
    for (const f of ['readme.txt', 'Sales/budget.xlsx', 'Sales/WKS1/a.txt', 'Sales/WKS2/b.txt', 'IT/SRV1/c.txt']) {
      fs.mkdirSync(path.dirname(path.join(ev, f)), { recursive: true })
      fs.writeFileSync(path.join(ev, f), f)
    }
    const def = exampleDefinition('subdirectories', process.platform)
    ;(def.steps[0] as Step & { kind: 'find-folders' }).config.depth = 2
    const id = start(def, { folder: ev })
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    const scanned = scans.enqueued.map((c) => [c.sourceHostname, path.relative(ev, c.roots[0].path).split(path.sep).join('/') || '.', !!c.roots[0].withoutSubfolders])
    expect(scanned.sort()).toEqual([
      ['SRV1', 'IT/SRV1', false],
      ['Sales', 'Sales', true],
      ['WKS1', 'Sales/WKS1', false],
      ['WKS2', 'Sales/WKS2', false],
      ['share', '.', true]
    ])
    expect(itemsOf(id).map((i) => i.label)).toEqual(['share (files directly in it)', 'IT/SRV1', 'Sales (files directly in it)', 'Sales/WKS1', 'Sales/WKS2'])
  })

  it('lets the person choose the items before any is processed, and records the choice', async () => {
    const def = subdirectories(folders('A', 'B', 'C'))
    ;(def.steps[1] as ForEachNode).confirmItems = true
    const id = start(def)
    await waitFor(id, 'needs-attention')
    expect(outstanding(runOf(id))[0]).toMatchObject({ kind: 'choose-items' })
    expect(scans.enqueued).toHaveLength(0)
    engine.chooseItems(id, [0, 2])
    await settle(id)
    expect(itemsOf(id).map((i) => i.status)).toEqual(['completed', 'not-run', 'completed'])
    expect(scans.enqueued.map((c) => c.sourceHostname)).toEqual(['A', 'C'])
    expect(runOf(id).actions.map((a) => a.action)).toContain('chose 2 of 3 items')
  })

  it('keeps a run as it was started when the workflow is edited afterwards', async () => {
    const def = subdirectories(folders('A'))
    const id = start(def)
    def.name = 'Renamed'
    ;(def.steps[1] as ForEachNode).steps[0].title = 'changed'
    await settle(id)
    expect(runOf(id).definition.name).toBe('Scan subdirectories')
    expect((runOf(id).definition.steps[1] as ForEachNode).steps[0].title).toBe('scan')
  })

  it('runs workflow cleanup once at the end, by the outcome of the run', async () => {
    const def = definition([command('a', 'exit 1')], {
      cleanup: [cleanup(command('on-failure', 'echo f'), [], ['failure']), cleanup(command('on-success', 'echo s'), [], ['success'])]
    })
    const id = start(def)
    await settle(id)
    expect(statusOf(id)).toBe('failed')
    expect(runOf(id).cleanup.map((e) => e.status)).toEqual(['succeeded', 'not-needed'])
    expect(runOf(id).cleanup[1].reason).toMatch(/Runs only after success; the run ended with a failure/)
  })

  // ---- Found in review: Stop, retries after a stop, cleanup that has to wake the run ----

  it('stops an item that waits for a retry: no pause, its cleanup runs, the run ends stopped', async () => {
    const marker = path.join(base, 'mounted')
    const def = definition([
      step('input-list', 'list', { columns: ['value'], rows: [['a']] }),
      loop('each', '{{ steps.list.items }}', [command('mount', `touch "${marker}"`), command('check', 'exit 3', {}, { onFailure: 'pause', retry: { count: 2, delaySec: 5 } })], [cleanup(command('unmount', `rm -f "${marker}"`), ['mount'])])
    ])
    const id = start(def)
    await until(() => itemsOf(id)[0]?.steps[1]?.status === 'retry-wait')
    engine.stop(id)
    await settle(id)
    expect(statusOf(id)).toBe('stopped')
    const item = itemsOf(id)[0]
    expect(item.status).toBe('cancelled')
    expect(item.steps[1]).toMatchObject({ status: 'cancelled', reason: expect.stringMatching(/^Ended by Stop/) })
    expect(item.cleanup[0].status).toBe('succeeded')
    expect(fs.existsSync(marker)).toBe(false)
    expect(runOf(id).control.pause).toBeUndefined()
  })

  it('stops a top-level step that waits for a retry without leaving the run waiting', async () => {
    const def = definition([command('check', 'exit 3', {}, { onFailure: 'pause', retry: { count: 2, delaySec: 5 } }), command('after', 'true')])
    const id = start(def)
    await until(() => (runOf(id).nodes[0] as StepExec).status === 'retry-wait')
    engine.stop(id)
    await settle(id)
    expect(statusOf(id)).toBe('stopped')
    expect((runOf(id).nodes[1] as StepExec).status).toBe('skipped')
  })

  it('goes on with the items a failure setting left out when the failed step is retried', async () => {
    const flag = path.join(base, 'ok')
    const def = definition([
      step('input-list', 'list', { columns: ['value'], rows: [['a'], ['b'], ['c']] }),
      loop('each', '{{ steps.list.items }}', [command('job', `[ "$V" != a ] || [ -e "${flag}" ]`, { inputs: [{ name: 'V', value: '{{ item }}' }] }, { onFailure: 'stop' })]),
      command('after', 'true')
    ])
    const id = start(def)
    await settle(id)
    expect(statusOf(id)).toBe('failed')
    expect(itemsOf(id).map((i) => i.status)).toEqual(['failed', 'not-run', 'not-run'])
    fs.writeFileSync(flag, '')
    expect(engine.retry(id, { item: 0, stepId: (def.steps[1] as ForEachNode).steps[0].id })).toEqual({ ok: true })
    await until(() => itemsOf(id)[0].round === 2)
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    expect(itemsOf(id).map((i) => i.status)).toEqual(['completed', 'completed', 'completed'])
    expect((runOf(id).nodes[2] as StepExec).status).toBe('succeeded')
  })

  it('does not retry the steps of a run the person stopped, only its cleanup', async () => {
    scans.fallback = { state: 'Completed', ms: 5000 }
    const def = subdirectories(folders('A'))
    const id = start(def)
    await until(() => scans.enqueued.length === 1)
    engine.stop(id)
    await settle(id)
    const plan = engine.retryPlan(id, { item: 0, stepId: (def.steps[1] as ForEachNode).steps[0].id })
    expect(plan).toMatchObject({ ok: false, reason: expect.stringMatching(/was stopped/) })
  })

  it('runs the workflow cleanup again when a retry ran a step it had undone', async () => {
    const dir = path.join(base, 'mnt')
    const flag = path.join(base, 'ok')
    const def = definition(
      [
        command('mount', `mkdir -p "${dir}" && echo "dir=${dir}" >> "$THOR_UI_OUTPUT"`, { outputs: [{ name: 'dir', kind: 'path', required: true }] }),
        command('use', `[ -e "${flag}" ]`, { inputs: [{ name: 'D', value: '{{ steps.mount.dir }}' }] }, { onFailure: 'stop' })
      ],
      { cleanup: [cleanup(command('release', 'rmdir "$D"', { inputs: [{ name: 'D', value: '{{ steps.mount.dir }}' }] }), ['mount'])] }
    )
    const id = start(def)
    await settle(id)
    expect(fs.existsSync(dir)).toBe(false)
    fs.writeFileSync(flag, '')
    const plan = engine.retryPlan(id, { stepId: def.steps[1].id })
    expect(plan.steps.map((x) => x.title)).toEqual(['mount', 'use'])
    engine.retry(id, { stepId: def.steps[1].id })
    await until(() => (runOf(id).nodes[1] as StepExec).status === 'succeeded')
    await settle(id)
    expect(statusOf(id)).toBe('completed')
    expect(runOf(id).cleanup[0]).toMatchObject({ status: 'succeeded' })
    expect(runOf(id).cleanup[0].attempts).toHaveLength(2)
    expect(fs.existsSync(dir)).toBe(false)
  })

  it('wakes the run after a cleanup retry: the next cleanup step and the end follow', async () => {
    const marker = path.join(base, 'second-ran')
    const def = definition([command('job', 'true')], { cleanup: [cleanup(command('slow', 'sleep 0.6')), cleanup(command('second', `touch "${marker}"`))] })
    const id = start(def)
    await until(() => runOf(id).cleanup[0]?.attempts[0]?.phase === 'running')
    engine.flush()
    const snapshot = fs.readFileSync(path.join(engine.get(id)!.folder, 'workflow-run.json'), 'utf8')
    engine.killAll()
    await new Promise((r) => setTimeout(r, 300))
    fs.writeFileSync(path.join(engine.get(id)!.folder, 'workflow-run.json'), snapshot)
    const next = newEngine()
    next.restore()
    expect(runOf(id, next).cleanup[0].status).toBe('uncertain')
    expect(next.resume(id)).toEqual({ ok: true })
    await until(() => runOf(id, next).cleanup[1].status === 'blocked')
    expect(next.retry(id, { stepId: def.cleanup[0].id })).toEqual({ ok: true })
    await settle(id, next)
    expect(runOf(id, next).cleanup.map((e) => e.status)).toEqual(['succeeded', 'succeeded'])
    expect(fs.existsSync(marker)).toBe(true)
  })

  it('holds back the next cleanup step while an earlier one could not be confirmed to have ended', async () => {
    const marker = path.join(base, 'b-ran')
    const e = new WorkflowEngine({
      store: new WorkflowStore(path.join(base, 'defs'), () => path.join(results, 'workflow-runs')),
      scans,
      shells: () => shells,
      killGraceMs: 300,
      minuteMs: 1000,
      exec: async (req) => {
        const r = await runScript(req)
        return req.scriptBase.includes(`${path.sep}detach${path.sep}`) ? { ...r, timedOut: true, terminationUnconfirmed: true } : r
      }
    })
    engines.push(e)
    const def = definition([
      step('input-list', 'list', { columns: ['value'], rows: [['a']] }),
      loop('each', '{{ steps.list.items }}', [command('mount', 'true')], [cleanup(command('detach', 'true'), ['mount']), cleanup(command('rmmnt', `touch "${marker}"`), ['mount'])])
    ])
    const id = start(def, {}, {}, e)
    await settle(id, e)
    const item = itemsOf(id, e)[0]
    expect(item.cleanup.map((c) => c.status)).toEqual(['uncertain', 'blocked'])
    expect(fs.existsSync(marker)).toBe(false)
  })

  it('refuses a secret that is too short when the run continues', async () => {
    const def = definition([command('print', 'echo "pw=$PW"', { inputs: [{ name: 'PW', value: '{{ params.pw }}' }] })], { parameters: [{ name: 'pw', label: 'pw', type: 'secret', required: true }] })
    const id = start(def, {}, { pw: 'longsecret' })
    engine.pause(id)
    await until(() => ['paused', 'completed'].includes(statusOf(id)))
    engine.flush()
    const next = newEngine()
    next.restore()
    expect(next.resume(id, { pw: 'ab' })).toMatchObject({ ok: false, error: expect.stringMatching(/too short/) })
  })
})
