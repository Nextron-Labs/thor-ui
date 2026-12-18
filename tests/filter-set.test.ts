import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { classify } from '../src/main/events'
import { exportDestinationProblem } from '../src/main/exportDest'
import { FindingStore, recordKey } from '../src/main/findings'
import { RunManager } from '../src/main/runner'
import { readTriage } from '../src/main/triage'
import { FILTER_SET_FORMAT, FILTER_SET_VERSION, filterSetFileName, filterSetJson, parseFilterSet, type FilterSet } from '../src/shared/filterSet'
import { MAX_FILTERS } from '../src/shared/triage'
import type { ExclusionFilter, RunConfig, RunSummary, Settings } from '../src/shared/types'

/**
 * Filter sets: the text filters of one scan written to a file and read into the scan of another case. The file is checked whole before
 * anything is applied; the import merges, each text once, all or nothing, with one Undo.
 */

const NOW = '2026-12-18T09:00:00.000Z'
const assessment = (level: string, score: number, p: string, rule = `R_${score}`) => ({
  type: 'THOR assessment',
  meta: { level, module: 'Filescan', time: '2026-12-12T13:49:00.123456+01:00' },
  message: level === 'Alert' ? 'Malicious file found' : 'Suspicious file found',
  score,
  subject: { type: 'file', path: p },
  reasons: [{ type: 'reason', summary: `Rule for ${p}`, signature: { score, rule_name: rule, kind: 'YARA Rule' }, matched: [] }],
  reason_count: 1
})
const OBJS = [
  assessment('Notice', 40, '/ev/Program Files/Vendor/tool.exe'),
  assessment('Notice', 42, '/ev/Windows/WinSxS/amd64_x/WerFault.exe', 'WinSxS_Creation'),
  assessment('Warning', 70, '/ev/Windows/WinSxS/amd64_y/snake.dll', 'WinSxS_Creation'),
  assessment('Alert', 90, '/ev/Users/a/evil.exe'),
  assessment('Notice', 45, '/ev/Program Files/Vendor/WinSxS-helper.exe'),
  assessment('Warning', 60, '/ev/Windows/Temp/w1.txt')
]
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
const filled = () => {
  const s = new FindingStore()
  fill(s, OBJS)
  return s
}
const seqOf = (s: FindingStore, name: string) => s.query({ offset: 0, limit: 100 }).rows.find((r) => r.name === name)!.seq
const set = (filters: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ format: FILTER_SET_FORMAT, version: 1, filters, ...extra })
const read = (text: string): FilterSet => {
  const r = parseFilterSet(text)
  if (!r.ok) throw new Error(r.error)
  return r.set
}
const refused = (text: string): string => {
  const r = parseFilterSet(text)
  if (r.ok) throw new Error('was read')
  return r.error
}
const ZWSP = String.fromCharCode(0x200b)
const LS = String.fromCharCode(0x2028)
const ELLIPSIS = String.fromCharCode(0x2026)

