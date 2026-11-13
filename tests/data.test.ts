import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildDetail, buildReasons, RecordCache } from '../src/main/detail'
import { classify, describeSubject, splitPath } from '../src/main/events'
import { FindingStore } from '../src/main/findings'
import { localPathFor } from '../src/main/localpath'
import { parseVersionOutput } from '../src/main/thor'
import { composite, contrastRatio, parseColor } from '../src/shared/contrast'
import { formatBytes, formatDateTimeZone, formatDuration, formatShortDateTime, truncateMiddle } from '../src/shared/format'
import { groupIssues, templateOf } from '../src/shared/issues'
import type { IssueRow } from '../src/shared/types'
import { tempDir } from './helpers/temp'

const assessment = (level: string, score: number, p: string, extra: any = {}) => ({
  type: 'THOR assessment',
  meta: { level, module: 'Filescan', time: '2026-10-12T13:49:00+02:00' },
  message: level === 'Alert' ? 'Malicious file found' : 'Suspicious file found',
  score,
  subject: { type: 'file', path: p },
  reasons: [{ type: 'reason', summary: `Rule ${p}`, signature: { score, rule_name: `R_${score}`, kind: 'YARA Rule' }, matched: [] }],
  reason_count: 1,
  ...extra
})

function fill(store: FindingStore, objs: any[]) {
  objs.forEach((o, i) => {
    const ev = classify(o)
    if (ev.kind !== 'finding') throw new Error('not a finding')
    store.add(ev.row, ev.searchText, i * 100, 100)
  })
}

describe('subject description', () => {
  it('splits windows and unix paths, keeping the filename first', () => {
    expect(splitPath('C:\\Windows\\Temp\\mk test.exe')).toEqual({ name: 'mk test.exe', dir: 'C:\\Windows\\Temp' })
    expect(splitPath('/Users/neo/Downloads/a.gz/inner/x.yar')).toEqual({ name: 'x.yar', dir: '/Users/neo/Downloads/a.gz/inner' })
    expect(splitPath('/etc').name).toBe('etc')
  })
  it('describes log lines by the file they belong to and keeps archive chains', () => {
    const d = describeSubject({ type: 'log line', line_index: 190, line: 'x' }, [{ object: { type: 'file', path: '/a/b/log.tar.gz' } }])
    expect(d).toMatchObject({ kind: 'log line', name: 'Log line 190', dir: '/a/b/log.tar.gz' })
    expect(describeSubject({ type: 'file', path: '/a/x.gz/y/z', unpack_source: ['GZIP', 'TAR'] }, null).archive).toEqual(['GZIP', 'TAR'])
  })
  it('keeps archive context in the display location', () => {
    const d = describeSubject({ type: 'file', path: '/Users/neo/Downloads/CVE-x.gz/CVE-x/Copy-Fail_x86', unpack_source: ['GZIP', 'TAR'] }, null)
    expect(d.location).toBe('CVE-x.gz/CVE-x')
    expect(d.dir).toBe('/Users/neo/Downloads/CVE-x.gz/CVE-x')
    expect(describeSubject({ type: 'file', path: 'C:\\Temp\\a.zip\\b\\c.exe', unpack_source: ['ZIP'] }, null).location).toBe('a.zip\\b')
    expect(describeSubject({ type: 'file', path: '/a/b/c.exe' }, null).location).toBe('/a/b')
  })
  it('uses the highest-scoring reason as the concise hint', () => {
    const ev = classify({ ...assessment('Warning', 60, '/a/b'), reasons: [{ summary: 'low', signature: { score: 40, rule_name: 'LOW' } }, { summary: 'high', signature: { score: 80, rule_name: 'HIGH' } }], reason_count: 2 })
    expect(ev.kind === 'finding' && ev.row.topRule).toBe('HIGH')
  })
})

