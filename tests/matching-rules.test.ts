import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { classify } from '../src/main/events'
import { FindingStore, recordKey } from '../src/main/findings'
import { RunManager } from '../src/main/runner'
import { readTriage } from '../src/main/triage'
import { filterSetJson, parseFilterSet, FILTER_SET_FORMAT } from '../src/shared/filterSet'
import { checkRule, parseRuleKey, ruleKey, ruleOf } from '../src/shared/rules'
import type { RunConfig, RunSummary, Settings } from '../src/shared/types'

/**
 * Matching rules: the rules that matched the findings of a scan, counted, and deactivated. A finding is hidden when every rule that matched
 * it is deactivated; one that a rule that is on matched too stays in the list. Relevant findings are never hidden.
 */

const NOW = '2026-12-18T09:00:00.000Z'
type R = { rule?: string; kind?: string; score?: number; summary?: string }
const finding = (level: string, p: string, reasons: R[], extra: Record<string, unknown> = {}) => ({
  type: 'THOR assessment',
  meta: { level, module: 'Filescan', time: '2026-12-12T13:49:00.123456+01:00' },
  message: 'Suspicious file found',
  score: 50,
  subject: { type: 'file', path: p },
  reasons: reasons.map((r) => ({
    type: 'reason',
    summary: r.summary ?? `Rule ${r.rule}`,
    signature: { score: r.score ?? 50, ...(r.rule ? { rule_name: r.rule } : {}), kind: r.kind ?? 'Sigma Rule', description: `About ${r.rule}`, author: 'Someone', false_positives: ['Admin tools'] },
    matched: []
  })),
  reason_count: reasons.length,
  ...extra
})
const NOISE = { rule: 'WinSxS Executable File Creation', kind: 'Sigma Rule', score: 40 }
const KEYWORDS = { rule: 'LOG_SUSP_PowerShell_Keywords', kind: 'YARA Rule', score: 60 }
const EMOTET = { rule: 'JPCERTCC_Emotet_1', kind: 'YARA Rule', score: 85 }
const OBJS = [
  finding('Notice', '/ev/Windows/WinSxS/a/one.exe', [NOISE]),
  finding('Notice', '/ev/Windows/WinSxS/b/two.exe', [NOISE, NOISE]), // the same rule twice in one finding counts once
  finding('Warning', '/ev/Windows/WinSxS/c/three.dll', [NOISE]),
  finding('Warning', '/ev/Users/a/script.ps1', [KEYWORDS]),
  finding('Alert', '/ev/Users/a/evil.ps1', [KEYWORDS, EMOTET]),
  finding('Notice', '/ev/Windows/WinSxS/d/four.exe', [NOISE, KEYWORDS])
]
const NOISE_KEY = ruleKey('Sigma Rule', NOISE.rule)
const KEYWORDS_KEY = ruleKey('YARA Rule', KEYWORDS.rule)
const EMOTET_KEY = ruleKey('YARA Rule', EMOTET.rule)

function fill(store: FindingStore, objs: any[]) {
  let offset = 0
  for (const o of objs) {
    const raw = JSON.stringify(o)
    const ev = classify(o)
    if (ev.kind !== 'finding') throw new Error('not a finding')
    store.add(ev.row, ev.searchText, offset, raw.length, recordKey(raw), ev.hashText, ev.rules)
    offset += raw.length + 1
  }
}
const filled = (objs = OBJS) => {
  const s = new FindingStore()
  fill(s, objs)
  return s
}
const names = (s: FindingStore, q: Record<string, unknown> = {}) => s.query({ offset: 0, limit: 100, ...q }).rows.map((r) => r.name)
const row = (s: FindingStore, key: string) => s.ruleList().rules.find((r) => r.key === key)!
const off = (s: FindingStore, ...keys: string[]) => s.setRulesOff(keys.map((k) => ({ ...parseRuleKey(k)!, createdAt: NOW })))

