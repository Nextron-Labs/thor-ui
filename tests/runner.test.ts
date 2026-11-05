import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import type { RunConfig, RunSummary, Settings } from '../src/shared/types'

// SIMULATED scanner: a shell script standing in for THOR (posix only). Not a real-scanner test.
// --version (the check for the hidden --progress-output flag) prints a version only when FAKE_PROGRESS is set, as a build that
// knows the flag would; then the "scan" appends progress records (JSON + blank line) like THOR does. This build never knows the
// hidden --command-pipe flag; the live command channel is tested with tests/helpers/fake-thor.cjs (runner-command.test.ts).
const FAKE = `#!/bin/sh
for a in "$@"; do [ "$a" = "--version" ] && V=1; [ "$a" = "--progress-output" ] && HASP=1; [ "$a" = "--command-pipe" ] && HASC=1; done
if [ -n "$V" ]; then
  if [ -n "$HASC" ]; then echo "Usage Error"; exit 1; fi
  if [ -n "$HASP" ] && [ -z "$FAKE_PROGRESS" ]; then echo "Usage Error"; exit 1; fi
  echo "THOR 11.0.0-fake"; exit 0
fi
while [ $# -gt 0 ]; do case "$1" in --json) J="$2";; --overwrite-hostname) H="$2";; --progress-output) P="$2";; esac; shift; done
if [ -n "$FAKE_LOCK" ]; then printf '%s\\n' '{"type":"THOR message","meta":{"level":"Error","module":"Init","time":"t"},"message":"THOR already running"}' > "$J"; exit 1; fi
trap 'echo \'{"type":"THOR message","meta":{"level":"Error","module":"SignalHandler","time":"t"},"message":"Non-interactive mode, exiting."}\' >> "$J"; exit 1' INT
prog() { [ -n "$P" ] && printf '%s\\n\\n' "$1" >> "$P"; }
prog '{"CurrentModuleIndex":0,"TotalModuleCount":0,"CurrentModuleName":"Initializing","ModuleStart":1791816424,"ModuleProgressTotal":0,"ModuleProgressCurrent":0,"WorkerTasks":[],"RecentCpuWaitPercentage":0.0}'
echo '{"type":"THOR message","meta":{"level":"Info","module":"Init","time":"t"},"message":"start"}' > "$J"
echo '{"type":"THOR message","meta":{"level":"Warning","module":"Filescan","time":"t"},"message":"Could not read file"}' >> "$J"
echo '{"type":"THOR assessment","meta":{"level":"Alert","module":"Filescan","time":"t","hostname":"'$H'"},"message":"m","score":90,"subject":{"path":"/a"},"reasons":[{"signature":{"rule_name":"R1"}},{"signature":{"rule_name":"R2"}}],"reason_count":2}' >> "$J"
prog '{"CurrentModuleIndex":1,"TotalModuleCount":1,"CurrentModuleName":"Filescan","ModuleStart":1791816430,"ModuleProgressTotal":10,"ModuleProgressCurrent":0,"WorkerTasks":[{"Element":"/ev/big.zip","Start":1791816430,"StackTrace":[{"Element":"/ev/big.zip","Start":1791816430},{"Element":"/ev/big.zip (parse ZIP archive)","Start":1791816431}]}],"RecentCpuWaitPercentage":0.0}'
i=0; while [ $i -lt \${FAKE_TICKS:-3} ]; do
  sleep 0.2 & wait $!; i=$((i+1))
  prog '{"CurrentModuleIndex":1,"TotalModuleCount":1,"CurrentModuleName":"Filescan","ModuleStart":1791816430,"ModuleProgressTotal":10,"ModuleProgressCurrent":'$((i<8?i:8))',"WorkerTasks":[],"RecentCpuWaitPercentage":0.0}'
done
printf '{"type":"THOR assessment","meta":{"level":"Notice","module":"Filescan","time":"t"},"message":"n"' >> "$J"
echo '}' >> "$J"
[ -n "$FAKE_HOLD" ] && sleep 6 &
[ -n "$FAKE_SCANNED" ] && echo '{"type":"THOR message","meta":{"level":"Info","module":"Filescan","time":"t"},"message":"Finished module","fields":{"scanned_elements":'$FAKE_SCANNED'}}' >> "$J"
[ -z "$FAKE_NOFINISH" ] && echo '{"type":"THOR message","meta":{"level":"Info","module":"Report","time":"t"},"message":"Thor Scan finished"}' >> "$J"
exit \${FAKE_EXIT:-0}
`

