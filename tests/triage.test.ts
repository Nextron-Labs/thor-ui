import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { classify } from '../src/main/events'
import { FindingStore, recordKey, type Mark } from '../src/main/findings'
import { RunManager } from '../src/main/runner'
import { MAX_MARKS, MAX_TRIAGE_BYTES, readTriage, writeTriage } from '../src/main/triage'
import { filterKey, filterLabel, parseFilterText } from '../src/shared/triage'
import type { FindingQuery, RunConfig, RunSummary, Settings } from '../src/shared/types'

const assessment = (level: string, score: number, p: string, extra: any = {}) => ({
  type: 'THOR assessment',
  meta: { level, module: 'Filescan', time: '2026-10-12T13:49:00.123456+02:00' },
  message: level === 'Alert' ? 'Malicious file found' : 'Suspicious file found',
  score,
  subject: { type: 'file', path: p },
  reasons: [{ type: 'reason', summary: `Rule for ${p}`, signature: { score, rule_name: `R_${score}`, kind: 'YARA Rule' }, matched: [] }],
  reason_count: 1,
  ...extra
})

/** Fills a store the way the runner does: classify, then add with the identity of the record. */
function fill(store: FindingStore, objs: any[]) {
  let offset = 0
  for (const o of objs) {
    const raw = JSON.stringify(o)
    const ev = classify(o)
    if (ev.kind !== 'finding') throw new Error('not a finding')
    store.add(ev.row, ev.searchText, offset, raw.length, recordKey(raw), ev.hashText)
    offset += raw.length + 1
  }
}

const OBJS = [
  assessment('Notice', 40, '/ev/Program Files/Vendor/tool.exe'),
  assessment('Warning', 60, '/ev/Windows/Temp/w1.txt'),
  assessment('Alert', 85, '/ev/Users/a/a1.exe'),
  assessment('Warning', 75, '/ev/Program Files/Vendor/w2.dll'),
  assessment('Alert', 100, '/ev/Users/b/a2.exe'),
  assessment('Warning', 61, '/ev/Windows/Temp/w3.txt')
]
const names = (s: FindingStore, q: Partial<FindingQuery> = {}) => s.query({ offset: 0, limit: 500, ...q }).rows.map((r) => r.name)
const seqOf = (s: FindingStore, name: string) => s.query({ offset: 0, limit: 500 }).rows.find((r) => r.name === name)!.seq
const NOW = '2026-10-16T08:00:00.000Z'
/** A file can be made unreadable for its owner (not on Windows, and not for root). */
const canLock = process.platform !== 'win32' && process.getuid?.() !== 0
let n = 0
const add = (s: FindingStore, text: string) => {
  const r = s.addFilter(text, `f${++n}`, NOW)
  if (!r.ok) throw new Error(r.error)
  return r
}

describe('the text of a filter', () => {
  it('is plain text, trimmed, with its case kept', () => {
    expect(parseFilterText('  Program Files\\Vendor  ')).toMatchObject({ ok: true, text: 'Program Files\\Vendor', parts: ['Program Files\\Vendor'] })
  })
  it('breaks a selection over several lines into the parts a finding must all contain', () => {
    expect(parseFilterText('tool.exe\n/ev/Program Files/Vendor\r\nSuspicious file found\n')).toMatchObject({ ok: true, parts: ['tool.exe', '/ev/Program Files/Vendor', 'Suspicious file found'] })
  })
  it('reads the … of a shortened path as text that was left out: both sides are parts', () => {
    expect(parseFilterText('/mnt/image/Win…s/Temp/x.exe')).toMatchObject({ ok: true, parts: ['/mnt/image/Win', 's/Temp/x.exe'] })
  })
  it('writes hidden characters as the marks the page shows, reads a no-break space as a space, and drops repeats', () => {
    const zeroWidth = String.fromCharCode(0x200b)
    const nbsp = String.fromCharCode(0xa0)
    const mark = `${String.fromCharCode(0x27e8)}ZWSP${String.fromCharCode(0x27e9)}`
    expect(parseFilterText(`ab${zeroWidth}cd${nbsp}ef\nAB${mark}CD EF\nabcd ef`)).toMatchObject({ ok: true, parts: [`ab${mark}cd ef`, 'abcd ef'] })
  })
  it('refuses a text with nothing to look for, a single character, and far too much text', () => {
    expect(parseFilterText('  \n ')).toMatchObject({ ok: false })
    expect(parseFilterText('a')).toMatchObject({ ok: false, error: expect.stringContaining('at least 3') })
    expect(parseFilterText('85')).toMatchObject({ ok: false }) // a score, or two hex digits: found in more than half of all hashes
    expect(parseFilterText('x'.repeat(1001))).toMatchObject({ ok: false, error: expect.stringContaining('too much') })
    expect(parseFilterText(Array.from({ length: 9 }, (_, i) => `part${i}`).join('\n'))).toMatchObject({ ok: false })
  })
  it('drops a part that is too short when there is more to look for', () => {
    expect(parseFilterText('C:\\Users\\ne…\n/\nTemp')).toMatchObject({ ok: true, parts: ['C:\\Users\\ne', 'Temp'] })
    expect(parseFilterText('C:\\Users\\bob\\Do…\\x.exe')).toMatchObject({ ok: true, parts: ['C:\\Users\\bob\\Do', '\\x.exe'] })
    expect(parseFilterText('Temp\nab')).toMatchObject({ ok: true, parts: ['Temp'] })
  })
  it('is the same filter whatever its case or the order of its lines', () => {
    expect(filterKey('Temp\nC:\\Users')).toBe(filterKey('c:\\users\nTEMP'))
    expect(filterLabel('a1\nb2')).toBe('a1 + b2')
  })
})

