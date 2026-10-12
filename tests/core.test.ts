import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildArgs } from '../src/main/args'
import { classify } from '../src/main/events'
import { isInside, normalizeOriginal, serializeMapping, validateScope } from '../src/main/pathmap'
import { JsonlTailer } from '../src/main/tailer'
import type { RunConfig } from '../src/shared/types'

const cfg = (o: Partial<RunConfig> = {}): RunConfig => ({
  id: 'abc', evidenceLabel: 'x', sourceHostname: 'WKS001', roots: [{ path: '/mnt/image1' }],
  mappings: [{ current: '/mnt/image1', original: 'C:\\' }], targetOs: 'auto', threads: 4,
  excludePaths: [], auditTrail: false, outputDir: '/tmp/out', createdAt: '', ...o
})

describe('path mapping', () => {
  it('serializes manual examples', () => {
    expect(serializeMapping({ current: 'F:', original: 'C:\\' })).toBe('F::C')
    expect(serializeMapping({ current: '/mnt/image1', original: '/' })).toBe('/mnt/image1:/')
    expect(serializeMapping({ current: '/mnt/image1', original: 'C:' })).toBe('/mnt/image1:C')
    expect(serializeMapping({ current: 'D:\\root', original: 'c' })).toBe('D:\\root:C')
  })
  it('rejects original paths with colons or unclear style', () => {
    expect('error' in normalizeOriginal('C:\\Users')).toBe(true)
    expect('error' in normalizeOriginal('relative')).toBe(true)
  })
  it('respects path boundaries', () => {
    expect(isInside('/mnt/image10/out', '/mnt/image1')).toBe(false)
    expect(isInside('/mnt/image1/out', '/mnt/image1')).toBe(true)
    expect(isInside('c:\\Ev\\x', 'C:\\ev')).toBe(true)
  })
  it('flags output inside evidence and conflicting mappings', () => {
    const v = validateScope({ roots: [{ path: '/mnt/image1' }], mappings: [
      { current: '/a', original: 'C' }, { current: '/b', original: 'C:\\' }], outputDir: '/mnt/image1/results', sourceHostname: 'h' })
    expect(v.map((i) => i.field).sort()).toEqual(['mappings', 'outputDir'])
  })
})

describe('args', () => {
  it('builds an argument array', () => {
    const a = buildArgs(cfg())
    expect(a).toContain('--lab')
    expect(a.slice(a.indexOf('--path'), a.indexOf('--path') + 2)).toEqual(['--path', '/mnt/image1'])
    expect(a[a.indexOf('--target-os') + 1]).toBe('Windows')
    expect(a[a.indexOf('--path-remap') + 1]).toBe('/mnt/image1:C')
    expect(a[a.indexOf('--threads') + 1]).toBe('4')
  })
  it('refuses empty scope', () => { expect(() => buildArgs(cfg({ roots: [] }))).toThrow() })
  it('gives every output an explicit file in the scan folder and writes the CSV too', () => {
    const a = buildArgs(cfg())
    const after = (f: string) => a[a.indexOf(f) + 1]
    // Explicit names (not THOR's host-name-and-time-stamp defaults) so the application knows where each file is.
    expect(after('--output-directory')).toBe('/tmp/out')
    expect(after('--json')).toBe(path.join('/tmp/out', 'thor.jsonl'))
    expect(after('--html')).toBe(path.join('/tmp/out', 'thor.html'))
    expect(after('--text')).toBe(path.join('/tmp/out', 'thor.log'))
    expect(after('--csv')).toBe(path.join('/tmp/out', 'thor.csv'))
    expect(a).not.toContain('--no-csv')
    expect(a).not.toContain('--audit-trail')
  })
  it('writes the audit trail only when the scan asks for it', () => {
    const a = buildArgs(cfg({ auditTrail: true }))
    expect(a[a.indexOf('--audit-trail') + 1]).toBe(path.join('/tmp/out', 'audit.jsonl.gz'))
  })
  it('adds the CPU limit and the command pipe only when given', () => {
    expect(buildArgs(cfg())).not.toContain('--cpu-limit')
    expect(buildArgs(cfg())).not.toContain('--command-pipe')
    const a = buildArgs(cfg(), { cpuLimit: 83.4, commandPipe: '/tmp/x/c.sock' })
    expect(a[a.indexOf('--cpu-limit') + 1]).toBe('83')
    expect(a[a.indexOf('--command-pipe') + 1]).toBe('/tmp/x/c.sock')
  })
})

describe('classification (real THOR 11 sample)', () => {
  const lines = fs.readFileSync(path.join(__dirname, 'fixtures/thor11-sample.jsonl'), 'utf8').trim().split('\n')
  const ev = lines.map((l) => classify(JSON.parse(l)))
  it('treats assessments as findings and message warnings as issues', () => {
    expect(ev.filter((e) => e.kind === 'finding').length).toBeGreaterThan(0)
    const issues = ev.filter((e) => e.kind === 'issue')
    expect(issues.every((e: any) => e.row.origin === 'thor')).toBe(true)
    for (const e of ev) if (e.kind === 'finding') expect(['Alert', 'Warning', 'Notice']).toContain(e.row.severity)
  })
  it('does not turn Info-level assessments into findings or scan issues', () => {
    const e = classify({ type: 'THOR assessment', meta: { level: 'Info', module: 'Filescan' }, message: 'Interesting file found', score: 30, subject: { type: 'file', path: '/a/b' } })
    expect(e.kind).toBe('infoAssessment')
  })
})

describe('JsonlTailer', () => {
  const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tail-')), 'a.jsonl')
  it('handles delayed creation, partial lines, split utf-8, malformed lines and truncation', async () => {
    const f = tmp(); const recs: any[] = []; const bad: string[] = []
    const t = new JsonlTailer(f, { onRecord: (o) => recs.push(o), onMalformed: (r) => bad.push(r) })
    await t.poll(); expect(recs.length).toBe(0)
    const full = Buffer.from('{"a":"é"}\nnot json\n{"b":2}\n{"c":')
    const cut = full.indexOf(0xc3) + 1 // split inside é
    fs.writeFileSync(f, full.subarray(0, cut)); await t.poll()
    fs.appendFileSync(f, full.subarray(cut)); await t.poll()
    expect(recs).toEqual([{ a: 'é' }, { b: 2 }]); expect(bad).toEqual(['not json']); expect(t.partial).toBe('{"c":')
    fs.appendFileSync(f, '3}\n'); await t.poll(); expect(recs.at(-1)).toEqual({ c: 3 })
    await t.poll(); expect(recs.length).toBe(3) // idempotent
    fs.writeFileSync(f, '{"z":1}\n'); await t.poll()
    expect(t.resets).toBe(1); expect(recs.at(-1)).toEqual({ z: 1 })
  })
})