function setup(over: Partial<Settings> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-thor-'))
  fs.writeFileSync(path.join(dir, 'thor-macosx'), FAKE, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'thor-linux-64'), FAKE, { mode: 0o755 })
  const settings: Settings = { thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4, auditTrail: false, ...over }
  return { dir, mgr: new RunManager(() => settings), settings }
}
const cfg = (dir: string, id: string, threads = 2): RunConfig => ({
  id, evidenceLabel: 'H', sourceHostname: 'SAME', roots: [{ path: dir }], mappings: [], targetOs: 'auto', threads,
  excludePaths: [], auditTrail: false, outputDir: path.join(dir, id), createdAt: new Date().toISOString()
})
const until = async (f: () => boolean, ms = 8000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 50)) } }
const st = (m: RunManager, id: string) => m.get(id)!.state
// An app that is killed mid-scan leaves a log without THOR's completion message; this removes it to model that.
const withoutFinish = (file: string) =>
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').filter((l) => !/Thor Scan finished/.test(l)).join('\n'))

describe.skipIf(process.platform === 'win32')('RunManager (simulated scanner)', () => {
  it('runs two same-hostname scans concurrently with isolated outputs and correct counts', async () => {
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'a')); mgr.enqueue(cfg(dir, 'b'))
    expect(mgr.activeCount()).toBe(2)
    await until(() => !['Starting', 'Running', 'Finalizing'].includes(st(mgr, 'a')) && !['Starting', 'Running', 'Finalizing'].includes(st(mgr, 'b')))
    for (const id of ['a', 'b']) {
      const s = mgr.get(id)!
      expect(s.state).toBe('Completed with issues') // scanner warning message => issue, never a finding
      expect(s.counts).toEqual({ Alert: 1, Warning: 0, Notice: 1 })
      expect(mgr.issues(id).length).toBe(1)
      expect(mgr.findings(id, { offset: 0, limit: 10 }).rows[0].reasonCount).toBe(2)
      expect(fs.existsSync(path.join(dir, id, 'thor.jsonl'))).toBe(true)
    }
  })
  it('does not hold a scan back because of its threads: scans share the CPU budget, only the concurrency limit queues', async () => {
    const { dir, mgr } = setup({ threadBudget: 2 })
    mgr.enqueue(cfg(dir, 'a')); mgr.enqueue(cfg(dir, 'b')) // 2 threads each against a budget of 2: the old thread rule queued the second
    expect(st(mgr, 'b')).not.toBe('Queued')
    expect(mgr.activeCount()).toBe(2)
    await until(() => st(mgr, 'a').startsWith('Completed') && st(mgr, 'b').startsWith('Completed'))
  })
  it('starts the next queued run when one finishes', async () => {
    const { dir, mgr } = setup({ maxConcurrent: 1 })
    mgr.enqueue(cfg(dir, 'a')); mgr.enqueue(cfg(dir, 'b'))
    expect(st(mgr, 'b')).toBe('Queued')
    await until(() => st(mgr, 'b') !== 'Queued')
    await until(() => st(mgr, 'b').startsWith('Completed'))
  })
  it('starts waiting runs when the concurrency limit is raised, without waiting for a scan to end', async () => {
    process.env.FAKE_TICKS = '15'
    const { dir, mgr, settings } = setup({ maxConcurrent: 1 })
    for (const id of ['a', 'b', 'c', 'd']) mgr.enqueue(cfg(dir, id, 1))
    expect(['b', 'c', 'd'].map((id) => st(mgr, id))).toEqual(['Queued', 'Queued', 'Queued'])
    settings.maxConcurrent = 3 // as the settings page saves it
    mgr.settingsChanged()
    expect(mgr.activeCount()).toBe(3) // regression: the two free slots stayed empty until the scan that was running ended
    expect(['a', 'b', 'c'].map((id) => st(mgr, id)).includes('Queued')).toBe(false)
    expect(st(mgr, 'd')).toBe('Queued')
    mgr.cancelAll()
    await until(() => ['a', 'b', 'c', 'd'].every((id) => st(mgr, id) === 'Cancelled'))
    delete process.env.FAKE_TICKS
  })
  it('keeps running scans and the queue as they are when the concurrency limit is lowered', async () => {
    process.env.FAKE_TICKS = '15'
    const { dir, mgr, settings } = setup({ maxConcurrent: 2 })
    for (const id of ['a', 'b', 'c']) mgr.enqueue(cfg(dir, id, 1))
    expect(st(mgr, 'c')).toBe('Queued')
    settings.maxConcurrent = 1
    mgr.settingsChanged()
    expect(mgr.activeCount()).toBe(2) // nothing is stopped
    expect(st(mgr, 'c')).toBe('Queued')
    await until(() => st(mgr, 'a').startsWith('Completed') && st(mgr, 'b').startsWith('Completed'), 15000)
    await until(() => st(mgr, 'c') !== 'Queued') // the queue moves again once both are done and a slot is free
    mgr.cancelAll()
    await until(() => ['a', 'b', 'c'].every((id) => ['Cancelled', 'Completed', 'Completed with issues'].includes(st(mgr, id))))
    delete process.env.FAKE_TICKS
  })
  it('announces a run that has to queue, so the UI knows it exists immediately', async () => {
    process.env.FAKE_TICKS = '10'
    const { dir, mgr } = setup({ maxConcurrent: 1 })
    const seen: string[] = []
    mgr.on('update', (s: RunSummary) => seen.push(`${s.config.id}:${s.state}`))
    mgr.enqueue(cfg(dir, 'a', 1))
    mgr.enqueue(cfg(dir, 'b', 1))
    expect(seen).toContain('b:Queued') // regression: a queued scan was invisible to the UI until something else changed
    mgr.cancelAll()
    await until(() => ['a', 'b'].every((id) => st(mgr, id) === 'Cancelled'))
    delete process.env.FAKE_TICKS
  })
  it('follows THOR\'s progress stream, keeps the last reported coverage, and ends without needing a 100% record', async () => {
    process.env.FAKE_PROGRESS = '1'
    process.env.FAKE_TICKS = '8'
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'p', 1))
    await until(() => (mgr.get('p')!.progress.percent ?? -1) > 0, 8000)
    const live = mgr.get('p')!.progress
    expect(live).toMatchObject({ reporting: true, phase: 'Filescan', unit: 'files', scope: 'module', total: 10 })
    expect(live.stale).toBe(false)
    expect(mgr.command('p')).toContain('--progress-output')
    await until(() => st(mgr, 'p').startsWith('Completed'))
    const end = mgr.get('p')!
    expect(end.progressFile).toBe(path.join(dir, 'p', 'progress.jsonl'))
    expect(end.progress.stale).toBe(true) // no longer live
    expect(end.progress.completed).toBe(8) // the stream never reached 10 of 10; the state comes from the process and the log
    expect(end.state).toBe('Completed with issues')
    expect(mgr.progressDetail('p')!.moduleName).toBe('Filescan')
    // The app was closed mid-scan: the manifest still says Running and has no progress. Restore recovers the coverage from the progress file.
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'p', 'run.json'), 'utf8'))
    withoutFinish(path.join(dir, 'p', 'thor.jsonl'))
    fs.writeFileSync(path.join(dir, 'p', 'run.json'), JSON.stringify({ ...manifest, state: 'Running', progress: { stale: false }, endedAt: undefined }))
    const m2 = new RunManager(() => ({ thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4, auditTrail: false }))
    await m2.restore([path.join(dir, 'p')])
    expect(m2.get('p')!.state).toBe('Interrupted')
    expect(m2.get('p')!.progress).toMatchObject({ completed: 8, total: 10, stale: true, phase: 'Filescan' })
    delete process.env.FAKE_PROGRESS
    delete process.env.FAKE_TICKS
  })
  it('runs without the flag when this THOR build does not know it', async () => {
    delete process.env.FAKE_PROGRESS
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'n', 1))
    await until(() => st(mgr, 'n').startsWith('Completed'))
    expect(mgr.get('n')!.progressFile).toBeUndefined()
    expect(mgr.get('n')!.progress.reporting).toBeFalsy()
    expect(mgr.command('n')).not.toContain('--progress-output')
    expect(mgr.get('n')!.counts.Alert).toBe(1) // the scan itself is unaffected
  })
  it('finishes a run even when a helper process keeps THOR\'s output pipes open', async () => {
    process.env.FAKE_HOLD = '1' // the script leaves "sleep 6" running in the background with the same stdout/stderr
    const { dir, mgr } = setup()
    const t0 = Date.now()
    mgr.enqueue(cfg(dir, 'h', 1))
    await until(() => st(mgr, 'h').startsWith('Completed'), 5500)
    expect(Date.now() - t0).toBeLessThan(5500) // not 6 s+: the run did not wait for the helper
    delete process.env.FAKE_HOLD
  })
  it('cancelling while the start-up check is still running ends Cancelled and never launches THOR', async () => {
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'c', 1))
    mgr.cancel('c')
    await until(() => st(mgr, 'c') === 'Cancelled')
    expect(fs.existsSync(path.join(dir, 'c', 'thor.jsonl'))).toBe(false)
  })
  it('cancels one run only, keeps partial findings and leaves the other running', async () => {
    process.env.FAKE_TICKS = '25'
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'a')); mgr.enqueue(cfg(dir, 'b'))
    await until(() => mgr.get('a')!.counts.Alert === 1)
    mgr.cancel('a')
    await until(() => st(mgr, 'a') === 'Cancelled')
    expect(mgr.get('a')!.partial).toBe(true)
    expect(mgr.get('a')!.counts.Alert).toBe(1)
    expect(['Running', 'Starting']).toContain(st(mgr, 'b'))
    expect(mgr.issues('a').some((i) => i.module === 'SignalHandler')).toBe(false) // expected on user cancel
    mgr.cancel('b'); await until(() => st(mgr, 'b') === 'Cancelled')
    delete process.env.FAKE_TICKS
  })
  it('flags a zero exit without THOR\'s completion message', async () => {
    process.env.FAKE_NOFINISH = '1'
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'n')); await until(() => st(mgr, 'n').startsWith('Completed'))
    delete process.env.FAKE_NOFINISH
    expect(mgr.issues('n').some((i) => /no completion message/.test(i.message))).toBe(true)
  })
  it('restores runs from a folder that moved, reading the log where the manifest was found', async () => {
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'm'))
    await until(() => st(mgr, 'm').startsWith('Completed'))
    // A lab drive got a new letter / mount point: the manifest still names the old absolute paths.
    const moved = path.join(dir, 'moved')
    fs.mkdirSync(moved)
    fs.cpSync(path.join(dir, 'm'), path.join(moved, 'm'), { recursive: true })
    fs.rmSync(path.join(dir, 'm'), { recursive: true })
    const m2 = new RunManager(() => ({ thorDir: dir, resultsDir: moved, maxConcurrent: 2, threadBudget: 4, auditTrail: false }))
    await m2.restore([path.join(moved, 'm')])
    expect(m2.get('m')!.counts.Alert).toBe(1)
    expect(m2.get('m')!.config.outputDir).toBe(path.join(moved, 'm'))
    expect(m2.get('m')!.jsonPath.startsWith(moved)).toBe(true)
    expect((await m2.finding('m', 0)).row.severity).toBe('Alert') // details are read from the moved log
  })
  it('restores a scan that THOR finished on its own after the app was killed as Completed, not Interrupted', async () => {
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'k'))
    await until(() => st(mgr, 'k').startsWith('Completed'))
    // The app died while the scan ran, so the manifest still says Running. THOR carried on and logged its completion message.
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'k', 'run.json'), 'utf8'))
    fs.writeFileSync(path.join(dir, 'k', 'run.json'), JSON.stringify({ ...manifest, state: 'Running', partial: true, endedAt: undefined, exitCode: undefined }))
    const m2 = new RunManager(() => ({ thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4, auditTrail: false }))
    await m2.restore([path.join(dir, 'k')])
    expect(m2.get('k')!.state.startsWith('Completed')).toBe(true)
    expect(m2.get('k')!.partial).toBe(false)
    expect(m2.get('k')!.counts.Alert).toBe(1)
  })
  it('marks non-zero exit as Failed and restores active runs as Interrupted', async () => {
    process.env.FAKE_EXIT = '3'
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'f')); await until(() => st(mgr, 'f') === 'Failed')
    delete process.env.FAKE_EXIT
    const run = JSON.parse(fs.readFileSync(path.join(dir, 'f', 'run.json'), 'utf8')) as RunSummary
    withoutFinish(path.join(dir, 'f', 'thor.jsonl'))
    run.state = 'Running'; fs.writeFileSync(path.join(dir, 'f', 'run.json'), JSON.stringify(run))
    const m2 = new RunManager(() => ({ thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4, auditTrail: false }))
    await m2.restore([path.join(dir, 'f')])
    expect(m2.get('f')!.state).toBe('Interrupted'); expect(m2.get('f')!.counts.Alert).toBe(1)
    // elapsed time must not keep growing: the end is the last write to the log
    expect(m2.get('f')!.endedAt).toBeTruthy()
    expect(Date.parse(m2.get('f')!.endedAt!)).toBeLessThanOrEqual(Date.now())
  })
})