describe('what an exclusion filter hides', () => {
  it('hides every finding that contains the text, ignoring case, across the whole run', () => {
    const s = new FindingStore()
    fill(s, OBJS)
    const r = add(s, 'PROGRAM FILES/vendor')
    expect(r.newlyHidden).toBe(2)
    expect(names(s)).toEqual(['a2.exe', 'a1.exe', 'w3.txt', 'w1.txt'])
    const p = s.query({ offset: 0, limit: 2 })
    expect(p).toMatchObject({ filtered: 4, hidden: 2, snapshotTotal: 6, latest: 6, relevant: 0 })
    expect(p.rows).toHaveLength(2)
  })
  it('looks at the fields a person sees: name, folder, message, module, rule, reason text, hash, matched text, a log line', () => {
    const s = new FindingStore()
    fill(s, [
      assessment('Alert', 90, '/ev/h.exe', { subject: { type: 'file', path: '/ev/h.exe', hashes: { md5: 'D41D8CD98F00B204E9800998ECF8427E', sha256: 'e3b0c44298fc1c149afbf4c8996fb924' } } }),
      assessment('Alert', 80, '/ev/m.ps1', { reasons: [{ summary: 'Suspicious PowerShell', signature: { score: 80, rule_name: 'SUSP_PS' }, matched: [{ field: '/content', data: { data: 'IEX (New-Object Net.WebClient).DownloadString', encoding: 'plain' } }] }] }),
      assessment('Warning', 70, '/ev/log.txt', { subject: { type: 'log line', line_index: 4, line: 'Failed password for root from 10.0.0.9' }, context: [{ object: { path: '/ev/log.txt' } }] })
    ])
    expect(add(s, 'd41d8cd98f00b204e9800998ecf8427e').newlyHidden).toBe(1) // a hash, in the case THOR writes it
    expect(add(s, 'DownloadString').newlyHidden).toBe(1) // text THOR matched, found in the Reasons tab
    expect(add(s, 'for root from 10.0.0').newlyHidden).toBe(1) // a log line
    expect(names(s)).toEqual([])
  })
  it('wants every line of a multi-line text to be there, so a selection over a row narrows to that kind of finding in that place', () => {
    const s = new FindingStore()
    fill(s, OBJS)
    const r = add(s, 'w1.txt\n/ev/Windows/Temp') // name on one line, folder on the next
    expect(r.newlyHidden).toBe(1)
    expect(names(s)).not.toContain('w1.txt')
    expect(names(s)).toContain('w3.txt')
    expect(add(s, 'w3.txt\n/ev/Users').newlyHidden).toBe(0) // a name in a folder it is not in
  })
  it('hides findings that arrive later, the same way', () => {
    const s = new FindingStore()
    fill(s, OBJS.slice(0, 2))
    add(s, 'Vendor')
    expect(names(s)).toEqual(['w1.txt'])
    fill(s, [assessment('Alert', 95, '/ev/Program Files/Vendor/new.exe'), assessment('Alert', 96, '/ev/Users/c/new2.exe')])
    expect(names(s)).toEqual(['new2.exe', 'w1.txt'])
    expect(s.state()).toMatchObject({ hidden: 2, filters: [{ text: 'Vendor', hides: 2 }] })
  })
  it('gives them back when the filter goes, and counts a finding that two filters hide as hidden until both are gone', () => {
    const s = new FindingStore()
    fill(s, OBJS)
    const a = add(s, 'Vendor')
    const b = add(s, 'tool.exe')
    expect(b.newlyHidden).toBe(0) // tool.exe is hidden by Vendor already
    expect(names(s)).toHaveLength(4)
    expect(s.removeFilter(a.filter.id)).toBe(true)
    expect(names(s)).toContain('w2.dll')
    expect(names(s)).not.toContain('tool.exe')
    expect(s.removeFilter(b.filter.id)).toBe(true)
    expect(names(s)).toHaveLength(6)
    expect(s.removeFilter('nope')).toBe(false)
  })
  it('does not add a text twice, nor refuse it for its case or for the order of its lines', () => {
    const s = new FindingStore()
    fill(s, OBJS)
    const a = add(s, 'a1.exe\nUsers')
    const again = add(s, 'USERS\nA1.EXE')
    expect(again.duplicate).toBe(true)
    expect(again.filter.id).toBe(a.filter.id)
    expect(s.state().filters).toHaveLength(1)
  })
  it('leaves the other filters of the view alone: search, severity and module still narrow what is left, and the counts say what was hidden', () => {
    const s = new FindingStore()
    fill(s, OBJS)
    add(s, 'Vendor')
    expect(names(s, { severity: 'Warning' })).toEqual(['w3.txt', 'w1.txt'])
    const p = s.query({ offset: 0, limit: 50, search: 'dll' })
    expect(p.filtered).toBe(0)
    expect(p.hidden).toBe(1) // w2.dll matches the search and is hidden
    expect(s.query({ offset: 0, limit: 50, severity: 'Alert' }).hidden).toBe(0)
  })
  it('stays correct when the view was frozen before the filter: the snapshot decides which findings are in it', () => {
    const s = new FindingStore()
    fill(s, OBJS.slice(0, 3))
    fill(s, [assessment('Alert', 99, '/ev/Program Files/Vendor/late.exe')])
    add(s, 'Vendor')
    expect(names(s, { upTo: 3 })).toEqual(['a1.exe', 'w1.txt'])
    expect(s.query({ offset: 0, limit: 50, upTo: 3 })).toMatchObject({ snapshotTotal: 3, hidden: 1 })
    expect(names(s)).toEqual(['a1.exe', 'w1.txt'])
  })
  it('says what it hid by level, so that a filter that takes Warnings or Alerts along is noticed', () => {
    const s = new FindingStore()
    fill(s, OBJS)
    const r = add(s, 'Vendor') // a Notice and a Warning
    expect(r.newlyHiddenBySeverity).toEqual({ Alert: 0, Warning: 1, Notice: 1 })
    expect(r.filter.bySeverity).toEqual({ Alert: 0, Warning: 1, Notice: 1 })
    const t = add(s, '/ev/Users') // two Alerts
    expect(t.newlyHiddenBySeverity).toEqual({ Alert: 2, Warning: 0, Notice: 0 })
    fill(s, [assessment('Alert', 99, '/ev/Program Files/Vendor/late.exe')]) // the same, as it arrives
    expect(s.state().filters[0].bySeverity).toEqual({ Alert: 1, Warning: 1, Notice: 1 })
  })
  it('lists what one filter hides, in the order of the sort, whatever other filters hide and relevant findings leave', () => {
    const s = new FindingStore()
    fill(s, OBJS)
    const [w2, tool] = [seqOf(s, 'w2.dll'), seqOf(s, 'tool.exe')]
    const vendor = add(s, 'Vendor')
    const temp = add(s, 'Temp')
    s.setRelevant(w2, true, NOW) // contains "Vendor": stays in the list, and is among what Vendor hides
    expect(names(s, { hiddenBy: vendor.filter.id })).toEqual(['w2.dll', 'tool.exe'])
    expect(names(s, { hiddenBy: temp.filter.id })).toEqual(['w3.txt', 'w1.txt'])
    expect(names(s, { hiddenBy: vendor.filter.id, sort: 'score', dir: 'asc' })).toEqual(['tool.exe', 'w2.dll'])
    expect(names(s, { hiddenBy: vendor.filter.id, search: 'tool' })).toEqual(['tool.exe'])
    const p = s.query({ offset: 0, limit: 10, hiddenBy: vendor.filter.id })
    expect(p).toMatchObject({ filtered: 2, relevant: 0, hidden: 0 }) // nothing is pinned or counted as hidden here
    expect(p.rows[0].relevant).toBeDefined() // but the mark is shown
    expect(names(s, { hiddenBy: 'nope' })).toEqual([])
    // marking a finding of that list relevant brings it into the normal list
    s.setRelevant(tool, true, NOW)
    expect(names(s)).toContain('tool.exe')
    // taking the filter away ends the list of what it hid
    s.removeFilter(vendor.filter.id)
    expect(names(s, { hiddenBy: vendor.filter.id })).toEqual([])
  })
  it('clears all of them at once and says how many there were', () => {
    const s = new FindingStore()
    fill(s, OBJS)
    add(s, 'Vendor')
    add(s, 'Temp')
    expect(names(s)).toEqual(['a2.exe', 'a1.exe'])
    expect(s.clearFilters()).toBe(2)
    expect(names(s)).toHaveLength(6)
    expect(s.clearFilters()).toBe(0)
  })
  it('applies the saved filters to the findings that come in after they are loaded, and to those there already', () => {
    const early = new FindingStore()
    early.loadTriage([{ id: 'x', text: 'Vendor', createdAt: NOW }], new Map())
    fill(early, OBJS)
    const late = new FindingStore()
    fill(late, OBJS)
    late.loadTriage([{ id: 'x', text: 'Vendor', createdAt: NOW }], new Map())
    expect(names(early)).toEqual(names(late))
    expect(names(early)).toHaveLength(4)
  })
  it('keeps the marks when the log is read again from its start, and puts them on the same findings', () => {
    const s = new FindingStore()
    fill(s, OBJS)
    s.setRelevant(seqOf(s, 'w3.txt'), true, NOW)
    s.clear()
    expect(s.state()).toMatchObject({ relevant: 0, unmatched: 1 }) // nothing to put it on until the findings come in again
    fill(s, OBJS)
    expect(names(s)[0]).toBe('w3.txt')
    expect(s.state()).toMatchObject({ relevant: 1, unmatched: 0 })
  })
  it('keeps the filters when the log is read again from its start', () => {
    const s = new FindingStore()
    fill(s, OBJS)
    add(s, 'Vendor')
    s.clear()
    expect(s.size).toBe(0)
    fill(s, OBJS)
    expect(names(s)).toHaveLength(4)
    expect(s.state().filters[0].hides).toBe(2)
  })
})

