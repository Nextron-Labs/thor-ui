import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import type { UsageSampler } from '../src/main/usage'
import type { RunConfig, Settings } from '../src/shared/types'
import { standInThor } from './helpers/standin-thor'
import { tempDir } from './helpers/temp'

// SIMULATED scanner (tests/helpers/fake-thor.cjs, POSIX only): it plays THOR's side of the command channel and records every command
// it receives. These scans run against the second version of the channel (THOR listens, the application dials in), which is what the
// runner uses for an executable without a marker; tests/runner-command-listen.test.ts covers the first one. The real protocol is
// checked against THOR by scripts/e2e-lite.mjs.
const FAKE = path.join(__dirname, 'helpers', 'fake-thor.cjs')

const managers: RunManager[] = []
function setup(over: Partial<Settings> = {}, opts: ConstructorParameters<typeof RunManager>[1] = {}) {
  const dir = tempDir('fake-thor-cmd-')
  standInThor(dir, FAKE)
  const settings: Settings = { thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4, auditTrail: false, ...over }
  const mgr = new RunManager(() => settings, { cores: 8, ...opts })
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
  delete process.env.FAKE_COMMAND_DELAY
  delete process.env.FAKE_NO_COMMAND
  delete process.env.FAKE_PIPE_ERROR
  delete process.env.FAKE_TASKS
})