describe('the filter set file', () => {
  const filters: ExclusionFilter[] = [
    { id: 'f1', text: 'WinSxS_Creation', createdAt: '2026-10-16T08:31:02.000Z' },
    { id: 'f2', text: '\\Windows\\WinSxS\\\nWerFault.exe', createdAt: '2026-10-16T08:35:40.000Z' }
  ]

  it('is readable JSON with a format, a version, the app version, the time, and each filter with its creation time; no ids, marks or notes', () => {
    const text = filterSetJson(filters, { appVersion: '0.8.0', exportedAt: NOW, name: 'Client image noise', description: 'Admin tools\nand WinSxS' })
    expect(text.endsWith('\n')).toBe(true)
    expect(text).toContain('\n  "filters": [\n') // two spaces, one filter per entry: easy to read and to diff in Git
    const data = JSON.parse(text)
    expect(data).toEqual({
      format: FILTER_SET_FORMAT,
      version: FILTER_SET_VERSION,
      name: 'Client image noise',
      description: 'Admin tools\nand WinSxS',
      appVersion: '0.8.0',
      exportedAt: NOW,
      filters: [
        { text: 'WinSxS_Creation', createdAt: '2026-10-16T08:31:02.000Z' },
        // A filter of several parts is a list of them: a finding must contain all.
        { text: ['\\Windows\\WinSxS\\', 'WerFault.exe'], createdAt: '2026-10-16T08:35:40.000Z' }
      ]
    })
    expect(text).not.toMatch(/"id"|relevant|note/)
  })

  it('leaves out a name and a description that were not given', () => {
    const data = JSON.parse(filterSetJson(filters, { appVersion: '0.8.0', exportedAt: NOW }))
    expect(Object.keys(data)).toEqual(['format', 'version', 'appVersion', 'exportedAt', 'filters'])
  })

  it('reads back exactly what it wrote', () => {
    const s = read(filterSetJson(filters, { appVersion: '0.8.0', exportedAt: NOW, name: 'N', description: 'D' }))
    expect(s).toEqual({ name: 'N', description: 'D', appVersion: '0.8.0', exportedAt: NOW, repeated: 0, filters: filters.map(({ text, createdAt }) => ({ text, createdAt })), rules: [] })
  })

  it('reads a file saved with a byte order mark, and without creation times', () => {
    expect(read('\uFEFF' + set([{ text: 'PsExec' }])).filters).toEqual([{ text: 'PsExec' }])
  })

  it('reads each filter once: the same parts in another case or order are the same filter', () => {
    const s = read(set([{ text: 'PsExec' }, { text: 'psexec' }, { text: ['abc', 'def'] }, { text: ['DEF', 'abc'] }, { text: 'other' }]))
    expect(s.filters.map((f) => f.text)).toEqual(['PsExec', 'abc\ndef', 'other'])
    expect(s.repeated).toBe(2)
  })

  it('reads a text the way a typed one is read: hidden characters become visible marks', () => {
    expect(read(set([{ text: `Win${ZWSP}SxS` }])).filters[0].text).toBe('Win⟨ZWSP⟩SxS')
  })

  it('ignores fields it does not know, so a later version can add some', () => {
    expect(read(set([{ text: 'PsExec', comment: 'admins use it' }], { author: 'someone' })).filters).toHaveLength(1)
  })

  describe('refuses a file that is not a filter set, and says what it is', () => {
    it.each([
      ['damaged JSON', '{ "format": "thor-ui-filters", "version": 1, "filters": [', /not valid JSON/],
      ['a list', '[]', /does not hold a JSON object/],
      ['another format', JSON.stringify({ format: 'something', version: 1, filters: [] }), /not a THOR UI filter set/],
      ['a scan\u2019s triage.json', JSON.stringify({ version: 1, scan: 'ab12', filters: [], relevant: [] }), /triage\.json of a scan/],
      ['a workflow', JSON.stringify({ name: 'W', steps: [] }), /workflow/],
      ['no version', JSON.stringify({ format: FILTER_SET_FORMAT, filters: [{ text: 'abc' }] }), /no known format version/],
      ['no filters', JSON.stringify({ format: FILTER_SET_FORMAT, version: 1 }), /no list of "filters"/],
      ['an empty set', set([]), /holds no filters/]
    ])('%s', (_what, text, message) => {
      expect(refused(text)).toMatch(message)
    })
  })

  it('refuses a file of a newer version, and says to update', () => {
    const e = refused(JSON.stringify({ format: FILTER_SET_FORMAT, version: FILTER_SET_VERSION + 1, filters: [{ text: 'abc' }] }))
    expect(e).toContain('newer version of THOR UI')
    expect(e).toContain(`format version ${FILTER_SET_VERSION + 1}`)
    expect(e).toContain('Update THOR UI')
  })

  it(`refuses more than ${MAX_FILTERS} filters`, () => {
    expect(refused(set(Array.from({ length: MAX_FILTERS + 1 }, (_, i) => ({ text: `filter ${i}` }))))).toMatch(/holds 201 filters. A scan holds at most 200/)
    expect(read(set(Array.from({ length: MAX_FILTERS }, (_, i) => ({ text: `filter ${i}` })))).filters).toHaveLength(MAX_FILTERS)
  })

  describe('refuses the whole file for one filter that a person could not type, and names it', () => {
    it.each([
      ['no text', { createdAt: NOW }, /Filter 2 has no "text"/],
      ['a number', { text: 42 }, /Filter 2 has no "text"/],
      ['an empty list', { text: [] }, /Filter 2 has no "text"/],
      ['an empty text', { text: '   ' }, /Filter 2 has an empty text/],
      ['a line break', { text: 'Program Files\nVendor' }, /Filter 2 has a line break in “Program Files Vendor”.*"text": \["first part", "second part"\]/],
      ['a line separator', { text: `abc${LS}def` }, /Filter 2 has a line break/],
      ['a line break in a part', { text: ['abc', 'def\r\nghi'] }, /Filter 2 has a line break/],
      ['a text that is too short', { text: 'ab' }, /Filter 2 has a text shorter than 3 characters: “ab”/],
      // A part that would be dropped silently (a selection drops it) makes a broader filter: refused instead.
      ['a part that is too short', { text: ['Program Files', 'ab'] }, /shorter than 3 characters: “ab”/],
      ['a short piece after a "…"', { text: `ab${ELLIPSIS}Vendor` }, /shorter than 3 characters: “ab”/],
      ['too many parts', { text: ['aaa', 'bbb', 'ccc', 'ddd', 'eee', 'fff', 'ggg', 'hhh', 'iii'] }, /more than 8 parts/],
      ['too long', { text: 'x'.repeat(1001) }, /too long \(at most 8 parts and 1,000 characters\)/],
      ['a creation time that is not one', { text: 'abc', createdAt: 'yesterday' }, /"createdAt" that is not a date/],
      ['not an object', 'PsExec', /Filter 2 is not an entry/]
    ])('%s', (_what, entry, message) => {
      const e = refused(set([{ text: 'fine filter' }, entry]))
      expect(e).toMatch(/^This filter set was not imported\./)
      expect(e).toMatch(message)
    })
  })

  it('names the first three problems and counts the rest', () => {
    const e = refused(set([{ text: 'ab' }, { text: 'fine' }, { text: 'cd' }, { text: 'ef' }, { text: 'gh' }, { text: 'ij' }]))
    expect(e).toContain('Filter 1 ')
    expect(e).toContain('Filter 3 ')
    expect(e).toContain('Filter 4 ')
    expect(e).not.toContain('Filter 5 ')
    expect(e).toContain('2 more entries have problems too.')
  })

  it('checks the name and the description', () => {
    expect(refused(set([{ text: 'abc' }], { name: 'one\ntwo' }))).toMatch(/name of the filter set has a line break/)
    expect(refused(set([{ text: 'abc' }], { name: 'n'.repeat(101) }))).toMatch(/name of the filter set is longer than 100/)
    expect(refused(set([{ text: 'abc' }], { name: 7 }))).toMatch(/name of the filter set is not a text/)
    expect(refused(set([{ text: 'abc' }], { description: 'd'.repeat(1001) }))).toMatch(/description of the filter set is longer than 1,000/)
    expect(refused(set([{ text: 'abc' }], { exportedAt: 'last week' }))).toMatch(/"exportedAt" that is not a date and time/)
    expect(refused(set([{ text: 'abc' }], { appVersion: 8 }))).toMatch(/"appVersion" that is not a version/)
    // Shown as text, hidden characters visible, lines kept.
    expect(read(set([{ text: 'abc' }], { name: `  Noise${ZWSP}  `, description: 'line one\nline two' }))).toMatchObject({ name: 'Noise⟨ZWSP⟩', description: 'line one\nline two' })
  })

  it('suggests a file name from the set name or the host, safe for any file system', () => {
    expect(filterSetFileName('Client image noise', 'WKS001')).toBe('Client-image-noise.thor-filters.json')
    expect(filterSetFileName(undefined, 'WKS001')).toBe('WKS001-filters.thor-filters.json')
    expect(filterSetFileName('../../etc/passwd', 'x')).toBe('etc-passwd.thor-filters.json')
    expect(filterSetFileName('***', undefined)).toBe('filters.thor-filters.json')
  })
})

