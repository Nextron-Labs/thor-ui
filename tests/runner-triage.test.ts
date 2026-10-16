import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import type { RunConfig, Settings } from '../src/shared/types'

// SIMULATED scanner (tests/helpers/fake-thor.cjs, POSIX only): it writes the findings it is given one after the other while the scan runs.
// What is checked is what this application does with decisions about findings while a scan is still reporting them.
const FAKE = path.join(__dirname, 'helpers', 'fake-thor.cjs')

const managers: RunManager[] = []
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-thor-triage-'))
  for (const name of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec node ${JSON.stringify(FAKE)} "$@"\n`, { mode: 0o755 })
  const settings: Settings = { thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4, auditTrail: false }
  const mgr = new RunManager(() => settings, { cores: 8, command: false })
  managers.push(mgr)
  return { dir, mgr, settings }
}
const cfg = (dir: string, id: string): RunConfig => ({
  id, evidenceLabel: 'H', sourceHostname: 'HOST', roots: [{ path: dir }], mappings: [], targetOs: 'auto', threads: 2,
  excludePaths: [], auditTrail: false, outputDir: path.join(dir, id), createdAt: new Date().toISOString()
})
const until = async (f: () => boolean, ms = 10000) => {
  const t = Date.now()
  while (!f()) {
    if (Date.now() - t > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 30))
  }
}
const finding = (n: number, folder: string) => ({
  type: 'THOR assessment',
  meta: { level: 'Warning', module: 'Filescan', time: `2026-10-16T09:00:${String(n).padStart(2, '0')}.000000+02:00` },
  message: 'Suspicious file found',
  score: 60,
  subject: { type: 'file', path: `/ev/${folder}/file${n}.bin` },
  reasons: [{ type: 'reason', summary: `Rule ${n}`, signature: { score: 60, rule_name: `R_${n}` }, matched: [] }],
  reason_count: 1
})
const page = (m: RunManager, id: string) => m.findings(id, { offset: 0, limit: 100 })

afterEach(async () => {
  for (const m of managers.splice(0)) {
    m.cancelAll()
    await until(() => m.activeCount() === 0, 8000).catch(() => undefined)
  }
  for (const k of ['FAKE_MS', 'FAKE_FINDINGS', 'FAKE_FINDING_MS']) delete process.env[k]
})

describe.skipIf(process.platform === 'win32')('decisions about the findings of a scan that is still running (simulated scanner)', () => {
  it('hides the findings that arrive after the filter was set, keeps a mark on the finding it was set on, and saves both with the scan', async () => {
    process.env.FAKE_FINDINGS = JSON.stringify(Array.from({ length: 16 }, (_, i) => finding(i, i % 2 === 0 ? 'Vendor' : 'Other')))
    process.env.FAKE_FINDING_MS = '120'
    process.env.FAKE_MS = '3500'
    const { dir, mgr, settings } = setup()
    mgr.enqueue(cfg(dir, 't'))
    await until(() => page(mgr, 't').filtered >= 4)
    const early = page(mgr, 't').latest
    expect(early).toBeLessThan(16) // the scan is not done: more findings are coming
    expect(mgr.get('t')!.state).not.toMatch(/^Completed/)

    const added = mgr.addFilter('t', 'Vendor')
    expect(added).toMatchObject({ ok: true, newlyHidden: expect.any(Number) })
    expect(added.newlyHidden).toBeGreaterThan(0)
    const other = page(mgr, 't').rows.find((r) => r.path?.includes('/Other/'))!
    expect(mgr.setRelevant('t', other.seq, true)).toMatchObject({ relevant: 1 })

    await until(() => mgr.get('t')!.state.startsWith('Completed'))
    const done = page(mgr, 't')
    expect(done.latest).toBe(16)
    // all eight Vendor findings are hidden, those that were there when the filter was set and those that came later
    expect(done.rows.some((r) => r.path?.includes('/Vendor/'))).toBe(false)
    expect(done).toMatchObject({ filtered: 8, hidden: 8, relevant: 1 })
    expect(done.rows[0]).toMatchObject({ seq: other.seq, relevant: { at: expect.any(String) } })
    expect(mgr.triage('t')).toMatchObject({ hidden: 8, relevant: 1, filters: [{ text: 'Vendor', hides: 8 }] })

    // another start of the application: the scan is read from its log again, and meets the same decisions
    const again = new RunManager(() => settings, { command: false })
    managers.push(again)
    await again.restore([path.join(dir, 't')])
    const back = page(again, 't')
    expect(back.rows.map((r) => r.seq)).toEqual(done.rows.map((r) => r.seq))
    expect(back).toMatchObject({ filtered: 8, hidden: 8, relevant: 1 })
  })

  it('applies a filter that was set before the scan found anything to what it finds later, and a mark to a finding that is not there yet is not made up', async () => {
    process.env.FAKE_FINDINGS = JSON.stringify(Array.from({ length: 6 }, (_, i) => finding(i, i < 3 ? 'Vendor' : 'Other')))
    process.env.FAKE_FINDING_MS = '100'
    process.env.FAKE_MS = '2000'
    const { dir, mgr } = setup()
    mgr.enqueue(cfg(dir, 'e'))
    // A filter can be typed before the first finding is there.
    expect(mgr.addFilter('e', 'vendor')).toMatchObject({ ok: true, newlyHidden: 0, kept: 0 })
    expect(mgr.setRelevant('e', 0, true)).toBeUndefined() // there is no finding 0 yet
    await until(() => mgr.get('e')!.state.startsWith('Completed'))
    expect(page(mgr, 'e')).toMatchObject({ filtered: 3, hidden: 3, latest: 6 })
    expect(mgr.triage('e')).toMatchObject({ hidden: 3, relevant: 0, unmatched: 0 })
  })
})