describe('RunManager with the live command channel (simulated scanner)', () => {
  it('starts THOR with the CPU limit its budget stands for and the pipe to call back on, then confirms the limit over the channel', async () => {
    process.env.FAKE_MS = '4000'
    const { dir, mgr } = setup({ threadBudget: 4 }) // 4 of 8 cores
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    const a = argsOf(dir, 'a')
    expect(after(a, '--cpu-limit')).toBe('50')
    expect(after(a, '--threads')).toBe('4')
    const pipe = after(a, '--command-pipe')
    expect(pipe).toBe(mgr.get('a')!.launch!.commandPipe)
    // A Unix socket in a private folder, a named pipe on Windows.
    if (process.platform === 'win32') expect(pipe).toMatch(/^\\\\\.\\pipe\\thorlab-/)
    else expect(path.basename(pipe)).toMatch(/\.sock$/)
    expect(mgr.command('a')).toContain(`--command-pipe ${pipe}`)
    expect(mgr.command('a')).toContain('--cpu-limit 50')
    await until(() => calls(dir, 'a').some((c) => c.method === 'SetCPULimit'))
    expect(calls(dir, 'a').filter((c) => c.method === 'SetCPULimit')).toEqual([{ method: 'SetCPULimit', limit: 50 }])
    expect(mgr.get('a')!.resources).toMatchObject({ control: 'connected', cpuLimit: 50 })
    // The key never appears in anything that is shown or stored.
    const manifest = fs.readFileSync(path.join(dir, 'a', 'run.json'), 'utf8')
    expect(manifest).not.toMatch(/ENVPASS/)
    expect(mgr.command('a')).not.toMatch(/ENVPASS/)
  })

  it('applies a changed budget to a running scan at once', async () => {
    process.env.FAKE_MS = '5000'
    const { dir, mgr, settings } = setup({ threadBudget: 8 }) // everything: no limit
    mgr.enqueue(cfg(dir, 'a', 8))
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    await until(() => calls(dir, 'a').some((c) => c.method === 'SetCPULimit'))
    expect(after(argsOf(dir, 'a'), '--cpu-limit')).toBe('100')
    settings.threadBudget = 2 // a quarter of the machine, but THOR does not go below 15 %
    mgr.applyBudget()
    await until(() => mgr.get('a')!.resources?.cpuLimit === 25)
    expect(calls(dir, 'a').filter((c) => c.method === 'SetCPULimit').map((c) => c.limit)).toEqual([100, 25])
    settings.threadBudget = 99 // more than there are cores: all of them
    mgr.applyBudget()
    await until(() => mgr.get('a')!.resources?.cpuLimit === 100)
  })

  it('gives a scan that connects late the budget as it is then, not as it was at launch', async () => {
    process.env.FAKE_MS = '5000'
    process.env.FAKE_COMMAND_DELAY = '1200'
    const { dir, mgr, settings } = setup({ threadBudget: 8 })
    mgr.enqueue(cfg(dir, 'a', 8))
    await until(() => fs.existsSync(path.join(dir, 'a', 'args.json')))
    expect(mgr.get('a')!.resources?.control).toBe('connecting')
    settings.threadBudget = 4
    mgr.applyBudget() // nothing to reach yet
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    await until(() => calls(dir, 'a').some((c) => c.method === 'SetCPULimit'))
    expect(calls(dir, 'a').find((c) => c.method === 'SetCPULimit')!.limit).toBe(50)
  })

  it('lets every running scan have the same limit: scans share the budget instead of waiting for threads', async () => {
    process.env.FAKE_MS = '3000'
    const { dir, mgr } = setup({ threadBudget: 4, maxConcurrent: 2 })
    mgr.enqueue(cfg(dir, 'a', 4))
    mgr.enqueue(cfg(dir, 'b', 4)) // 8 threads on 8 cores with a budget of 4: used to queue, now both run
    expect(mgr.activeCount()).toBe(2)
    await until(() => ['a', 'b'].every((id) => mgr.get(id)!.resources?.control === 'connected'))
    expect(after(argsOf(dir, 'a'), '--cpu-limit')).toBe(after(argsOf(dir, 'b'), '--cpu-limit'))
    expect(mgr.get('a')!.launch!.commandPipe).not.toBe(mgr.get('b')!.launch!.commandPipe) // one channel per scan
  })

  it('still queues beyond the number of concurrent scans', async () => {
    process.env.FAKE_MS = '2500'
    const { dir, mgr } = setup({ maxConcurrent: 1 })
    mgr.enqueue(cfg(dir, 'a'))
    mgr.enqueue(cfg(dir, 'b'))
    expect(mgr.get('b')!.state).toBe('Queued')
    await until(() => mgr.get('b')!.state !== 'Queued', 12000)
  })

  it('runs without live control when this THOR build does not know the channel, and says why', async () => {
    process.env.FAKE_NO_COMMAND = '1'
    const { dir, mgr } = setup({ threadBudget: 4 })
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => mgr.get('a')!.state.startsWith('Completed'))
    const a = argsOf(dir, 'a')
    expect(a).not.toContain('--command-pipe')
    expect(after(a, '--cpu-limit')).toBe('50') // the budget still holds from the start
    expect(mgr.get('a')!.resources).toMatchObject({ control: 'none', cpuLimit: 50 })
    expect(mgr.get('a')!.resources!.controlNote).toMatch(/no command channel/)
    expect(mgr.get('a')!.launch!.commandPipe).toBeUndefined()
    expect(mgr.get('a')!.state).toBe('Completed') // the scan itself is unaffected
  })

  it('says so when THOR knows the flag but cannot set the channel up, without calling the scan a problem', async () => {
    process.env.FAKE_PIPE_ERROR = '1'
    process.env.FAKE_MS = '2500'
    const { dir, mgr } = setup({ threadBudget: 4 })
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => mgr.get('a')!.resources?.controlNote !== undefined)
    // it does not wait for a connection that will never come
    expect(mgr.get('a')!.resources).toMatchObject({ control: 'none' })
    expect(mgr.get('a')!.resources!.controlNote).toMatch(/Failed to initialize command pipe/)
    expect(mgr.get('a')!.resources!.controlNote).toMatch(/fixed when the scan starts/)
    await until(() => mgr.get('a')!.state.startsWith('Completed'))
    // THOR's error is about the controls, not about what was scanned: no scan issue, so no "Completed with issues"
    expect(mgr.issues('a').some((i) => /command pipe/i.test(i.message))).toBe(false)
    expect(mgr.get('a')!.issueCount).toBe(0)
    expect(mgr.get('a')!.state).toBe('Completed')
    const w = await mgr.workers('a')
    expect(w).toBeUndefined() // not running any more
  })

  it('keeps going when THOR never connects to the channel, and removes its folder when the scan ends', async () => {
    process.env.FAKE_MS = '1500'
    process.env.FAKE_COMMAND_DELAY = '60000' // never within this test
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => fs.existsSync(path.join(dir, 'a', 'args.json')))
    const pipe = mgr.get('a')!.launch!.commandPipe!
    // THOR makes the socket in the private folder (this fake never does); the folder is there while the scan runs. Windows: a named pipe, no folder.
    const posix = process.platform !== 'win32'
    if (posix) expect(fs.existsSync(path.dirname(pipe))).toBe(true)
    await until(() => mgr.get('a')!.state.startsWith('Completed'))
    expect(mgr.get('a')!.resources!.control).toBe('none')
    if (posix) expect(fs.existsSync(path.dirname(pipe))).toBe(false)
  })

  it('does not lose the scan when THOR ends the connection by exiting (Stop over the channel)', async () => {
    process.env.FAKE_MS = '8000'
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    mgr.cancel('a') // SIGINT on unix; THOR logs the interruption itself
    await until(() => mgr.get('a')!.state === 'Cancelled')
    expect(mgr.get('a')!.partial).toBe(true)
    expect(mgr.get('a')!.resources!.control).toBe('none')
  })
})

