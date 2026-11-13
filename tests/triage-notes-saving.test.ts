import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { classify } from '../src/main/events'
import { FindingStore, recordKey } from '../src/main/findings'
import { NotesStore } from '../src/main/notes'
import { RunManager } from '../src/main/runner'
import { MAX_MARKS, readTriage, writeTriage } from '../src/main/triage'
import type { RunConfig, RunSummary, Settings } from '../src/shared/types'

// Audit 2026-11-12, wave 3.2: decisions and notes that cannot be saved are said, never lost silently (M-12, M-17 main side, M-18, L-19,
// L-21, L-22). Finished scans written into a temporary folder and restored the way the application restores them; no scanner runs.

const NOW = '2026-11-13T08:00:00.000Z'
const assessment = (name: string, score = 80) => ({
  type: 'THOR assessment',
  meta: { level: 'Alert', module: 'Filescan', time: `2026-10-12T13:49:${String(score % 60).padStart(2, '0')}.123456+02:00` },
  message: 'Malicious file found',
  score,
  subject: { type: 'file', path: `/ev/${name}` },
  reasons: [{ type: 'reason', summary: `Rule for ${name}`, signature: { score, rule_name: `R_${score}`, kind: 'YARA Rule' }, matched: [] }],
  reason_count: 1
})
const OBJS = [assessment('a1.exe', 85), assessment('a2.exe', 90), assessment('n1.txt', 70)]
const settings: Settings = { thorDir: '', resultsDir: '', maxConcurrent: 1, threadBudget: 1, auditTrail: false }
/** A file can be made unreadable for its owner (not on Windows, and not for root). */
const canLock = process.platform !== 'win32' && process.getuid?.() !== 0

function makeRun(lines: string[], id = 'tns') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-triage-notes-'))
  const config: RunConfig = { id, sourceHostname: 'test', evidenceLabel: 'test', roots: [{ path: '/evidence' }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: dir, createdAt: NOW }
  const summary: RunSummary = { config, state: 'Completed', startedAt: NOW, endedAt: NOW, counts: { Alert: 0, Warning: 0, Notice: 0 }, issueCount: 0, issueErrors: 0, infoAssessments: 0, partial: false, progress: { stale: true }, jsonPath: path.join(dir, 'thor.jsonl') }
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(summary))
  fs.writeFileSync(summary.jsonPath, lines.join('\n') + '\n')
  return { dir, id, log: summary.jsonPath }
}
const run = (objs: any[] = OBJS, id?: string) => makeRun(objs.map((o) => JSON.stringify(o)), id)
const open = async (dir: string) => {
  const m = new RunManager(() => settings)
  await m.restore([dir])
  return m
}
const rows = (m: RunManager, id: string, q = {}) => m.findings(id, { offset: 0, limit: 100, ...q }).rows
const rowOf = (m: RunManager, id: string, name: string) => rows(m, id).find((r) => r.name === name)!
const withDir = async (r: { dir: string }, f: () => Promise<void> | void) => {
  try {
    await f()
  } finally {
    fs.chmodSync(r.dir, 0o755)
    fs.rmSync(r.dir, { recursive: true, force: true })
  }
}