describe('importing a filter set into a scan (FindingStore)', () => {
  it('previews what the new filters would hide, each finding once, by level, and which ones are set already', () => {
    const s = filled()
    s.addFilter('Program Files', 'f0', NOW) // hides tool.exe and WinSxS-helper.exe
    const before = s.rev
    const p = s.previewFilters(['WinSxS', 'program files', 'Temp', 'not in this scan'])
    expect(s.rev).toBe(before) // a preview changes nothing
    expect(p.existing).toEqual(['program files'])
    expect(p.fresh.map((f) => [f.text, f.hides])).toEqual([
      ['WinSxS', 3], // WerFault.exe, snake.dll, and WinSxS-helper.exe (hidden already)
      ['Temp', 1],
      ['not in this scan', 0]
    ])
    // WinSxS-helper.exe is hidden already: not counted again. A Warning among them is said by level.
    expect(p.wouldHide).toBe(3)
    expect(p.wouldHideBySeverity).toEqual({ Alert: 0, Warning: 2, Notice: 1 })
    expect(p.room).toBe(MAX_FILTERS - 1)
    expect(p.findings).toBe(OBJS.length)
  })

  it('counts a finding that two new filters contain once', () => {
    const p = filled().previewFilters(['WinSxS', 'WerFault'])
    expect(p.fresh.map((f) => f.hides)).toEqual([3, 1])
    expect(p.wouldHide).toBe(3)
  })

  it('keeps relevant findings in the list and says how many', () => {
    const s = filled()
    s.setRelevant(seqOf(s, 'snake.dll'), true, NOW)
    const p = s.previewFilters(['WinSxS'])
    expect(p.wouldHide).toBe(2)
    expect(p.kept).toBe(1)
    const r = s.addFilters([{ text: 'WinSxS', id: 'i1', createdAt: NOW }])
    expect(r).toMatchObject({ ok: true, newlyHidden: 2, kept: 1 })
    expect(s.query({ offset: 0, limit: 100 }).rows.map((x) => x.name)).toContain('snake.dll')
  })

  it('merges into the filters there are, never replaces them, and hides what the preview said', () => {
    const s = filled()
    s.addFilter('Temp', 'f0', NOW)
    const p = s.previewFilters(['WinSxS', 'temp', 'evil.exe'])
    const r = s.addFilters([
      { text: 'WinSxS', id: 'i1', createdAt: NOW },
      { text: 'temp', id: 'i2', createdAt: NOW },
      { text: 'evil.exe', id: 'i3', createdAt: NOW }
    ])
    if (!r.ok) throw new Error(r.error)
    expect(r.added.map((f) => f.id)).toEqual(['i1', 'i3'])
    expect(r.skipped).toBe(1)
    expect(r.newlyHidden).toBe(p.wouldHide)
    expect(r.newlyHiddenBySeverity).toEqual(p.wouldHideBySeverity)
    expect(s.state().filters.map((f) => f.id)).toEqual(['f0', 'i1', 'i3'])
    expect(s.state().hidden).toBe(5)
  })

  it('makes one change of the decisions for the whole import', () => {
    const s = filled()
    const before = s.rev
    s.addFilters([
      { text: 'WinSxS', id: 'i1', createdAt: NOW },
      { text: 'Temp', id: 'i2', createdAt: NOW }
    ])
    expect(s.rev).toBe(before + 1)
  })

  it('adds nothing the second time and says how many were skipped', () => {
    const s = filled()
    const list = [
      { text: 'WinSxS', id: 'i1', createdAt: NOW },
      { text: 'Temp', id: 'i2', createdAt: NOW }
    ]
    s.addFilters(list)
    const before = s.rev
    const again = s.addFilters(list.map((f) => ({ ...f, id: `${f.id}b` })))
    expect(again).toMatchObject({ ok: true, added: [], skipped: 2, newlyHidden: 0 })
    expect(s.rev).toBe(before)
    expect(s.state().filters).toHaveLength(2)
  })

  it(`adds all or nothing: more than ${MAX_FILTERS} filters in the scan is refused, and nothing changes`, () => {
    const s = filled()
    for (let i = 0; i < MAX_FILTERS - 2; i++) s.addFilter(`existing ${i}`, `e${i}`, NOW)
    const state = JSON.stringify(s.state())
    const r = s.addFilters([0, 1, 2].map((i) => ({ text: `imported ${i}`, id: `i${i}`, createdAt: NOW })))
    expect(r).toEqual({ ok: false, error: `This scan has ${MAX_FILTERS - 2} filters and would get 3 more: a scan holds at most ${MAX_FILTERS}. Remove some first.` })
    expect(JSON.stringify(s.state())).toBe(state)
    expect(s.previewFilters(['imported 0', 'imported 1', 'imported 2']).room).toBe(2)
  })

  it('refuses the whole list for a text that is not a filter', () => {
    const s = filled()
    const r = s.addFilters([
      { text: 'WinSxS', id: 'i1', createdAt: NOW },
      { text: 'ab', id: 'i2', createdAt: NOW }
    ])
    expect(r.ok).toBe(false)
    expect(s.state().filters).toHaveLength(0)
  })

  it('takes the whole import back with one Undo, and leaves the filters that were there', () => {
    const s = filled()
    s.addFilter('Temp', 'f0', NOW)
    const hiddenBefore = s.state().hidden
    const r = s.addFilters([
      { text: 'WinSxS', id: 'i1', createdAt: NOW },
      { text: 'evil.exe', id: 'i2', createdAt: NOW }
    ])
    if (!r.ok) throw new Error(r.error)
    expect(s.state().hidden).toBeGreaterThan(hiddenBefore)
    expect(s.removeFilters(r.added.map((f) => f.id))).toBe(2)
    expect(s.state().filters.map((f) => f.id)).toEqual(['f0'])
    expect(s.state().hidden).toBe(hiddenBefore)
    // A filter of the import that was removed by hand since is passed over.
    expect(s.removeFilters(['i1', 'gone'])).toBe(0)
  })

  it('hides findings that arrive after the import', () => {
    const s = new FindingStore()
    s.addFilters([{ text: 'WinSxS', id: 'i1', createdAt: NOW }])
    fill(s, OBJS)
    expect(s.state().hidden).toBe(3)
  })
})