describe('the rule of a reason', () => {
  it('is its kind and name; a reason without a rule name is named by its summary', () => {
    expect(ruleOf({ summary: 's', signature: { rule_name: 'A', kind: 'YARA Rule' } })).toEqual({ name: 'A', kind: 'YARA Rule' })
    expect(ruleOf({ summary: 'Suspicious app path location found', signature: { kind: 'Internal Heuristic' } })).toEqual({ name: 'Suspicious app path location found', kind: 'Internal Heuristic' })
    expect(ruleOf({ signature: {} })).toBeUndefined()
    // A kind never holds the separator of a key, and a name is one line.
    expect(ruleOf({ signature: { rule_name: 'a\nb', kind: 'X|Y' } })).toEqual({ name: 'a b', kind: 'X/Y' })
    expect(parseRuleKey(ruleKey('Filename IOC', 'a | b'))).toEqual({ kind: 'Filename IOC', name: 'a | b' })
    expect(parseRuleKey('nothing')).toBeUndefined()
  })

  it('is checked when a file or the page names one', () => {
    expect(checkRule('A', 'YARA Rule')).toEqual({ ok: true, name: 'A', kind: 'YARA Rule' })
    expect(checkRule('', 'YARA Rule')).toMatchObject({ ok: false })
    expect(checkRule('A', undefined)).toMatchObject({ ok: false })
    expect(checkRule('a\nb', 'YARA Rule')).toMatchObject({ ok: false, error: expect.stringMatching(/line break/) })
    expect(checkRule('x'.repeat(301), 'YARA Rule')).toMatchObject({ ok: false })
    expect(checkRule('A', 'X|Y')).toMatchObject({ ok: false })
  })

  it('is read for every reason of a finding; a finding THOR logged only some reasons of is not whole', () => {
    const ev = classify(finding('Notice', '/x', [NOISE, KEYWORDS]))
    if (ev.kind !== 'finding') throw new Error()
    expect(ev.rules.hits.map((h) => h.name)).toEqual([NOISE.rule, KEYWORDS.rule])
    expect(ev.rules.whole).toBe(true)
    const cut = classify(finding('Notice', '/x', [NOISE], { reason_count: 3 }))
    if (cut.kind !== 'finding') throw new Error()
    expect(cut.rules.whole).toBe(false)
  })
})