describe('decisions that cannot be saved (M-12)', () => {
  it('are said, export with a caveat instead of being refused, and are saved when tried again', async () => {
    const r = run()
    await withDir(r, async () => {
      const m = await open(r.dir)
      fs.mkdirSync(path.join(r.dir, 'triage.json')) // in the way: a folder where the file belongs
      const a1 = rowOf(m, r.id, 'a1.exe')
      const state = m.setRelevant(r.id, a1.seq, true, a1.key)
      expect(state?.saveError).toMatch(/could not be saved/)
      expect(state?.relevant).toBe(1) // the mark holds for the session
      const h = await m.handover(r.id)
      expect(h.findings.map((f) => f.row.name)).toEqual(['a1.exe'])
      expect(h.caveats?.[0]).toMatch(/were not saved with the scan.*only record/)
      // the way is clear again: Try again saves what was decided
      fs.rmdirSync(path.join(r.dir, 'triage.json'))
      expect(m.retryTriage(r.id)?.saveError).toBeUndefined()
      expect(readTriage(path.join(r.dir, 'triage.json')).marks.size).toBe(1)
      expect((await m.handover(r.id)).caveats).toBeUndefined()
    })
  })
  it('a file set aside when the scan was opened does not block the export; the handover says so', async () => {
    const r = run()
    await withDir(r, async () => {
      fs.writeFileSync(path.join(r.dir, 'triage.json'), '{ damaged')
      const m = await open(r.dir)
      expect(m.triage(r.id)?.problem).toMatch(/kept as triage\.json\.unreadable/)
      const a2 = rowOf(m, r.id, 'a2.exe')
      expect(m.setRelevant(r.id, a2.seq, true, a2.key)?.saveError).toBeUndefined()
      const h = await m.handover(r.id)
      expect(h.findings).toHaveLength(1)
      expect(h.caveats?.join(' ')).toMatch(/saved earlier .* could not be used/)
    })
  })
  it.skipIf(!canLock)('in a read-only results folder: saving fails, the export works and says why', async () => {
    const r = run()
    await withDir(r, async () => {
      const m = await open(r.dir)
      fs.chmodSync(r.dir, 0o555)
      const n1 = rowOf(m, r.id, 'n1.txt')
      const error = m.setRelevant(r.id, n1.seq, true, n1.key)?.saveError
      // In words, without the name of a temporary file or the path of the folder.
      expect(error).toBe("The decisions could not be saved to triage.json: the scan's folder cannot be written to (no permission, or a read-only drive or share).")
      expect((await m.handover(r.id)).caveats?.[0]).toMatch(/not saved/)
      expect(() => m.setNote(r.id, n1.seq, n1.key!, 'a note')).toThrow("The note could not be saved to analyst-notes.json: the scan's folder cannot be written to")
    })
  })
})

describe('a saved file that could not be read when the scan was opened', () => {
  it.skipIf(!canLock)('is read again on Try again and merged with what was decided since, never written over', async () => {
    const r = run()
    const file = path.join(r.dir, 'triage.json')
    await withDir(r, async () => {
      writeTriage(file, r.id, [{ id: 'f1', text: 'Program Files', createdAt: NOW }], new Map([['earlier-key', { at: NOW }]]))
      fs.chmodSync(file, 0o000)
      const m = await open(r.dir)
      const a1 = rowOf(m, r.id, 'a1.exe')
      expect(m.setRelevant(r.id, a1.seq, true, a1.key)?.saveError).toMatch(/could not be read, and saving would replace it/)
      expect(m.retryTriage(r.id)?.saveError).toMatch(/could not be read/) // still locked: still not written
      fs.chmodSync(file, 0o644)
      const after = m.retryTriage(r.id)
      expect(after?.saveError).toBeUndefined()
      expect(after?.filters.map((f) => f.text)).toEqual(['Program Files'])
      const saved = readTriage(file)
      expect([...saved.marks.keys()].sort()).toEqual([a1.key, 'earlier-key'].sort())
      expect(saved.filters.map((f) => f.text)).toEqual(['Program Files'])
    })
  })
})