// ---- The whole path in the application's runner: preview, import, saved with the scan ----

const settings: Settings = { thorDir: '', resultsDir: '', maxConcurrent: 1, threadBudget: 1, auditTrail: false }
function makeRun(objs: any[], id: string, evidence = '/evidence') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-filterset-run-'))
  const config: RunConfig = { id, sourceHostname: 'WKS-A', evidenceLabel: 'test', roots: [{ path: evidence }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: dir, createdAt: new Date().toISOString() }
  const summary: RunSummary = { config, state: 'Completed', startedAt: config.createdAt, endedAt: config.createdAt, counts: { Alert: 0, Warning: 0, Notice: 0 }, issueCount: 0, issueErrors: 0, infoAssessments: 0, partial: false, progress: { stale: true }, jsonPath: path.join(dir, 'thor.jsonl') }
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(summary))
  fs.writeFileSync(summary.jsonPath, objs.map((o) => JSON.stringify(o)).join('\n') + '\n')
  return { dir, id, config }
}

describe('importing a filter set in a scan of the application', () => {
  it('previews, imports once under its token, saves to triage.json, and Undo saves again', async () => {
    const a = makeRun(OBJS, 'aaaa1111')
    const b = makeRun(OBJS.slice(1), 'bbbb2222')
    try {
      const m = new RunManager(() => settings)
      await m.restore([a.dir, b.dir])
      m.addFilter(a.id, 'WinSxS_Creation')
      m.addFilter(a.id, 'Program Files')
      const exported = filterSetJson(m.filtersOf(a.id)!.filters, { appVersion: '0.8.0', exportedAt: NOW, name: 'Noise' })

      m.addFilter(b.id, 'program files') // set in b already: skipped
      const p = m.previewFilterImport(b.id, read(exported), 'noise.thor-filters.json')!
      expect(p).toMatchObject({ file: 'noise.thor-filters.json', name: 'Noise', total: 2, existing: ['Program Files'], wouldHide: 2, wouldHideBySeverity: { Alert: 0, Warning: 1, Notice: 1 } })
      expect(readTriage(path.join(b.dir, 'triage.json')).filters).toHaveLength(1) // a preview is not saved

      expect(m.importFilters(a.id, p.token)).toMatchObject({ ok: false }) // the token belongs to scan b
      const r = m.importFilters(b.id, p.token)
      expect(r).toMatchObject({ ok: true, skipped: 1, newlyHidden: 2, file: 'noise.thor-filters.json' })
      expect(r.added).toHaveLength(1)
      const savedB = readTriage(path.join(b.dir, 'triage.json')).filters
      expect(savedB.map((f) => f.text)).toEqual(['program files', 'WinSxS_Creation'])
      // The imported filter keeps the time it was first made in scan a.
      expect(savedB[1].createdAt).toBe(m.filtersOf(a.id)!.filters.find((f) => f.text === 'WinSxS_Creation')!.createdAt)
      expect(m.importFilters(b.id, p.token)).toMatchObject({ ok: false, error: expect.stringMatching(/not available any more/) }) // once

      // The same file again: nothing new, and the preview says so.
      const again = m.previewFilterImport(b.id, read(exported), 'noise.thor-filters.json')!
      expect(again.fresh).toEqual([])
      expect(again.existing).toHaveLength(2)

      // Undo: the import goes, the filter that was there stays, and that is saved.
      m.removeFilters(b.id, r.added!)
      expect(readTriage(path.join(b.dir, 'triage.json')).filters.map((f) => f.text)).toEqual(['program files'])
      // Relevant marks of scan a are not part of a set.
      expect(exported).not.toContain('relevant')
    } finally {
      fs.rmSync(a.dir, { recursive: true, force: true })
      fs.rmSync(b.dir, { recursive: true, force: true })
    }
  })
})