describe('relevant findings', () => {
  const setup = () => {
    const s = new FindingStore()
    fill(s, OBJS)
    return s
  }
  it('come first, whatever the sort and its direction, and keep THOR\'s score and severity', () => {
    const s = setup()
    s.setRelevant(seqOf(s, 'tool.exe'), true, NOW) // the lowest finding there is
    for (const sort of ['level', 'score', 'object', 'reasons', 'module'] as const) {
      for (const dir of ['asc', 'desc'] as const) {
        const rows = s.query({ offset: 0, limit: 50, sort, dir }).rows
        expect(rows[0].name, `${sort} ${dir}`).toBe('tool.exe')
        expect(rows).toHaveLength(6)
      }
    }
    const first = s.query({ offset: 0, limit: 1 }).rows[0]
    expect(first).toMatchObject({ severity: 'Notice', score: 40, relevant: { at: NOW } })
  })
  it('keep the sort among themselves and among the others', () => {
    const s = setup()
    s.setRelevant(seqOf(s, 'w1.txt'), true, NOW)
    s.setRelevant(seqOf(s, 'a1.exe'), true, NOW)
    expect(names(s)).toEqual(['a1.exe', 'w1.txt', 'a2.exe', 'w2.dll', 'w3.txt', 'tool.exe'])
    expect(names(s, { sort: 'score', dir: 'asc' })).toEqual(['w1.txt', 'a1.exe', 'tool.exe', 'w3.txt', 'w2.dll', 'a2.exe'])
    expect(s.query({ offset: 0, limit: 50 }).relevant).toBe(2)
  })
  it('are never hidden by an exclusion filter, and say that one would have hidden them', () => {
    const s = setup()
    s.setRelevant(seqOf(s, 'w2.dll'), true, NOW)
    const r = add(s, 'Vendor')
    expect(r).toMatchObject({ newlyHidden: 1, kept: 1 })
    expect(names(s)).toContain('w2.dll')
    expect(names(s)).not.toContain('tool.exe')
    expect(s.query({ offset: 0, limit: 1 }).rows[0].relevant).toEqual({ at: NOW, excludedBy: 1 })
    expect(s.state()).toMatchObject({ hidden: 1, keptVisible: 1, relevant: 1 })
    // taking the mark off hides it at once
    s.setRelevant(seqOf(s, 'w2.dll'), false, NOW)
    expect(names(s)).not.toContain('w2.dll')
  })
  it('are still subject to the search, severity and module filters: those are the lens the reader looks through', () => {
    const s = setup()
    s.setRelevant(seqOf(s, 'tool.exe'), true, NOW)
    expect(names(s, { severity: 'Alert' })).toEqual(['a2.exe', 'a1.exe'])
    expect(names(s, { search: 'w1' })).toEqual(['w1.txt'])
  })
  it('can be listed alone', () => {
    const s = setup()
    s.setRelevant(seqOf(s, 'w3.txt'), true, NOW)
    s.setRelevant(seqOf(s, 'a2.exe'), true, NOW)
    const p = s.query({ offset: 0, limit: 50, relevantOnly: true })
    expect(p.rows.map((r) => r.name)).toEqual(['a2.exe', 'w3.txt'])
    expect(p).toMatchObject({ filtered: 2, relevant: 2, hidden: 0 })
    s.setRelevant(seqOf(s, 'w3.txt'), false, NOW)
    expect(names(s, { relevantOnly: true })).toEqual(['a2.exe'])
  })
  it('are marked once, and the mark is taken off by the same call', () => {
    const s = setup()
    const rev = s.rev
    expect(s.setRelevant(seqOf(s, 'a1.exe'), true, NOW)).toBe('ok')
    const after = s.rev
    expect(after).toBeGreaterThan(rev)
    s.setRelevant(seqOf(s, 'a1.exe'), true, '2030-01-01T00:00:00.000Z') // already marked: nothing changes, the first time stays
    expect(s.rev).toBe(after)
    expect(s.row(seqOf(s, 'a1.exe'))?.relevant?.at).toBe(NOW)
    s.setRelevant(seqOf(s, 'a1.exe'), false, NOW)
    expect(s.row(seqOf(s, 'a1.exe'))?.relevant).toBeUndefined()
    expect(s.setRelevant(999, true, NOW)).toBe('missing')
  })
  it('are refused for a number that names another finding than the page saw (audit L-21)', () => {
    const s = setup()
    const seq = seqOf(s, 'a1.exe')
    const key = s.row(seq)!.key!
    expect(s.setRelevant(seq, true, NOW, s.row(seqOf(s, 'a2.exe'))!.key)).toBe('changed')
    expect(s.row(seq)?.relevant).toBeUndefined()
    expect(s.setRelevant(seq, true, NOW, key)).toBe('ok')
    expect(s.row(seq)?.relevant?.at).toBe(NOW)
  })
  it('belong to the finding, not to its place: a mark found by its identity lands on the same finding when the log is read in another order', () => {
    const s = setup()
    s.setRelevant(seqOf(s, 'a2.exe'), true, NOW)
    const saved = s.snapshot().marks
    const other = new FindingStore()
    other.loadTriage([], saved)
    fill(other, [assessment('Notice', 10, '/ev/before.txt'), ...OBJS].reverse()) // other positions, other numbers
    expect(other.query({ offset: 0, limit: 1 }).rows[0].name).toBe('a2.exe')
    expect(other.state()).toMatchObject({ relevant: 1, unmatched: 0 })
  })
  it('that have no finding in the log are counted and kept, never moved to another finding', () => {
    const s = new FindingStore()
    const marks = new Map<string, Mark>([['not-a-record-in-this-log', { at: NOW }]])
    s.loadTriage([], marks)
    fill(s, OBJS)
    expect(s.state()).toMatchObject({ relevant: 0, unmatched: 1 })
    expect(names(s)).toHaveLength(6)
    expect(s.snapshot().marks.has('not-a-record-in-this-log')).toBe(true)
  })
})