describe('notes can be found again and are exported when asked (M-18)', () => {
  it('marks rows with a note, lists only them, counts them, and exports the ones not marked relevant when asked', async () => {
    const r = run()
    await withDir(r, async () => {
      const m = await open(r.dir)
      const n1 = rowOf(m, r.id, 'n1.txt')
      m.setNote(r.id, n1.seq, n1.key!, 'Benign admin tool, checked with the owner.')
      expect(rowOf(m, r.id, 'n1.txt').hasNote).toBe(true)
      expect(rowOf(m, r.id, 'a1.exe').hasNote).toBeUndefined()
      expect(rows(m, r.id, { withNotes: true }).map((x) => x.name)).toEqual(['n1.txt'])
      expect(m.triage(r.id)).toMatchObject({ noted: 1, notedOnly: 1 })
      // the default export holds the relevant findings only; nothing is relevant yet
      await expect(m.handover(r.id)).rejects.toThrow(/relevant first/)
      const h = await m.handover(r.id, { includeNoted: true })
      expect(h.findings.map((f) => [f.row.name, f.note?.text])).toEqual([['n1.txt', 'Benign admin tool, checked with the owner.']])
      expect(h.selection).toMatch(/with an analyst note/)
      // marked relevant: no longer "noted only"
      const a1 = rowOf(m, r.id, 'a1.exe')
      m.setRelevant(r.id, a1.seq, true, a1.key)
      m.setRelevant(r.id, n1.seq, true, n1.key)
      expect(m.triage(r.id)).toMatchObject({ noted: 1, notedOnly: 0 })
      expect((await m.handover(r.id)).findings.map((f) => f.row.name).sort()).toEqual(['a1.exe', 'n1.txt'])
      // a note that is emptied is no note
      const note = m.note(r.id, n1.seq)
      m.setNote(r.id, n1.seq, n1.key!, '', note.note!.updatedAt)
      expect(rowOf(m, r.id, 'n1.txt').hasNote).toBeUndefined()
      expect(m.triage(r.id)).toMatchObject({ noted: 0 })
    })
  })
  it('knows the noted findings again after a restart', async () => {
    const r = run()
    await withDir(r, async () => {
      const m1 = await open(r.dir)
      const a2 = rowOf(m1, r.id, 'a2.exe')
      m1.setNote(r.id, a2.seq, a2.key!, 'Look at this one again.')
      const m2 = await open(r.dir)
      expect(rows(m2, r.id, { withNotes: true }).map((x) => x.name)).toEqual(['a2.exe'])
      expect(m2.triage(r.id)).toMatchObject({ noted: 1, notedOnly: 1 })
    })
  })
})