describe('FindingStore', () => {
  const objs = [
    assessment('Notice', 40, '/e/n1.txt'),
    assessment('Warning', 60, '/e/w1.txt'),
    assessment('Alert', 85, '/e/a1.exe'),
    assessment('Warning', 75, '/e/w2.txt'),
    assessment('Alert', 100, '/e/a2.exe'),
    assessment('Warning', 60, '/e/w3.txt')
  ]
  const store = new FindingStore()
  fill(store, objs)
  const names = (q: any) => store.query({ offset: 0, limit: 50, ...q }).rows.map((r) => r.name)

  it('orders Alerts, Warnings, Notices; score descending; arrival order breaks ties', () => {
    expect(names({})).toEqual(['a2.exe', 'a1.exe', 'w2.txt', 'w1.txt', 'w3.txt', 'n1.txt'])
  })
  it('sorts by other columns and reverses', () => {
    expect(names({ sort: 'score', dir: 'desc' })[0]).toBe('a2.exe')
    expect(names({ sort: 'score' })[0]).toBe('n1.txt')
    expect(names({ sort: 'reasons', dir: 'desc' }).length).toBe(6)
    expect(names({ sort: 'object', dir: 'desc' })[0]).toBe('w3.txt')
    expect(names({ sort: 'level', dir: 'desc' })[0]).toBe('n1.txt')
  })
  it('filters by severity, module and search across the complete run, with totals independent of filters', () => {
    const p = store.query({ offset: 0, limit: 2, severity: 'Warning' })
    expect(p.filtered).toBe(3)
    expect(p.snapshotTotal).toBe(6)
    expect(p.rows.length).toBe(2)
    expect(names({ search: 'R_100' })).toEqual(['a2.exe'])
    expect(names({ search: 'w1.txt' })).toEqual(['w1.txt'])
    expect(names({ search: 'w1 exe' }).length).toBe(0) // all terms must match
    expect(names({ search: '.EXE' })).toEqual(['a2.exe', 'a1.exe'])
    expect(store.query({ offset: 0, limit: 5, module: 'Nope' }).filtered).toBe(0)
    expect(store.modules()).toEqual(['Filescan'])
  })
  it('snapshots: findings arriving later do not change an earlier view', () => {
    const s = new FindingStore()
    fill(s, objs.slice(0, 3))
    const before = s.query({ offset: 0, limit: 10, upTo: 3 }).rows.map((r) => r.seq)
    fill(s, [assessment('Alert', 99, '/e/late.exe')])
    expect(s.query({ offset: 0, limit: 10, upTo: 3 }).rows.map((r) => r.seq)).toEqual(before)
    const now = s.query({ offset: 0, limit: 10 })
    expect(now.latest).toBe(4)
    expect(now.rows[0].name).toBe('late.exe')
  })
  it('reaches every row beyond 200 with paging', () => {
    const big = new FindingStore()
    fill(big, Array.from({ length: 450 }, (_, i) => assessment('Warning', 50 + (i % 40), `/e/f${i}.txt`)))
    const seen = new Set<number>()
    for (let off = 0; off < 450; off += 100) big.query({ offset: off, limit: 100 }).rows.forEach((r) => seen.add(r.seq))
    expect(seen.size).toBe(450)
  })
})

describe('detail reading by offset', () => {
  const reasons = Array.from({ length: 1226 }, (_, i) => ({
    type: 'reason',
    summary: `YARA rule Rule_${i} / description ${i}`,
    signature: { score: 60 + (i % 40), rule_name: `Rule_${i}`, kind: 'YARA Rule', tags: ['t' + (i % 5)], reference: ['https://example.com/' + i] },
    matched: Array.from({ length: 8 }, (_, k) => ({ field: '/content', offset: k, data: { data: `needle${i}-${k}`, encoding: 'plain' } }))
  }))
  const big = { ...assessment('Alert', 100, '/Users/x/compiled_quick.yara'), reasons, reason_count: 1226, issues: [{ affected: '/subject/content', category: 'truncated', description: 'Truncated due to length' }], context: [{ object: { type: 'file', path: '/Users/x', exists: 'yes' }, relations: [{ relation_type: 'relates to', relation_name: 'file' }] }] }

  it('pages and searches 1,226 reasons without dropping any', () => {
    const all = buildReasons(big, { offset: 0, limit: 25 })
    expect(all.total).toBe(1226)
    expect(all.filtered).toBe(1226)
    expect(all.items).toHaveLength(25)
    expect(all.items[0].matched).toHaveLength(5) // view is capped, the count is preserved
    expect(all.items[0].matchedTotal).toBe(8)
    let n = 0
    for (let off = 0; off < 1226; off += 100) n += buildReasons(big, { offset: off, limit: 100 }).items.length
    expect(n).toBe(1226)
    const hit = buildReasons(big, { search: 'rule_1225', offset: 0, limit: 25 })
    expect(hit.filtered).toBe(1)
    expect(hit.items[0].index).toBe(1225)
    expect(buildReasons(big, { search: 't3 yara', offset: 0, limit: 5 }).filtered).toBe(245)
  })
  it('reads one record from the log by offset and builds the detail view', async () => {
    const dir = tempDir('detail-')
    const file = path.join(dir, 'a.jsonl')
    const first = JSON.stringify(assessment('Notice', 40, '/a'))
    const second = JSON.stringify(big)
    fs.writeFileSync(file, first + '\n' + second + '\n')
    const cache = new RecordCache()
    const rec = await cache.load('k', file, Buffer.byteLength(first) + 1, Buffer.byteLength(second))
    expect(rec.obj.reason_count).toBe(1226)
    const ev = classify(rec.obj)
    const row = { ...(ev as any).row, seq: 1 }
    const d = buildDetail(rec.obj, row, Buffer.byteLength(second))
    expect(d.issues).toEqual([{ affected: '/subject/content', category: 'truncated', description: 'Truncated due to length' }])
    expect(d.related[0]).toMatchObject({ path: '/Users/x', relations: ['relates to file'] })
    expect(d.extra).not.toHaveProperty('reasons')
  })
})