describe('identity of a finding', () => {
  it('depends on the record only', () => {
    const raw = JSON.stringify(assessment('Alert', 90, '/a'))
    expect(recordKey(raw)).toBe(recordKey(raw))
    expect(recordKey(raw)).not.toBe(recordKey(JSON.stringify(assessment('Alert', 91, '/a'))))
    expect(recordKey(raw)).toMatch(/^[\w-]{22}$/)
  })
})

describe('the search text', () => {
  const text = (o: any) => {
    const ev = classify(o)
    return ev.kind === 'finding' ? ev.searchText : ''
  }
  const hashes = (o: any) => {
    const ev = classify(o)
    return ev.kind === 'finding' ? ev.hashText : ''
  }
  it('holds a log line and a few matched strings, but not all of a very long list; the hashes are kept apart', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ summary: `r${i}`, signature: { score: 50, rule_name: `rule${i}` }, matched: Array.from({ length: 6 }, (_, k) => ({ data: { data: `needle-${i}-${k}` } })) }))
    const t = text(assessment('Alert', 90, '/a', { reasons: many, subject: { type: 'file', path: '/a', hashes: { sha1: 'ABCDEF0123' } } }))
    expect(hashes(assessment('Alert', 90, '/a', { subject: { type: 'file', path: '/a', hashes: { sha1: 'ABCDEF0123', md5: 'ffee' } } }))).toBe('ffee\nabcdef0123')
    expect(t).not.toContain('abcdef0123')
    expect(t).toContain('needle-0-0')
    expect(t).toContain('needle-11-2')
    expect(t).not.toContain('needle-0-3') // three per reason
    expect(t).not.toContain('needle-12-0') // twelve reasons
    expect(t).toContain('rule29') // every rule is there
    expect(text(assessment('Notice', 10, '/b', { subject: { type: 'log line', line: 'x'.repeat(500) } })).match(/x+/)![0]).toHaveLength(300)
  })
  it('limits what THOR matched for the whole finding', () => {
    const long = Array.from({ length: 12 }, (_, i) => ({ summary: `r${i}`, signature: { score: 50, rule_name: `rule${i}` }, matched: Array.from({ length: 3 }, (_, k) => ({ data: { data: `${String.fromCharCode(97 + i)}${String(k)}`.repeat(60) } })) }))
    const t = text(assessment('Alert', 90, '/a', { reasons: long }))
    expect(t.length).toBeLessThan(1500 + 600 + 12 * 80) // the matched text, the rule names and summaries, and the rest of the fields
    expect(t).toContain('rule11') // all the rules are still there
    expect(t).not.toContain('l0l0l0') // the last reason's strings did not fit
  })
  it('holds what a person sees: hidden characters as the marks the page shows (⟨ZWSP⟩), a no-break space as a space, as in a filter', () => {
    const mark = (s: string) => `${String.fromCharCode(0x27e8)}${s}${String.fromCharCode(0x27e9)}`
    const name = `ab${String.fromCharCode(0x200b)}cd${String.fromCharCode(0xa0)}ef.exe`
    expect(text(assessment('Alert', 90, `/ev/${name}`))).toContain(`ab${mark('zwsp')}cd ef.exe`)
    const store = new FindingStore()
    fill(store, [assessment('Alert', 90, `/ev/${name}`), assessment('Alert', 80, '/ev/other.exe')])
    expect(add(store, 'abcd ef.exe').newlyHidden).toBe(0) // the name is not that: it has a character more
    expect(add(store, `ab${mark('ZWSP')}cd ef.exe`).newlyHidden).toBe(1) // a selection of the name as it is shown
    expect(add(store, `ab${String.fromCharCode(0x200b)}cd ef.exe`).duplicate).toBe(true) // and the text with the character itself is that filter
  })
})