describe('where an export may be written', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'thor-export-dest-')))
  const evidence = path.join(tmp, 'evidence')
  const results = path.join(tmp, 'results', 'WKS_1')
  const other = path.join(tmp, 'elsewhere')
  for (const d of [evidence, results, other]) fs.mkdirSync(d, { recursive: true })
  const link = path.join(tmp, 'link-to-evidence')
  fs.symlinkSync(evidence, link)
  const config = makeRun([], 'cccc3333', evidence).config
  const scan: RunConfig = { ...config, outputDir: results }
  const opts = { ownName: /\.thor-filters\.json$/i, inResults: 'not in results', inEvidence: 'not in evidence' }

  it('refuses the evidence, also through a link and in another case where the volume ignores case', () => {
    expect(exportDestinationProblem(path.join(evidence, 'x.thor-filters.json'), [scan], opts)).toBe('not in evidence')
    expect(exportDestinationProblem(path.join(evidence, 'deep', 'x.json'), [scan], opts)).toBe('not in evidence')
    expect(exportDestinationProblem(path.join(link, 'x.thor-filters.json'), [scan], opts)).toBe('not in evidence')
    // A folder that is not there yet, behind a link (or, on Windows, under a short 8.3 name such as RUNNER~1): the part that is there
    // is resolved, and the rest is added to it.
    expect(exportDestinationProblem(path.join(link, 'deep', 'x.json'), [scan], opts)).toBe('not in evidence')
    if (process.platform === 'darwin') expect(exportDestinationProblem(path.join(evidence.toUpperCase(), 'x.json'), [scan], opts)).toBe('not in evidence')
  })

  it('takes only a filter set file into a results folder, never a file of the scan', () => {
    expect(exportDestinationProblem(path.join(results, 'run.json'), [scan], opts)).toBe('not in results')
    expect(exportDestinationProblem(path.join(results, 'triage.json'), [scan], opts)).toBe('not in results')
    expect(exportDestinationProblem(path.join(results, 'noise.thor-filters.json'), [scan], opts)).toBeUndefined()
  })

  it('takes any other place', () => {
    expect(exportDestinationProblem(path.join(other, 'noise.thor-filters.json'), [scan], opts)).toBeUndefined()
    expect(exportDestinationProblem(path.join(other, 'noise.json'), [scan], opts)).toBeUndefined()
  })

  it('checks every scan it is given', () => {
    const second: RunConfig = { ...scan, id: 'dddd4444', roots: [{ path: other }], outputDir: path.join(tmp, 'results', 'WKS_2') }
    expect(exportDestinationProblem(path.join(other, 'noise.thor-filters.json'), [scan, second], opts)).toBe('not in evidence')
  })
})