describe('the rules of a scan (FindingStore)', () => {
  it('counts the findings of each rule by level, the ones it matched alone, and its scores', () => {
    const s = filled()
    const list = s.ruleList()
    expect(list.findings).toBe(6)
    expect(list.rules.map((r) => r.key)).toEqual([NOISE_KEY, KEYWORDS_KEY, EMOTET_KEY])
    expect(row(s, NOISE_KEY)).toMatchObject({ name: NOISE.rule, kind: 'Sigma Rule', findings: 4, bySeverity: { Alert: 0, Warning: 1, Notice: 3 }, alone: 3, score: 40, hides: 0 })
    expect(row(s, NOISE_KEY).off).toBeUndefined()
    expect(row(s, KEYWORDS_KEY)).toMatchObject({ findings: 3, alone: 1 })
    expect(row(s, EMOTET_KEY)).toMatchObject({ findings: 1, alone: 0, score: 85 })
  })

  it('shows the findings of one rule as a lens over the list', () => {
    const s = filled()
    expect(names(s, { rule: KEYWORDS_KEY })).toEqual(['evil.ps1', 'script.ps1', 'four.exe'])
    expect(names(s, { rule: KEYWORDS_KEY, severity: 'Alert' })).toEqual(['evil.ps1'])
    expect(names(s, { rule: ruleKey('YARA Rule', 'Not in this scan') })).toEqual([])
  })

  it('hides the findings every rule of which is deactivated, and leaves the ones a rule that is on matched too', () => {
    const s = filled()
    const rev = s.rev
    const r = off(s, NOISE_KEY)
    expect(r).toMatchObject({ ok: true, changed: [NOISE_KEY], skipped: 0, findings: 3, bySeverity: { Alert: 0, Warning: 1, Notice: 2 }, shared: 1, kept: 0 })
    expect(s.rev).toBe(rev + 1)
    expect(names(s)).toEqual(['evil.ps1', 'script.ps1', 'four.exe']) // four.exe: KEYWORDS matched it too
    expect(s.query({ offset: 0, limit: 100 }).hidden).toBe(3)
    expect(row(s, NOISE_KEY)).toMatchObject({ off: NOW, hides: 3 })
    // Deactivating the other rule of four.exe hides it too; evil.ps1 keeps its Emotet rule.
    expect(off(s, KEYWORDS_KEY)).toMatchObject({ ok: true, findings: 2, shared: 1 })
    expect(names(s)).toEqual(['evil.ps1'])
    expect(s.state()).toMatchObject({ hidden: 5, keptVisible: 0 })
    expect(s.state().rules.map((r) => [r.name, r.findings, r.hides])).toEqual([
      [NOISE.rule, 4, 4],
      [KEYWORDS.rule, 3, 2]
    ])
    // Deactivating it again changes nothing.
    const again = off(s, NOISE_KEY)
    expect(again).toMatchObject({ ok: true, changed: [], skipped: 1, findings: 0 })
  })

  it('lists what a deactivated rule hides for Review, relevant findings included', () => {
    const s = filled()
    s.setRelevant(0, true, NOW)
    off(s, NOISE_KEY)
    expect(names(s, { hiddenByRule: NOISE_KEY }).sort()).toEqual(['one.exe', 'three.dll', 'two.exe'])
    expect(names(s)).toContain('one.exe') // relevant: never hidden
    expect(s.state()).toMatchObject({ hidden: 2, keptVisible: 1 })
    expect(s.row(0)?.relevant).toMatchObject({ rulesOff: true })
    expect(s.hiddenByRules(0)).toBe(false)
    expect(s.hiddenByRules(1)).toBe(true)
  })

  it('says how many relevant findings stay, and counts a finding a filter hides already once', () => {
    const s = filled()
    s.setRelevant(0, true, NOW)
    s.addFilter('three.dll', 'f1', NOW)
    const r = off(s, NOISE_KEY)
    expect(r).toMatchObject({ findings: 1, kept: 1, shared: 1 }) // two.exe; one.exe is relevant; three.dll was hidden by the filter
    expect(s.state().hidden).toBe(2)
    // What the rule hides, in its row and in the Hidden panel: two.exe and three.dll (the filter hides it too), not the relevant one.
    expect(row(s, NOISE_KEY).hides).toBe(2)
    expect(s.state().rules[0]).toMatchObject({ hides: 2, bySeverity: { Alert: 0, Warning: 1, Notice: 1 } })
  })

  it('never hides a finding that THOR logged only some reasons of', () => {
    const s = filled([finding('Notice', '/ev/x.exe', [NOISE], { reason_count: 2 }), ...OBJS])
    // Said apart from the findings another rule matched too: the reason it stays is another one.
    expect(off(s, NOISE_KEY)).toMatchObject({ findings: 3, shared: 1, partial: 1 })
    expect(names(s)).toContain('x.exe')
    expect(s.ruleDetail(NOISE_KEY)?.effect).toMatchObject({ partial: 1 })
  })

  it('activates rules again: their findings come back, unless a filter hides them', () => {
    const s = filled()
    off(s, NOISE_KEY, KEYWORDS_KEY)
    s.addFilter('one.exe', 'f1', NOW)
    const r = s.setRulesOn([NOISE_KEY, KEYWORDS_KEY, 'YARA Rule|never'])
    expect(r).toMatchObject({ changed: [NOISE_KEY, KEYWORDS_KEY], findings: 4 })
    expect(names(s)).not.toContain('one.exe')
    expect(s.state().rules).toEqual([])
  })

  it('hides findings that arrive while the scan runs, and keeps a rule that matched nothing yet', () => {
    const s = filled(OBJS.slice(3, 5))
    off(s, NOISE_KEY) // not in the scan yet
    expect(s.state().rules).toMatchObject([{ key: NOISE_KEY, findings: 0, hides: 0 }])
    fill(s, OBJS.slice(5)) // four.exe: KEYWORDS matched it too
    expect(names(s)).toContain('four.exe')
    fill(s, OBJS.slice(0, 3))
    expect(names(s)).not.toContain('one.exe')
    expect(row(s, NOISE_KEY)).toMatchObject({ findings: 4, hides: 3, off: NOW })
  })

  it('keeps the deactivated rules when the log is read again', () => {
    const s = filled()
    off(s, NOISE_KEY)
    s.clear()
    expect(s.ruleList().rules).toEqual([])
    fill(s, OBJS)
    expect(s.state().hidden).toBe(3)
  })

  it('refuses more deactivated rules than a scan holds, and then changes nothing', () => {
    const s = filled()
    const many = Array.from({ length: 1001 }, (_, i) => ({ name: `R${i}`, kind: 'YARA Rule', createdAt: NOW }))
    expect(s.setRulesOff(many)).toMatchObject({ ok: false, error: expect.stringMatching(/at most 1000/) })
    expect(s.state().rules).toEqual([])
  })

  it('tells about one rule: what it says, where its findings are, which rules matched them too, and what deactivating it does', () => {
    const s = filled()
    const d = s.ruleDetail(NOISE_KEY)!
    expect(d).toMatchObject({ description: `About ${NOISE.rule}`, author: 'Someone', falsePositives: ['Admin tools'], placeCount: 4 })
    expect(d.places[0].place).toMatch(/WinSxS/)
    expect(d.also).toEqual([{ key: KEYWORDS_KEY, name: KEYWORDS.rule, kind: 'YARA Rule', n: 1 }])
    expect(d.effect).toEqual({ hides: 3, bySeverity: { Alert: 0, Warning: 1, Notice: 2 }, shared: 1, kept: 0, filtered: 0, partial: 0 })
    expect(d.modules).toEqual([{ name: 'Filescan', n: 4 }])
    expect(s.ruleDetail('YARA Rule|never')).toBeUndefined()
    expect(d.noPlace).toBe(0)
  })

  it('counts the findings THOR logged no path for apart from the folders (a log line whose file it did not log)', () => {
    const line = { ...finding('Warning', '', [KEYWORDS]), subject: { type: 'log line', line_index: 5422, line: 'refreshenv' }, context: null }
    const d = filled([...OBJS, line] as any[]).ruleDetail(KEYWORDS_KEY)!
    expect(d.noPlace).toBe(1)
    expect(d.places.map((p) => p.place)).not.toContain('')
    expect(d.placeCount).toBe(2)
  })

  it('previews deactivated rules of a filter set together with its filters, each finding counted once', () => {
    const s = filled()
    off(s, EMOTET_KEY)
    const p = s.previewFilters(['three.dll'], [
      { name: NOISE.rule, kind: 'Sigma Rule' },
      { name: KEYWORDS.rule, kind: 'YARA Rule' },
      { name: EMOTET.rule, kind: 'YARA Rule' },
      { name: 'Not in this scan', kind: 'YARA Rule' }
    ])
    expect(p.existingRules).toEqual([{ name: EMOTET.rule, kind: 'YARA Rule' }])
    expect(p.freshRules.map((r) => [r.name, r.findings, r.hides])).toEqual([
      [NOISE.rule, 4, 4],
      [KEYWORDS.rule, 3, 3], // with Emotet off and NOISE in the set, all three of its findings go
      ['Not in this scan', 0, 0]
    ])
    expect(p).toMatchObject({ wouldHide: 6, ruleRoom: 999 })
  })
})