describe('hashes', () => {
  const sha = 'd41d8cd98f00b204e9800998ecf8427e'
  const objs = () => [
    assessment('Alert', 90, '/ev/a.exe', { subject: { type: 'file', path: '/ev/a.exe', hashes: { md5: sha } } }),
    assessment('Warning', 70, '/ev/b.exe', { subject: { type: 'file', path: '/ev/b.exe', hashes: { md5: 'e3b0c44298fc1c149afbf4c8996fb924' } } }),
    assessment('Notice', 40, '/ev/c.exe')
  ]
  it('are found by a whole hash or the start of one, not by a few characters of one', () => {
    const s = new FindingStore()
    fill(s, objs())
    expect(add(s, sha.slice(0, 7)).filter.hides).toBe(0) // 7 characters: found in too many hashes by chance
    expect(add(s, sha.slice(0, 8)).newlyHidden).toBe(1)
    expect(names(s)).toEqual(['b.exe', 'c.exe'])
  })
  it('are found by the search box under the same rule', () => {
    const s = new FindingStore()
    fill(s, objs())
    expect(names(s, { search: '98f00b' })).toEqual([]) // six characters of a hash: nothing
    expect(names(s, { search: sha })).toEqual(['a.exe'])
    expect(names(s, { search: sha.slice(0, 8) })).toEqual(['a.exe'])
    expect(names(s, { search: 'c.exe' })).toEqual(['c.exe']) // a name is found whatever its length
  })
  it('do not make a short text hide a third of a scan', () => {
    const s = new FindingStore()
    const rnd = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296)
    const r = rnd(7)
    const hex = (n: number) => Array.from({ length: n }, () => '0123456789abcdef'[Math.floor(r() * 16)]).join('')
    fill(s, Array.from({ length: 500 }, (_, i) => assessment('Warning', 60, `/ev/file${i}.bin`, { subject: { type: 'file', path: `/ev/file${i}.bin`, hashes: { md5: hex(32), sha1: hex(40), sha256: hex(64) } } })))
    expect(parseFilterText('85').ok).toBe(false)
    expect(add(s, 'cafe').filter.hides).toBe(0) // four characters would have been in about 3 % of the hashes
  })
})