describe('issue grouping', () => {
  const mk = (seq: number, message: string, level = 'Warning', module = 'Filescan'): IssueRow => ({ seq, origin: 'thor', level, module, message, time: `2026-10-12T13:50:0${seq}Z` })
  it('groups messages that differ only by path and keeps the individual occurrences', () => {
    const g = groupIssues([mk(0, 'Could not read /Users/a/x.bin: permission denied'), mk(1, 'Could not read /Users/a/y.bin: permission denied'), mk(2, 'Disk is full', 'Error')])
    expect(g[0].level).toBe('Error')
    const perm = g.find((x) => x.count === 2)!
    expect(perm.title).toBe('Could not read …: permission denied'.replace('…:', '…:'))
    expect(perm.affected).toEqual(['/Users/a/x.bin', '/Users/a/y.bin'])
    expect(perm.items).toHaveLength(2)
  })
  it('keeps identical messages verbatim and does not treat words as paths', () => {
    const g = groupIssues([mk(0, "Signature file is older than 60 days. Run 'thor-util update' to get new signatures."), mk(1, "Signature file is older than 60 days. Run 'thor-util update' to get new signatures.")])
    expect(g).toHaveLength(1)
    expect(g[0].count).toBe(2)
    expect(g[0].title).toContain('thor-util update')
    expect(templateOf('See Privacy & Security in System Settings').paths).toEqual([])
  })
})

describe('local path derivation', () => {
  it('reverses drive and root mappings, longest match first, on path boundaries', () => {
    expect(localPathFor('C:\\Windows\\Temp\\mk test.exe', [{ current: '/mnt/img1', original: 'C:\\' }])).toBe('/mnt/img1/Windows/Temp/mk test.exe')
    expect(localPathFor('C:\\a\\b', [{ current: 'F:', original: 'C' }])).toBe('F:\\a\\b')
    expect(localPathFor('/etc/passwd', [{ current: '/mnt/image1', original: '/' }])).toBe('/mnt/image1/etc/passwd')
    expect(localPathFor('/var/log/x', [{ current: '/mnt/a', original: '/' }, { current: '/mnt/varvol', original: '/var' }])).toBe('/mnt/varvol/log/x')
    expect(localPathFor('/variable/x', [{ current: '/mnt/v', original: '/var' }])).toBeUndefined()
    expect(localPathFor('D:\\x', [{ current: '/mnt/c', original: 'C' }])).toBeUndefined()
    expect(localPathFor('C:\\x', [])).toBeUndefined()
  })
})

describe('formatting and contrast helpers', () => {
  it('formats durations like 1m 49s', () => {
    expect(formatDuration(109_000)).toBe('1m 49s')
    expect(formatDuration(12_400)).toBe('12s')
    expect(formatDuration(3_725_000)).toBe('1h 2m 5s')
    expect(formatDuration(400)).toBe('0s')
    expect(formatBytes(2_163_279)).toBe('2.1 MB')
  })
  it('formats timestamps with the time zone without throwing', () => {
    // Regression: dateStyle combined with timeZoneName throws "Invalid option : option" and blanked the app.
    const withZone = formatDateTimeZone('2026-10-12T11:48:51Z')
    expect(withZone).toMatch(/2026/)
    expect(withZone).toMatch(/GMT|UTC|[A-Z]{2,5}|[+-]\d/)
    expect(formatShortDateTime('2026-10-12T11:48:51Z')).toMatch(/\d/)
    expect(formatDateTimeZone(undefined)).toBe('–')
    expect(formatDateTimeZone('not a date')).toBe('not a date')
  })
  it('truncates paths in the middle, keeping the tail readable', () => {
    const p = 'aurora-v0.1.0-linux-amd64.tar.gz/aurora-v0.1.0-linux-amd64/opt/aurora-linux/sigma-rules/linux/builtin'
    expect(truncateMiddle('/a/b', 20)).toBe('/a/b')
    for (const n of [12, 22, 30, 48]) expect(truncateMiddle(p, n).length).toBeLessThanOrEqual(n)
    const t = truncateMiddle(p, 40)
    expect(t.startsWith('aurora-')).toBe(true)
    expect(t.endsWith('/linux/builtin')).toBe(true) // tail starts at a separator
    expect(t).toContain('…')
    // very narrow: the identity (tail) wins over the head
    const narrow = truncateMiddle(p, 12)
    expect(narrow.startsWith('…')).toBe(true)
    expect(narrow.endsWith('builtin')).toBe(true)
    expect(truncateMiddle('xyz', 0)).toBe('…')
  })
  it('computes WCAG contrast ratios', () => {
    const w = parseColor('#ffffff')!
    const k = parseColor('#000000')!
    expect(contrastRatio([w[0], w[1], w[2]], [k[0], k[1], k[2]])).toBeCloseTo(21, 0)
    const tinted = composite(parseColor('rgba(255,255,255,0.5)')!, [0, 0, 0])
    expect(Math.round(tinted[0])).toBe(128)
  })
  it('parses THOR --version output', () => {
    const v = parseVersionOutput('THOR 11.0.0-dev.260609154301\nBuild 6bccad7 (2026-06-09 15:43:01) (darwin, arm64)\nYARA 4.5.5\n')
    expect(v).toMatchObject({ version: '11.0.0-dev.260609154301', platform: 'darwin, arm64' })
    expect(v.versionLines).toHaveLength(3)
  })
})