describe('details are the record the list was made from (L-19)', () => {
  it('refuses a record that changed in the log, and says when the log is gone', async () => {
    const r = run()
    await withDir(r, async () => {
      const m = await open(r.dir)
      const a1 = rowOf(m, r.id, 'a1.exe')
      // the same number of bytes, another record: a log edited after it was read
      fs.writeFileSync(r.log, fs.readFileSync(r.log, 'utf8').replace('a1.exe', 'b1.exe'))
      await expect(m.finding(r.id, a1.seq)).rejects.toThrow(/changed after it was read/)
      await expect(m.raw(r.id, a1.seq)).rejects.toThrow(/changed after it was read/)
      fs.rmSync(r.log)
      const a2 = rowOf(m, r.id, 'a2.exe')
      await expect(m.finding(r.id, a2.seq)).rejects.toThrow(/is not in the scan's folder any more/)
      await expect(m.finding(r.id, a2.seq)).rejects.not.toThrow(new RegExp(r.dir.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')))
    })
  })
})

describe('two byte-identical records are two findings (L-21)', () => {
  it('gives the repeat a key of its own, so a mark or a note lands on one of them only, also after a restart', async () => {
    const line = JSON.stringify(assessment('twin.exe'))
    const r = makeRun([line, line, JSON.stringify(assessment('other.exe', 60))])
    await withDir(r, async () => {
      const m = await open(r.dir)
      const twins = rows(m, r.id).filter((x) => x.name === 'twin.exe')
      expect(twins).toHaveLength(2)
      expect(twins.map((t) => t.key).sort()).toEqual([recordKey(line), `${recordKey(line)}.2`])
      const second = twins.find((t) => t.key!.endsWith('.2'))!
      m.setRelevant(r.id, second.seq, true, second.key)
      m.setNote(r.id, second.seq, second.key!, 'only this one')
      expect(rows(m, r.id).filter((x) => x.relevant).map((x) => x.key)).toEqual([second.key])
      expect(m.triage(r.id)).toMatchObject({ relevant: 1, noted: 1 })
      const m2 = await open(r.dir)
      expect(rows(m2, r.id).filter((x) => x.relevant).map((x) => x.key)).toEqual([second.key])
      expect(rows(m2, r.id, { withNotes: true }).map((x) => x.key)).toEqual([second.key])
      // the details and the export read the repeat's record (its text is the same as the first's)
      expect((await m2.finding(r.id, second.seq)).recordKey).toBe(second.key)
      expect((await m2.handover(r.id)).findings[0].key).toBe(second.key)
    })
  })
  it('refuses a mark sent with the key of another finding', async () => {
    const r = run()
    await withDir(r, async () => {
      const m = await open(r.dir)
      const a1 = rowOf(m, r.id, 'a1.exe')
      const a2 = rowOf(m, r.id, 'a2.exe')
      expect(m.setRelevant(r.id, a1.seq, true, a2.key)?.refused).toMatch(/not the one you saw/)
      expect(m.triage(r.id)?.relevant).toBe(0)
    })
  })
})

describe('edges of triage.json and analyst-notes.json (L-22)', () => {
  it('sets a second unusable file aside under a name of its own, so the first is not replaced', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-aside-'))
    try {
      const file = path.join(dir, 'triage.json')
      fs.writeFileSync(file, 'first damaged')
      expect(readTriage(file).problem).toMatch(/kept as triage\.json\.unreadable\./)
      fs.writeFileSync(file, 'second damaged')
      expect(readTriage(file).problem).toMatch(/kept as triage\.json\.unreadable-\d{4}-/)
      const aside = fs.readdirSync(dir).filter((n) => n.startsWith('triage.json.unreadable')).sort()
      expect(aside).toHaveLength(2)
      expect(aside.map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).sort()).toEqual(['first damaged', 'second damaged'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('does not write more marks than it reads, and refuses a mark beyond the limit', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-cap-'))
    try {
      const many = new Map(Array.from({ length: MAX_MARKS + 1 }, (_, i) => [`k${i}`, { at: NOW }]))
      expect(() => writeTriage(path.join(dir, 'triage.json'), 'x', [], many)).toThrow(/more than/)
      expect(fs.readdirSync(dir)).toEqual([])
      const store = new FindingStore()
      store.loadTriage([], new Map(Array.from({ length: MAX_MARKS }, (_, i) => [`k${i}`, { at: NOW }])))
      const raw = JSON.stringify(assessment('x.exe'))
      const ev = classify(JSON.parse(raw))
      if (ev.kind !== 'finding') throw new Error('not a finding')
      store.add(ev.row, ev.searchText, 0, raw.length, recordKey(raw), ev.hashText)
      expect(store.setRelevant(0, true, NOW)).toBe('full')
      expect(store.setRelevant(0, false, NOW)).toBe('ok') // taking a mark off is always possible
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('uses every good note when one entry is bad, keeps the bad one in the file, and says so', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-notes-'))
    try {
      const file = path.join(dir, 'analyst-notes.json')
      const bad = { key: 'b', text: 42 }
      fs.writeFileSync(file, JSON.stringify({ version: 1, notes: [{ key: 'a', text: 'good', updatedAt: NOW }, bad] }))
      const notes = new NotesStore(file)
      expect(notes.get('a')?.text).toBe('good')
      expect(notes.locked).toBeUndefined()
      expect(notes.problem).toMatch(/One entry .* could not be read/)
      notes.set('c', 'new note')
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
      expect(saved.notes).toContainEqual(bad)
      expect(saved.notes.map((n: any) => n.key)).toEqual(['a', 'c', 'b'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it.skipIf(!canLock)('never writes over a notes file it could not read', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-notes-lock-'))
    const file = path.join(dir, 'analyst-notes.json')
    try {
      fs.writeFileSync(file, JSON.stringify({ version: 1, notes: [{ key: 'a', text: 'kept', updatedAt: NOW }] }))
      fs.chmodSync(file, 0o000)
      const notes = new NotesStore(file)
      expect(notes.locked).toBe(true)
      expect(() => notes.set('a', 'replacement')).toThrow(/could not be read/)
      fs.chmodSync(file, 0o644)
      expect(new NotesStore(file).get('a')?.text).toBe('kept')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