describe('the saved file', () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'thor-triage-'))
  const marks = (...keys: string[]) => new Map(keys.map((k) => [k, { at: NOW, ref: { time: 't', severity: 'Alert' as const, score: 90, module: 'Filescan', message: 'm', name: 'a.exe', path: '/a/a.exe' } }]))

  it('is written whole and read back, with what each marked finding was', () => {
    const d = dir()
    const file = path.join(d, 'triage.json')
    writeTriage(file, 'abc', [{ id: 'f1', text: 'Vendor\nTemp', createdAt: NOW }], marks('k1', 'k2'))
    const back = readTriage(file)
    expect(back.problem).toBeUndefined()
    expect(back.filters).toEqual([{ id: 'f1', text: 'Vendor\nTemp', createdAt: NOW }])
    expect([...back.marks.keys()]).toEqual(['k1', 'k2'])
    expect(back.marks.get('k1')).toEqual({ at: NOW, ref: { time: 't', severity: 'Alert', score: 90, module: 'Filescan', message: 'm', name: 'a.exe', path: '/a/a.exe' } })
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(raw).toMatchObject({ version: 1, scan: 'abc', relevant: [{ key: 'k1' }, { key: 'k2' }] })
    expect(fs.readdirSync(d)).toEqual(['triage.json']) // no temporary file is left
  })
  it.skipIf(!canLock)('is not written over when it is there and cannot be read: what is in it is not known', () => {
    const d = dir()
    const file = path.join(d, 'triage.json')
    writeTriage(file, 'abc', [{ id: 'f1', text: 'Vendor', createdAt: NOW }], marks('k1'))
    const before = fs.readFileSync(file, 'utf8')
    fs.chmodSync(file, 0o000)
    try {
      const r = readTriage(file)
      expect(r).toMatchObject({ locked: true, filters: [] })
      expect(r.problem).toContain('could not be read')
      expect(fs.existsSync(`${file}.unreadable`)).toBe(false) // it is not renamed either: it may be a lock that passes
    } finally {
      fs.chmodSync(file, 0o644)
    }
    expect(fs.readFileSync(file, 'utf8')).toBe(before)
  })
  it('is set aside, with what is wrong, when it is too large or holds too many marks', () => {
    const d = dir()
    const big = path.join(d, 'triage.json')
    fs.writeFileSync(big, ' '.repeat(MAX_TRIAGE_BYTES + 1))
    expect(readTriage(big).problem).toContain('larger than 32 MB')
    expect(fs.existsSync(`${big}.unreadable`)).toBe(true)
    const many = path.join(dir(), 'triage.json')
    fs.writeFileSync(many, JSON.stringify({ version: 1, filters: [], relevant: Array.from({ length: MAX_MARKS + 1 }, (_, i) => ({ key: `k${i}`, at: NOW })) }))
    expect(readTriage(many).problem).toContain('more than 200,000 marks')
    expect(fs.existsSync(`${many}.unreadable`)).toBe(true)
  })
  it.skipIf(!canLock)('is not written over either when it is no use and cannot be moved out of the way', () => {
    const d = dir()
    const file = path.join(d, 'triage.json')
    fs.writeFileSync(file, JSON.stringify({ version: 2, filters: [], relevant: [] })) // written by a newer version
    fs.chmodSync(d, 0o555) // nothing can be renamed in a folder that cannot be written
    try {
      const r = readTriage(file)
      expect(r).toMatchObject({ locked: true, filters: [] })
      expect(r.problem).toContain('newer version')
      expect(fs.existsSync(file)).toBe(true)
    } finally {
      fs.chmodSync(d, 0o755)
    }
  })
  it('leaves no temporary file behind when it cannot be written', () => {
    const d = dir()
    const file = path.join(d, 'triage.json')
    fs.mkdirSync(file) // a folder where the file belongs: neither moving a file over it nor writing it works
    expect(() => writeTriage(file, 'abc', [], marks('k1'))).toThrow()
    expect(fs.readdirSync(d)).toEqual(['triage.json'])
    expect(() => writeTriage(path.join(d, 'no-such-folder', 'triage.json'), 'abc', [], marks('k1'))).toThrow()
  })
  it('is nothing for a scan without decisions', () => {
    expect(readTriage(path.join(dir(), 'triage.json'))).toEqual({ filters: [], marks: new Map(), rules: [] })
  })
  it('is set aside, not overwritten, when it cannot be used', () => {
    for (const bad of ['{ not json', '[1,2]', JSON.stringify({ version: 2, filters: [], relevant: [] }), JSON.stringify({ filters: [] })]) {
      const d = dir()
      const file = path.join(d, 'triage.json')
      fs.writeFileSync(file, bad)
      const r = readTriage(file)
      expect(r.filters).toEqual([])
      expect(r.problem, bad).toContain('triage.json was not used')
      expect(r.problem).toContain('triage.json.unreadable')
      expect(fs.existsSync(file)).toBe(false)
      expect(fs.readFileSync(`${file}.unreadable`, 'utf8')).toBe(bad)
    }
  })
  it('leaves out entries that are not usable and keeps the others', () => {
    const d = dir()
    const file = path.join(d, 'triage.json')
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        filters: [{ id: 'a', text: 'Vendor', createdAt: NOW }, { id: 'a', text: 'Second', createdAt: 'nonsense' }, { text: 'x' }, 7, { text: '' }],
        relevant: [{ key: 'k', at: NOW }, { key: '', at: NOW }, { at: NOW }, null, { key: 'j', at: 'nonsense' }]
      })
    )
    const r = readTriage(file)
    expect(r.problem).toBeUndefined()
    expect(r.filters.map((f) => f.text)).toEqual(['Vendor', 'Second'])
    expect(new Set(r.filters.map((f) => f.id)).size).toBe(2) // a repeated id is given a new one
    expect([...r.marks.keys()]).toEqual(['k', 'j'])
  })
})

// ---- The whole path: a scan's results folder, restored by the application ----