// ---- In the application: saved with the scan, read again, exported and imported in a filter set ----

const settings: Settings = { thorDir: '', resultsDir: '', maxConcurrent: 1, threadBudget: 1, auditTrail: false }
function makeRun(objs: any[], id: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-rules-run-'))
  const config: RunConfig = { id, sourceHostname: 'WKS-A', evidenceLabel: 'test', roots: [{ path: '/evidence' }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: dir, createdAt: new Date().toISOString() }
  const summary: RunSummary = { config, state: 'Completed', startedAt: config.createdAt, endedAt: config.createdAt, counts: { Alert: 0, Warning: 0, Notice: 0 }, issueCount: 0, issueErrors: 0, infoAssessments: 0, partial: false, progress: { stale: true }, jsonPath: path.join(dir, 'thor.jsonl') }
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(summary))
  fs.writeFileSync(summary.jsonPath, objs.map((o) => JSON.stringify(o)).join('\n') + '\n')
  return { dir, id, config }
}

describe('deactivated rules in a scan of the application', () => {
  it('are saved in triage.json, applied after a restart, and named on the reasons of a finding', async () => {
    const a = makeRun(OBJS, 'aaaa1111')
    try {
      const m = new RunManager(() => settings)
      await m.restore([a.dir])
      expect(m.rules(a.id)?.rules).toHaveLength(3)
      const r = m.deactivateRules(a.id, [{ key: NOISE_KEY }])
      expect(r).toMatchObject({ ok: true, changed: [NOISE_KEY], findings: 3, shared: 1 })
      expect(r.state?.hidden).toBe(3)
      const saved = readTriage(path.join(a.dir, 'triage.json'))
      expect(saved.rules).toMatchObject([{ name: NOISE.rule, kind: 'Sigma Rule' }])
      expect(JSON.parse(fs.readFileSync(path.join(a.dir, 'triage.json'), 'utf8')).rules).toHaveLength(1)

      // A rule the page names wrongly is refused, and nothing changes.
      expect(m.deactivateRules(a.id, [{ key: 'no separator' }])).toMatchObject({ ok: false })

      const again = new RunManager(() => settings)
      await again.restore([a.dir])
      expect(again.triage(a.id)).toMatchObject({ hidden: 3, rules: [{ key: NOISE_KEY, hides: 3 }] })
      const reasons = await again.reasons(a.id, 5, { offset: 0, limit: 10 })
      expect(reasons.items.map((x) => [x.ruleKey, !!x.ruleOff])).toEqual([
        [NOISE_KEY, true],
        [KEYWORDS_KEY, false]
      ])
      const detail = await again.finding(a.id, 0)
      expect(detail.hiddenByRules).toBe(true)

      // Undo of a deactivation keeps the time the rule was first deactivated.
      const first = again.triage(a.id)!.rules[0].createdAt
      again.activateRules(a.id, [NOISE_KEY])
      expect(readTriage(path.join(a.dir, 'triage.json')).rules).toEqual([])
      again.deactivateRules(a.id, [{ key: NOISE_KEY, createdAt: first }])
      expect(readTriage(path.join(a.dir, 'triage.json')).rules[0].createdAt).toBe(first)
    } finally {
      fs.rmSync(a.dir, { recursive: true, force: true })
    }
  })

  it('leaves out saved rules that are not rules, and keeps the rest of triage.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thor-rules-triage-'))
    try {
      const file = path.join(dir, 'triage.json')
      fs.writeFileSync(
        file,
        JSON.stringify({
          version: 1,
          filters: [{ id: 'f1', text: 'abc', createdAt: NOW }],
          rules: [{ name: 'A', kind: 'YARA Rule', createdAt: NOW }, { name: 'A', kind: 'YARA Rule' }, { name: 'B' }, 'x', { name: 'C', kind: 'Sigma Rule', createdAt: 'never' }],
          relevant: []
        })
      )
      const t = readTriage(file)
      expect(t.problem).toBeUndefined()
      expect(t.filters).toHaveLength(1)
      expect(t.rules.map((r) => r.name)).toEqual(['A', 'C'])
      expect(t.rules[1].createdAt).toBe(new Date(0).toISOString())
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('go into a filter set and come out of it in the scan of another case, with one Undo for filters and rules', async () => {
    const a = makeRun(OBJS, 'aaaa1111')
    const b = makeRun(OBJS.slice(2), 'bbbb2222')
    try {
      const m = new RunManager(() => settings)
      await m.restore([a.dir, b.dir])
      m.deactivateRules(a.id, [{ key: NOISE_KEY }])
      m.addFilter(a.id, 'script.ps1')
      const src = m.filtersOf(a.id)!
      const text = filterSetJson(src.filters, { appVersion: '0.9.0', exportedAt: NOW }, src.rules)
      expect(JSON.parse(text).rules).toEqual([{ name: NOISE.rule, kind: 'Sigma Rule', createdAt: src.rules[0].createdAt }])
      const read = parseFilterSet(text)
      if (!read.ok) throw new Error(read.error)
      expect(read.set.rules).toHaveLength(1)

      const p = m.previewFilterImport(b.id, read.set, 'noise.thor-filters.json')!
      // Scan b: three.dll goes with the rule (four.exe has KEYWORDS too), script.ps1 with the filter.
      expect(p).toMatchObject({ total: 1, totalRules: 1, wouldHide: 2, freshRules: [{ name: NOISE.rule, findings: 2, hides: 1 }] })
      const r = m.importFilters(b.id, p.token)
      expect(r).toMatchObject({ ok: true, addedRules: [NOISE_KEY], newlyHidden: 2 })
      expect(readTriage(path.join(b.dir, 'triage.json')).rules).toHaveLength(1)
      expect(m.undoImport(b.id, r.added!, r.addedRules!)).toMatchObject({ hidden: 0, rules: [], filters: [] })
      expect(readTriage(path.join(b.dir, 'triage.json'))).toMatchObject({ filters: [], rules: [] })
    } finally {
      fs.rmSync(a.dir, { recursive: true, force: true })
      fs.rmSync(b.dir, { recursive: true, force: true })
    }
  })
})