describe('CPU and memory of a scan (simulated scanner, scripted measurements)', () => {
  // A scripted sampler: 2 cores' worth of CPU per second, and memory that climbs to a peak and falls back.
  const mem = [100, 400, 900, 600, 300]
  function scripted(): UsageSampler {
    let n = 0
    const t0 = Date.now()
    return async (pids) => {
      const i = n++
      return new Map(pids.map((pid) => [pid, { cpuSeconds: 2 * ((Date.now() - t0) / 1000), rssKiB: mem[Math.min(i, mem.length - 1)] * 1024, processes: 1 }]))
    }
  }

  it('records memory and CPU while the scan runs, and keeps them after it ended', async () => {
    process.env.FAKE_MS = '2500'
    const { dir, mgr } = setup({}, { sampler: scripted(), sampleMs: 300 })
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => (mgr.get('a')!.resources?.peakMemoryMiB ?? 0) >= 900)
    const live = mgr.get('a')!.resources!
    expect(live.memoryMiB).toBeGreaterThan(0)
    expect(live.trail!.length).toBeGreaterThan(0)
    expect(live.cpuCores).toBeGreaterThan(1) // about 2 cores
    expect(live.cpuCores).toBeLessThan(3.5)
    expect(mgr.usage('a')!.points.length).toBeGreaterThan(2)
    await until(() => mgr.get('a')!.state.startsWith('Completed'))
    const end = mgr.get('a')!
    expect(end.resources!.peakMemoryMiB).toBe(900)
    expect(end.resources!.memoryMiB).toBeUndefined() // nothing is measured any more
    expect(end.resources!.trail).toBeUndefined()
    // Afterwards the samples come from usage.jsonl, and the manifest does not carry the chart trail.
    const series = mgr.usage('a')!
    expect(series.peakMem).toBe(900)
    expect(series.cores).toBe(8)
    expect(Math.max(...series.points.map((p) => p.mem))).toBe(900)
    expect(series.points.every((p) => p.limit === 50)).toBe(true)
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'a', 'run.json'), 'utf8'))
    expect(manifest.resources.peakMemoryMiB).toBe(900)
    expect(manifest.resources.trail).toBeUndefined()
    expect(fs.readFileSync(path.join(dir, 'a', 'usage.jsonl'), 'utf8').trim().split('\n').length).toBe(series.samples)
  })

  it('restores the peak of a scan that was running when the app closed, from its samples', async () => {
    process.env.FAKE_MS = '5000'
    const { dir, mgr } = setup({}, { sampler: scripted(), sampleMs: 300 })
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => (mgr.get('a')!.resources?.peakMemoryMiB ?? 0) >= 600)
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'a', 'run.json'), 'utf8')) // written at the state change: no peak yet
    mgr.cancelAll()
    await until(() => mgr.activeCount() === 0)
    fs.writeFileSync(path.join(dir, 'a', 'run.json'), JSON.stringify({ ...manifest, state: 'Running', endedAt: undefined, resources: { control: 'connected', cpuLimit: 50, cpuCores: 3, memoryMiB: 5, trail: [1, 2] } }))
    const m2 = new RunManager(() => ({ thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4, auditTrail: false }), { cores: 8 })
    await m2.restore([path.join(dir, 'a')])
    expect(m2.get('a')!.state).toBe('Interrupted')
    expect(m2.get('a')!.resources).toMatchObject({ control: 'none', cpuLimit: 50 })
    expect(m2.get('a')!.resources!.peakMemoryMiB).toBeGreaterThanOrEqual(600)
    expect(m2.get('a')!.resources!.memoryMiB).toBeUndefined() // not live any more
    expect(m2.usage('a')!.points.length).toBeGreaterThan(1)
  })

  it('gives up measuring when the system calls fail repeatedly, without touching the scan', async () => {
    process.env.FAKE_MS = '2500'
    const failing: UsageSampler = async () => {
      throw new Error('no ps')
    }
    const { dir, mgr } = setup({}, { sampler: failing, sampleMs: 150 })
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => mgr.get('a')!.resources?.samplingFailed === true)
    await until(() => mgr.get('a')!.state.startsWith('Completed'))
    expect(mgr.get('a')!.state).toBe('Completed')
    expect(mgr.usage('a')!.points).toEqual([])
  })
})

