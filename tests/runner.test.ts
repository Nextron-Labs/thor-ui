import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import type { RunConfig, RunSummary, Settings } from '../src/shared/types'

// SIMULATED scanner: a shell script standing in for THOR (posix only). Not a real-scanner test.
const FAKE = `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in --json) J="$2";; --overwrite-hostname) H="$2";; esac; shift; done
trap 'echo \'{"type":"THOR message","meta":{"level":"Error","module":"SignalHandler","time":"t"},"message":"Non-interactive mode, exiting."}\' >> "$J"; exit 1' INT
echo '{"type":"THOR message","meta":{"level":"Info","module":"Init","time":"t"},"message":"start"}' > "$J"
echo '{"type":"THOR message","meta":{"level":"Warning","module":"Filescan","time":"t"},"message":"Could not read file"}' >> "$J"
echo '{"type":"THOR assessment","meta":{"level":"Alert","module":"Filescan","time":"t","hostname":"'$H'"},"message":"m","score":90,"subject":{"path":"/a"},"reasons":[{"signature":{"rule_name":"R1"}},{"signature":{"rule_name":"R2"}}],"reason_count":2}' >> "$J"
i=0; while [ $i -lt \${FAKE_TICKS:-3} ]; do sleep 0.2 & wait $!; i=$((i+1)); done
printf '{"type":"THOR assessment","meta":{"level":"Notice","module":"Filescan","time":"t"},"message":"n"' >> "$J"
echo '}' >> "$J"
[ -z "$FAKE_NOFINISH" ] && echo '{"type":"THOR message","meta":{"level":"Info","module":"Report","time":"t"},"message":"Thor Scan finished"}' >> "$J"
exit \${FAKE_EXIT:-0}
`

function setup(over: Partial<Settings> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-thor-'))
  fs.writeFileSync(path.join(dir, 'thor-macosx'), FAKE, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'thor-linux-64'), FAKE, { mode: 0o755 })
  const settings: Settings = { thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4, ...over }
  return { dir, mgr: new RunManager(() => settings) }
}
const cfg = (dir: string, id: string, threads = 2): RunConfig => ({
  id, evidenceLabel: 'H', sourceHostname: 'SAME', roots: [{ path: dir }], mappings: [], targetOs: 'auto', threads,
  excludePaths: [], auditTrail: false, outputDir: path.join(dir, id), createdAt: new Date().toISOString()
})
const until = async (f: () => boolean, ms = 8000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 50)) } }
const st = (m: RunManager, id: string) => m.get(id)!.state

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
  it('queues beyond the thread budget and starts the next run when one finishes', async () => {
    const { dir, mgr } = setup({ threadBudget: 2 })
    mgr.enqueue(cfg(dir, 'a')); mgr.enqueue(cfg(dir, 'b'))
    expect(st(mgr, 'b')).toBe('Queued')
    await until(() => st(mgr, 'b') !== 'Queued')
    await until(() => st(mgr, 'b').startsWith('Completed'))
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
  it('marks non-zero exit as Failed and restores active runs as Interrupted', async () => {
    process.env.FAKE_EXIT = '3'
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'f')); await until(() => st(mgr, 'f') === 'Failed')
    delete process.env.FAKE_EXIT
    const run = JSON.parse(fs.readFileSync(path.join(dir, 'f', 'run.json'), 'utf8')) as RunSummary
    run.state = 'Running'; fs.writeFileSync(path.join(dir, 'f', 'run.json'), JSON.stringify(run))
    const m2 = new RunManager(() => ({ thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4 }))
    await m2.restore([path.join(dir, 'f')])
    expect(m2.get('f')!.state).toBe('Interrupted'); expect(m2.get('f')!.counts.Alert).toBe(1)
  })
})