describe('rules in a filter set file', () => {
  const file = (extra: Record<string, unknown>) => JSON.stringify({ format: FILTER_SET_FORMAT, version: 1, filters: [], ...extra })
  it('may be the whole set, and are read once each', () => {
    const r = parseFilterSet(file({ rules: [{ name: 'A', kind: 'YARA Rule' }, { name: 'A', kind: 'YARA Rule' }, { name: 'A', kind: 'Sigma Rule' }] }))
    expect(r).toMatchObject({ ok: true, set: { filters: [], rules: [{ name: 'A' }, { name: 'A', kind: 'Sigma Rule' }], repeated: 1 } })
  })
  it.each([
    [{}, /no filters and no rules/],
    [{ rules: 'A' }, /not a list/],
    [{ rules: [{ name: 'A' }] }, /Rule 1 it has no rule type/],
    [{ rules: [{ name: 'a\nb', kind: 'YARA Rule' }] }, /Rule 1 its name or type has a line break/],
    [{ rules: [{ name: 'A', kind: 'YARA Rule', createdAt: 'yesterday' }] }, /Rule 1 has a "createdAt"/],
    [{ rules: Array.from({ length: 1001 }, (_, i) => ({ name: `R${i}`, kind: 'YARA Rule' })) }, /at most 1,000/]
  ])('are refused whole when one is wrong (%#)', (extra, error) => {
    const r = parseFilterSet(file(extra))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(error)
  })
})