describe('Skipping an element a worker is stuck on (simulated scanner)', () => {
  const file = (p: string, extra: object = {}) => ({ type: 'file', path: p, exists: 'yes', ...extra })
  const now = Math.floor(Date.now() / 1000)
  // Two workers: one on an archive entry that has been running for 20 minutes (stuck), one on a fresh file.
  const tasks = () => [
    [
      { id: 'stuck-0', start: now - 1500, element: file('/ev/big.zip') },
      { id: 'stuck-1', start: now - 1500, element: file('/ev/big.zip') },
      { id: 'stuck-2', start: now - 1200, element: file('/ev/big.zip/inner/dump.bin', { size: 5_000_000_000, unpack_source: ['ZIP'] }) },
      { id: 'stuck-3', start: now - 1200, element: file('/ev/big.zip/inner/dump.bin', { size: 5_000_000_000, unpack_source: ['ZIP'] }) }
    ],
    [{ id: 'fresh-0', start: now - 3, element: file('/ev/fine.exe') }]
  ]

  it('lists what the workers are doing from THOR, and skips the element together with the record of it', async () => {
    process.env.FAKE_MS = '9000'
    process.env.FAKE_TASKS = JSON.stringify(tasks())
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    const snap = (await mgr.workers('a'))!
    expect(snap).toMatchObject({ source: 'command', canSkip: true })
    expect(snap.workers).toHaveLength(2)
    const stuck = snap.workers[0].levels // the longest-running element comes first
    expect(stuck.map((l) => l.element)).toEqual(['/ev/big.zip', '/ev/big.zip/inner/dump.bin'])
    expect(stuck[1]).toMatchObject({ taskId: 'stuck-2', size: 5_000_000_000, unpackedFrom: ['ZIP'] })

    expect(await mgr.skipElement('a', 'stuck-2')).toEqual({ ok: true })
    // THOR was asked to cancel exactly that task, and the scan goes on
    expect(calls(dir, 'a').filter((c) => c.method === 'CancelTask')).toEqual([{ method: 'CancelTask', id: 'stuck-2' }])
    expect(mgr.get('a')!.state).toBe('Running')
    // THOR does not log a skip, so the application records it: as a scan issue, in its own file, and in the manifest at once
    const issue = mgr.issues('a').find((i) => i.origin === 'user')!
    expect(issue).toMatchObject({ level: 'Warning', module: 'Skip', message: 'Element skipped by the user: /ev/big.zip/inner/dump.bin' })
    expect(issue.detail).toMatch(/Element: \/ev\/big\.zip\/inner\/dump\.bin/)
    expect(issue.detail).toMatch(/after (19|20)m \d+s of work/)
    expect(issue.detail).toMatch(/It was inside \/ev\/big\.zip, which THOR continued with/)
    expect(issue.detail).toMatch(/gap in coverage/)
    const rec = JSON.parse(fs.readFileSync(path.join(dir, 'a', 'skipped-elements.jsonl'), 'utf8').trim()) // written before skipElement returned
    expect(rec).toMatchObject({ scan: 'a', element: '/ev/big.zip/inner/dump.bin', container: '/ev/big.zip', taskId: 'stuck-2', skippedInside: [] })
    expect(rec.runningForMs).toBeGreaterThan(19 * 60_000)
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'a', 'run.json'), 'utf8'))
    expect(manifest.extraIssues.some((i: { origin: string }) => i.origin === 'user')).toBe(true)

    // while THOR is stopping it the element shows as being skipped, and asking again does not record a second time
    const during = (await mgr.workers('a'))!.workers.find((w) => w.levels.some((l) => l.taskId === 'stuck-2'))
    if (during) expect(during.levels.map((l) => l.skipping)).toEqual([undefined, true])
    expect((await mgr.skipElement('a', 'stuck-2')).ok).toBe(false)
    expect(mgr.issues('a').filter((i) => i.origin === 'user')).toHaveLength(1)

    // the scan finishes, and the gap shows in its state
    await until(() => mgr.get('a')!.state.startsWith('Completed'), 15000)
    expect(mgr.get('a')!.state).toBe('Completed with issues')
  }, 30000)

  it('does not show a task as being skipped because THOR flagged it: that flag is also set when a task simply finishes', async () => {
    process.env.FAKE_MS = '4000'
    const flagged = tasks()
    flagged[1][0] = { ...flagged[1][0], canceled: true } as (typeof flagged)[1][0]
    process.env.FAKE_TASKS = JSON.stringify(flagged)
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    const snap = (await mgr.workers('a'))!
    expect(snap.workers.flatMap((w) => w.levels).every((l) => !l.skipping)).toBe(true)
    expect((await mgr.skipElement('a', 'fresh-0')).ok).toBe(true) // and it can still be skipped on request
    expect(((await mgr.workers('a'))!.workers.flatMap((w) => w.levels).find((l) => l.taskId === 'fresh-0') ?? { skipping: true }).skipping).toBe(true)
  })

  it('skips a whole archive when asked to, and says everything inside it went too', async () => {
    process.env.FAKE_MS = '6000'
    process.env.FAKE_TASKS = JSON.stringify(tasks())
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    expect((await mgr.skipElement('a', 'stuck-0')).ok).toBe(true) // the outermost level of that worker
    const issue = mgr.issues('a').find((i) => i.origin === 'user')!
    expect(issue.message).toBe('Element skipped by the user: /ev/big.zip')
    expect(issue.detail).toMatch(/Everything inside it was skipped as well: \/ev\/big\.zip\/inner\/dump\.bin/)
    const rec = JSON.parse(fs.readFileSync(path.join(dir, 'a', 'skipped-elements.jsonl'), 'utf8').trim())
    expect(rec.skippedInside).toEqual(['/ev/big.zip/inner/dump.bin'])
    expect(rec.container).toBeUndefined()
  })

  it('does not list THOR’s own work as something to skip, names it from the progress file, and refuses to cancel it', async () => {
    // Measured: with Skip on the walk (shown as "Unknown element") THOR queued 108,476 of 201,941 files and the scan ended as completed
    // with issues at 79 %; nothing in the app said that more than 40 % of the tree had never been looked at.
    process.env.FAKE_MS = '9000'
    process.env.FAKE_TASKS = JSON.stringify([
      [
        { id: 'walk-0', start: now - 30, element: null, text: 'Walking files under /ev' },
        { id: 'walk-1', start: now - 30, element: null, text: '/ev' },
        { id: 'walk-2', start: now - 2, element: null, text: '/ev/Windows' }
      ],
      [{ id: 'info-0', start: now - 1, element: null, text: 'gathering information on /ev/a.exe' }],
      [{ id: 'fresh-0', start: now - 3, element: file('/ev/fine.exe') }]
    ])
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    await until(() => mgr.progressDetail('a') !== undefined, 10000) // the words of THOR's own work are in its progress file
    const snap = (await mgr.workers('a'))!
    const rows = snap.workers.map((w) => w.levels.map((l) => ({ element: l.element, taskId: l.taskId, internal: l.internal })))
    expect(rows).toEqual([
      [{ element: 'Walking files under /ev', taskId: undefined, internal: true }], // the walk, one row however deep it is
      [{ element: '/ev/fine.exe', taskId: 'fresh-0', internal: undefined }],
      [{ element: 'Gathering information on /ev/a.exe', taskId: undefined, internal: true }]
    ])
    expect(JSON.stringify(snap)).not.toMatch(/unknown element/i)
    // the same rule for anyone who asks THOR to cancel one: the walk, a directory in it, and a task collecting information
    for (const id of ['walk-0', 'walk-1', 'walk-2', 'info-0']) expect((await mgr.skipElement('a', id)).error).toMatch(/task of THOR’s own.*not an element/)
    expect(calls(dir, 'a').filter((c) => c.method === 'CancelTask')).toHaveLength(0) // nothing reached THOR
    expect(mgr.issues('a').filter((i) => i.origin === 'user')).toHaveLength(0)
    expect((await mgr.skipElement('a', 'fresh-0')).ok).toBe(true) // a file still can be skipped
    expect(calls(dir, 'a').filter((c) => c.method === 'CancelTask')).toEqual([{ method: 'CancelTask', id: 'fresh-0' }])
  }, 30000)

  it('refuses ids that are stale, steps rather than elements, and scans that are not running, without recording anything', async () => {
    process.env.FAKE_MS = '5000'
    process.env.FAKE_TASKS = JSON.stringify(tasks())
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'a'))
    expect((await mgr.skipElement('a', 'stuck-2')).error).toMatch(/starting up/) // THOR has not even been launched yet
    await until(() => mgr.get('a')!.resources?.control === 'connecting')
    process.env.FAKE_COMMAND_DELAY = '0'
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    expect((await mgr.skipElement('a', 'does-not-exist')).error).toMatch(/already finished/)
    expect((await mgr.skipElement('a', 'stuck-3')).error).toMatch(/step on an element/) // the second line about the same element
    expect((await mgr.skipElement('nope', 'stuck-2')).error).toMatch(/not running/)
    expect(mgr.issues('a').filter((i) => i.origin === 'user')).toHaveLength(0)
    expect(calls(dir, 'a').filter((c) => c.method === 'CancelTask')).toHaveLength(0) // nothing reached THOR
    mgr.cancel('a')
    await until(() => mgr.get('a')!.state === 'Cancelled')
    expect((await mgr.skipElement('a', 'stuck-2')).error).toMatch(/not running/)
    expect(await mgr.workers('a')).toBeUndefined() // nothing is running any more
  })

  it('keeps the record of a skip when the app is closed and reopened', async () => {
    process.env.FAKE_MS = '6000'
    process.env.FAKE_TASKS = JSON.stringify(tasks())
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'a'))
    await until(() => mgr.get('a')!.resources?.control === 'connected')
    await mgr.skipElement('a', 'stuck-2')
    mgr.cancelAll()
    await until(() => mgr.get('a')!.state === 'Cancelled')
    const m2 = new RunManager(() => ({ thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4, auditTrail: false }), { cores: 8 })
    await m2.restore([path.join(dir, 'a')])
    const back = m2.issues('a').find((i) => i.origin === 'user')
    expect(back?.message).toBe('Element skipped by the user: /ev/big.zip/inner/dump.bin')
    expect(m2.get('a')!.issueCount).toBeGreaterThan(0)
  })
})