describe.skipIf(process.platform === 'win32')('scans without lab mode (simulated scanner)', () => {
  const fileScan = (dir: string, id: string): RunConfig => ({ ...cfg(dir, id), mode: 'filescan' })
  const finished = (m: RunManager, id: string) => ['Completed', 'Completed with issues', 'Failed'].includes(st(m, id))

  it('runs one scan at a time: the next waits in the queue however many are allowed', async () => {
    const { dir, mgr } = setup({ maxConcurrent: 4 })
    mgr.enqueue(fileScan(dir, 'a'))
    mgr.enqueue(fileScan(dir, 'b'))
    expect(st(mgr, 'b')).toBe('Queued')
    expect(mgr.activeCount()).toBe(1)
    // file scan flags, no lab mode
    expect(mgr.command('a')).toContain('-a Filescan')
    expect(mgr.command('a')).not.toContain('--lab')
    await until(() => st(mgr, 'b') !== 'Queued')
    expect(finished(mgr, 'a')).toBe(true) // it started only after the first had ended
    await until(() => finished(mgr, 'b'))
  })

  it('a file scan waits for running lab scans, and lab scans wait for a running file scan', async () => {
    const { dir, mgr } = setup({ maxConcurrent: 4 })
    mgr.enqueue(cfg(dir, 'lab1'))
    mgr.enqueue(fileScan(dir, 'file1'))
    expect(st(mgr, 'file1')).toBe('Queued')
    await until(() => finished(mgr, 'lab1') && st(mgr, 'file1') !== 'Queued')
    await until(() => finished(mgr, 'file1'))
    mgr.enqueue(fileScan(dir, 'file2'))
    mgr.enqueue(cfg(dir, 'lab2'))
    expect(st(mgr, 'lab2')).toBe('Queued')
    await until(() => finished(mgr, 'file2') && finished(mgr, 'lab2'))
  })

  it('explains the lock when THOR refuses to start because another scan runs', async () => {
    process.env.FAKE_LOCK = '1'
    try {
      const { dir, mgr } = setup()
      mgr.enqueue(fileScan(dir, 'x'))
      await until(() => finished(mgr, 'x'))
      expect(st(mgr, 'x')).toBe('Failed')
      const issues = mgr.issues('x')
      expect(issues.some((i) => i.origin === 'thor' && /THOR already running/.test(i.message))).toBe(true)
      const hint = issues.find((i) => i.origin === 'launcher')
      expect(hint?.message).toMatch(/Another THOR scan is running/)
      expect(hint?.detail).toMatch(/Forensic Lab license/)
    } finally {
      delete process.env.FAKE_LOCK
    }
  })

  describe('a file scan that looked at nothing', () => {
    // THOR logs "Finished module" with the number of elements it looked at, and ends cleanly, however little that was.
    const scanned = async (n: string, over: Partial<RunConfig> = {}) => {
      process.env.FAKE_SCANNED = n
      try {
        const { dir, mgr } = setup()
        mgr.enqueue({ ...cfg(dir, 's'), ...over })
        await until(() => st(mgr, 's').startsWith('Completed'))
        return { dir, mgr, issue: mgr.issues('s').find((i) => i.message === 'Nothing in the evidence was scanned') }
      } finally {
        delete process.env.FAKE_SCANNED
      }
    }
    it('is reported as a scan issue when THOR scanned no element at all', async () => {
      const { issue } = await scanned('0')
      expect(issue).toMatchObject({ origin: 'thor', level: 'Warning', module: 'Filescan' })
      expect(issue?.detail).toMatch(/looked at nothing/)
      expect(issue?.detail).toMatch(/Full Disk Access/)
    })
    it('is reported too when THOR scanned only the evidence directory itself', async () => {
      const { issue } = await scanned('1')
      expect(issue?.detail).toMatch(/looked at 1 element, no more than the evidence directory itself/)
    })
    it('names the exclusions of the scan, which are the usual cause', async () => {
      const { issue } = await scanned('0', { excludePaths: ['\\\\Users', '\\\\Windows\\\\'] })
      expect(issue?.detail).toContain('This scan had 2 exclusions: \\\\Users  \\\\Windows\\\\.')
    })
    it('is not reported when THOR scanned more than the evidence directories themselves', async () => {
      expect((await scanned('2')).issue).toBeUndefined()
      expect((await scanned('13')).issue).toBeUndefined()
    })
    it('counts every evidence directory, and says nothing when the log has no such record', async () => {
      const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'second-root-'))
      expect((await scanned('2', { roots: [{ path: os.tmpdir() }, { path: dir2 }] })).issue?.detail).toMatch(/no more than the evidence directories itself/)
      expect((await scanned('3', { roots: [{ path: os.tmpdir() }, { path: dir2 }] })).issue).toBeUndefined()
      const { mgr } = setup()
      mgr.enqueue(cfg(os.tmpdir(), 'plain'))
      await until(() => st(mgr, 'plain').startsWith('Completed'))
      expect(mgr.issues('plain').some((i) => i.message === 'Nothing in the evidence was scanned')).toBe(false)
    })
    it('is still there when the run is restored, because it is read from THOR\'s log again', async () => {
      const { dir, issue } = await scanned('0')
      expect(issue).toBeDefined()
      const again = new RunManager(() => ({ thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4, auditTrail: false }))
      await again.restore([path.join(dir, 's')])
      await until(() => again.issues('s').length > 0)
      expect(again.issues('s').filter((i) => i.message === 'Nothing in the evidence was scanned')).toHaveLength(1)
    })
  })
})