const settings: Settings = { thorDir: '', resultsDir: '', maxConcurrent: 1, threadBudget: 1, auditTrail: false }
function makeRun(objs: any[], id = 'tri') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-triage-run-'))
  const config: RunConfig = { id, sourceHostname: 'test', evidenceLabel: 'test', roots: [{ path: '/evidence' }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: dir, createdAt: new Date().toISOString() }
  const summary: RunSummary = { config, state: 'Completed', startedAt: config.createdAt, endedAt: config.createdAt, counts: { Alert: 0, Warning: 0, Notice: 0 }, issueCount: 0, issueErrors: 0, infoAssessments: 0, partial: false, progress: { stale: true }, jsonPath: path.join(dir, 'thor.jsonl') }
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(summary))
  fs.writeFileSync(summary.jsonPath, objs.map((o) => JSON.stringify(o)).join('\n') + '\n')
  return { dir, id, log: summary.jsonPath }
}
const open = async (dir: string) => {
  const m = new RunManager(() => settings)
  await m.restore([dir])
  return m
}
const listed = (m: RunManager, id: string, q: Partial<FindingQuery> = {}) => m.findings(id, { offset: 0, limit: 100, ...q }).rows.map((r) => r.name)

describe('triage in a scan (restored by the application)', () => {
  it('saves filters and relevant marks with the scan and finds them again after a restart, without touching THOR\'s files', async () => {
    const { dir, id, log } = makeRun(OBJS)
    try {
      const logBefore = fs.readFileSync(log, 'utf8')
      const m1 = await open(dir)
      const manifestBefore = fs.readFileSync(path.join(dir, 'run.json'), 'utf8') // restoring a scan writes its manifest; decisions must not change it
      expect(m1.triage(id)).toMatchObject({ filters: [], relevant: 0, hidden: 0, file: path.join(dir, 'triage.json') })
      expect(fs.existsSync(path.join(dir, 'triage.json'))).toBe(false) // nothing decided, nothing written
      const added = m1.addFilter(id, 'Program Files')
      expect(added).toMatchObject({ ok: true, newlyHidden: 2, kept: 0 })
      const a1 = m1.findings(id, { offset: 0, limit: 100 }).rows.find((r) => r.name === 'a1.exe')!
      expect(m1.setRelevant(id, a1.seq, true)).toMatchObject({ relevant: 1, hidden: 2 })
      expect(listed(m1, id)).toEqual(['a1.exe', 'a2.exe', 'w3.txt', 'w1.txt'])

      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'triage.json'), 'utf8'))
      expect(saved).toMatchObject({ version: 1, scan: id, filters: [{ text: 'Program Files' }], relevant: [{ ref: { name: 'a1.exe', severity: 'Alert', score: 85 } }] })

      // a new start of the application
      const m2 = await open(dir)
      expect(listed(m2, id)).toEqual(['a1.exe', 'a2.exe', 'w3.txt', 'w1.txt'])
      expect(m2.triage(id)).toMatchObject({ relevant: 1, hidden: 2, filters: [{ text: 'Program Files', hides: 2 }], unmatched: 0 })
      const first = m2.findings(id, { offset: 0, limit: 1 })
      expect(first).toMatchObject({ relevant: 1, hidden: 2 })
      expect(first.rows[0]).toMatchObject({ name: 'a1.exe', severity: 'Alert', score: 85, relevant: { at: expect.any(String) } })

      // what THOR wrote and what the application keeps about the scan are exactly as they were
      expect(fs.readFileSync(log, 'utf8')).toBe(logBefore)
      expect(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')).toBe(manifestBefore)
      // and the decisions are listed among the files of the scan
      expect(m2.diagnostics(id)!.files.find((f) => f.path === path.join(dir, 'triage.json'))).toMatchObject({ exists: true })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('restores the decisions even when the log has been read in another order, or lost findings: nothing moves to another finding', async () => {
    const { dir, id, log } = makeRun(OBJS)
    try {
      const m1 = await open(dir)
      const w2 = m1.findings(id, { offset: 0, limit: 100 }).rows.find((r) => r.name === 'w2.dll')!
      m1.setRelevant(id, w2.seq, true)
      // the log is replaced by one with the same records in another order and one record more in front
      const lines = fs.readFileSync(log, 'utf8').trim().split('\n').reverse()
      fs.writeFileSync(log, [JSON.stringify(assessment('Alert', 11, '/ev/inserted.exe')), ...lines].join('\n') + '\n')
      const m2 = await open(dir)
      expect(listed(m2, id, { sort: 'object' })[0]).toBe('w2.dll')
      // a log that no longer has the finding: the mark stays in the file and is counted, and no other finding takes it
      fs.writeFileSync(log, lines.filter((l) => !l.includes('w2.dll')).join('\n') + '\n')
      const m3 = await open(dir)
      expect(m3.triage(id)).toMatchObject({ relevant: 0, unmatched: 1 })
      expect(m3.findings(id, { offset: 0, limit: 100 }).rows.some((r) => r.relevant)).toBe(false)
      m3.addFilter(id, 'Temp') // saving again does not drop the mark that has no finding
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'triage.json'), 'utf8')).relevant).toHaveLength(1)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('removes a filter and clears them all in the saved file too, and keeps the file once it has held decisions', async () => {
    const { dir, id } = makeRun(OBJS)
    try {
      const m = await open(dir)
      const a = m.addFilter(id, 'Vendor')
      m.addFilter(id, 'Temp')
      expect(listed(m, id)).toEqual(['a2.exe', 'a1.exe'])
      expect(m.removeFilter(id, a.filter!.id)).toMatchObject({ hidden: 2 })
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'triage.json'), 'utf8')).filters.map((f: any) => f.text)).toEqual(['Temp'])
      expect(m.clearFilters(id)).toMatchObject({ filters: [], hidden: 0 })
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'triage.json'), 'utf8')).filters).toEqual([])
      expect(listed(m, id)).toHaveLength(6)
      expect((await open(dir)).triage(id)).toMatchObject({ filters: [], hidden: 0 })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('says so when the decisions cannot be saved, and keeps them for the session', async () => {
    const { dir, id } = makeRun(OBJS)
    try {
      const m = await open(dir)
      fs.mkdirSync(path.join(dir, 'triage.json')) // something in the way, put there after the scan was opened: a folder where the file belongs
      const r = m.addFilter(id, 'Vendor')
      expect(r.ok).toBe(true)
      expect(r.state?.saveError).toContain('could not be saved')
      expect(listed(m, id)).toHaveLength(4) // the filter works anyway
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it.skipIf(!canLock)('does not write over a saved file that could not be read when the scan was opened, and says so', async () => {
    const { dir, id } = makeRun(OBJS)
    const file = path.join(dir, 'triage.json')
    try {
      writeTriage(file, id, [{ id: 'f1', text: 'Program Files', createdAt: NOW }], new Map())
      const before = fs.readFileSync(file, 'utf8')
      fs.chmodSync(file, 0o000) // what a virus scanner or a permission does for a moment
      const m = await open(dir)
      expect(m.triage(id)?.problem).toContain('could not be read')
      const r = m.addFilter(id, 'Temp') // the reader decides something anyway
      expect(r.ok).toBe(true)
      expect(listed(m, id)).toHaveLength(4) // it holds for the session
      expect(r.state?.saveError).toContain('Nothing you decide now is saved')
      fs.chmodSync(file, 0o644)
      expect(fs.readFileSync(file, 'utf8')).toBe(before) // what was there is still there
      expect((await open(dir)).triage(id)?.filters.map((f) => f.text)).toEqual(['Program Files'])
    } finally {
      try {
        fs.chmodSync(file, 0o644)
      } catch {
        /* not there */
      }
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('tells when the saved file was set aside', async () => {
    const { dir, id } = makeRun(OBJS)
    try {
      fs.writeFileSync(path.join(dir, 'triage.json'), '{ broken')
      const m = await open(dir)
      expect(m.triage(id)?.problem).toContain('triage.json.unreadable')
      expect(listed(m, id)).toHaveLength(6)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('refuses what it cannot use: an unknown scan, a text that is too short, a finding that is not there', async () => {
    const { dir, id } = makeRun(OBJS)
    try {
      const m = await open(dir)
      expect(m.addFilter('nope', 'Vendor')).toMatchObject({ ok: false })
      expect(m.addFilter(id, 'a')).toMatchObject({ ok: false })
      expect(m.setRelevant(id, 99, true)).toBeUndefined()
      expect(m.setRelevant(id, -1, true)).toBeUndefined()
      expect(m.setRelevant(id, 1.5, true)).toBeUndefined()
      expect(m.triage('nope')).toBeUndefined()
      expect(fs.existsSync(path.join(dir, 'triage.json'))).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('shows a hidden finding\'s detail with the number of filters that hide it', async () => {
    const { dir, id } = makeRun(OBJS)
    try {
      const m = await open(dir)
      const w2 = m.findings(id, { offset: 0, limit: 100 }).rows.find((r) => r.name === 'w2.dll')!
      m.addFilter(id, 'Vendor')
      expect((await m.finding(id, w2.seq)).hiddenBy).toBe(1)
      m.setRelevant(id, w2.seq, true)
      const d = await m.finding(id, w2.seq)
      expect(d.hiddenBy).toBeUndefined()
      expect(d.row.relevant).toEqual({ at: expect.any(String), excludedBy: 1 })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('a large scan', () => {
  it('is filtered, marked and sorted over every finding, quickly', () => {
    const N = 200_000
    const s = new FindingStore()
    for (let i = 0; i < N; i++) {
      const dirName = i % 10 === 0 ? 'Vendor' : `Other${i % 97}`
      const obj = assessment(['Notice', 'Warning', 'Alert'][i % 3], 40 + (i % 60), `/ev/${dirName}/file${i}.bin`)
      const ev = classify(obj)
      if (ev.kind !== 'finding') throw new Error()
      s.add(ev.row, ev.searchText, i * 300, 300, `k${i}`)
    }
    const t0 = performance.now()
    s.query({ offset: 0, limit: 100 }) // the first sort of the run
    const sort = performance.now() - t0
    const t1 = performance.now()
    const added = add(s, 'Vendor')
    const addMs = performance.now() - t1
    expect(added.newlyHidden).toBe(N / 10)
    const t2 = performance.now()
    const p = s.query({ offset: 0, limit: 100 })
    const viewMs = performance.now() - t2
    expect(p).toMatchObject({ filtered: N - N / 10, hidden: N / 10 })
    // marking one finding does not sort again: the sorted list is reused and only the view is rebuilt
    const t3 = performance.now()
    s.setRelevant(150_001, true, NOW)
    const first = s.query({ offset: 0, limit: 100 })
    const markMs = performance.now() - t3
    expect(first.rows[0].seq).toBe(150_001)
    expect(first.filtered).toBe(N - N / 10) // it was visible already; marking only moves it
    console.log(`200,000 findings: first sort ${sort.toFixed(0)} ms, adding a filter ${addMs.toFixed(0)} ms, view ${viewMs.toFixed(0)} ms, marking one and reading the list ${markMs.toFixed(0)} ms`)
    expect(addMs).toBeLessThan(2000)
    expect(viewMs).toBeLessThan(2000)
    expect(markMs).toBeLessThan(2000)
  })
})
