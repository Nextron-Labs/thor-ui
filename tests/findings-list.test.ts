import { describe, expect, it } from 'vitest'
import { classify } from '../src/main/events'
import { FindingStore, recordKey } from '../src/main/findings'
import type { FindingQuery } from '../src/shared/types'

// Audit 2026-11-12, wave 3.3 (M-15, M-31): a list that is open keeps its order while the reader marks findings, and says where a finding
// is in it, so the page can keep the cursor and the scroll position on findings rather than on row numbers.

const NOW = '2026-11-13T08:00:00.000Z'
const assessment = (level: string, score: number, name: string) => ({
  type: 'THOR assessment',
  meta: { level, module: 'Filescan', time: `2026-10-12T13:49:${String(score % 60).padStart(2, '0')}.000000+02:00` },
  message: 'Suspicious file found',
  score,
  subject: { type: 'file', path: `/ev/${name}` },
  reasons: [{ summary: `Rule ${name}`, signature: { score, rule_name: `R_${name}` }, matched: [] }],
  reason_count: 1
})
function store() {
  const s = new FindingStore()
  let offset = 0
  for (const o of [assessment('Alert', 90, 'a1'), assessment('Alert', 80, 'a2'), assessment('Warning', 70, 'w1'), assessment('Warning', 60, 'w2'), assessment('Notice', 50, 'n1'), assessment('Notice', 40, 'n2')]) {
    const raw = JSON.stringify(o)
    const ev = classify(o)
    if (ev.kind !== 'finding') throw new Error('not a finding')
    s.add(ev.row, ev.searchText, offset, raw.length, recordKey(raw), ev.hashText)
    offset += raw.length + 1
  }
  return s
}
const names = (s: FindingStore, q: Partial<FindingQuery> = {}) => s.query({ offset: 0, limit: 100, ...q }).rows.map((r) => r.name)
const seq = (s: FindingStore, name: string) => s.query({ offset: 0, limit: 100 }).rows.find((r) => r.name === name)!.seq

describe('a list opened at a revision (firstAsOf)', () => {
  it('keeps a finding marked since in its place, shows its mark, and moves it to the front when opened again', () => {
    const s = store()
    const opened = s.rev
    s.setRelevant(seq(s, 'w2'), true, NOW)
    expect(names(s, { firstAsOf: opened })).toEqual(['a1', 'a2', 'w1', 'w2', 'n1', 'n2'])
    expect(s.query({ offset: 0, limit: 100, firstAsOf: opened }).rows[3].relevant).toBeTruthy()
    expect(s.query({ offset: 0, limit: 100, firstAsOf: opened }).relevant).toBe(0) // no line under a group: nothing was moved to the front
    // opened again (sorted, filtered, refreshed), or asked without a revision: relevant first
    expect(names(s, { firstAsOf: s.rev })).toEqual(['w2', 'a1', 'a2', 'w1', 'n1', 'n2'])
    expect(names(s)).toEqual(['w2', 'a1', 'a2', 'w1', 'n1', 'n2'])
  })
  it('keeps a finding whose mark was taken off since at the front, unmarked, until the list is opened again', () => {
    const s = store()
    s.setRelevant(seq(s, 'n2'), true, NOW)
    const opened = s.rev
    expect(names(s, { firstAsOf: opened })[0]).toBe('n2')
    s.setRelevant(seq(s, 'n2'), false, NOW)
    const page = s.query({ offset: 0, limit: 100, firstAsOf: opened })
    expect(page.rows[0]).toMatchObject({ name: 'n2' })
    expect(page.rows[0].relevant).toBeUndefined()
    expect(names(s, { firstAsOf: s.rev })).toEqual(['a1', 'a2', 'w1', 'w2', 'n1', 'n2'])
  })
  it('a mark set and taken off again since is as if nothing happened; two marks in a row stay in their places', () => {
    const s = store()
    const opened = s.rev
    s.setRelevant(seq(s, 'w1'), true, NOW)
    s.setRelevant(seq(s, 'w1'), false, NOW)
    s.setRelevant(seq(s, 'n1'), true, NOW)
    s.setRelevant(seq(s, 'a2'), true, NOW)
    expect(names(s, { firstAsOf: opened })).toEqual(['a1', 'a2', 'w1', 'w2', 'n1', 'n2'])
    expect(names(s, { firstAsOf: s.rev })).toEqual(['a2', 'n1', 'a1', 'w1', 'w2', 'n2'])
  })
  it('a finding a filter hides and that is marked since stays in the list at its place; taken off since, it stays until opened again', () => {
    const s = store()
    const w2 = seq(s, 'w2')
    s.addFilter('Rule w', 'f1', NOW) // hides w1 and w2
    const opened = s.rev
    expect(names(s, { firstAsOf: opened })).toEqual(['a1', 'a2', 'n1', 'n2'])
    s.setRelevant(w2, true, NOW)
    expect(names(s, { firstAsOf: opened })).toEqual(['a1', 'a2', 'w2', 'n1', 'n2'])
    const now = s.rev
    expect(names(s, { firstAsOf: now })).toEqual(['w2', 'a1', 'a2', 'n1', 'n2'])
    s.setRelevant(w2, false, NOW)
    expect(names(s, { firstAsOf: now })).toEqual(['w2', 'a1', 'a2', 'n1', 'n2'])
    expect(names(s, { firstAsOf: s.rev })).toEqual(['a1', 'a2', 'n1', 'n2'])
  })
  it('lists a finding marked since among the relevant ones', () => {
    const s = store()
    s.setRelevant(seq(s, 'n1'), true, NOW)
    const opened = s.rev
    s.setRelevant(seq(s, 'a2'), true, NOW)
    expect(names(s, { relevantOnly: true, firstAsOf: opened })).toEqual(['n1', 'a2'])
  })
})

describe('where a finding is in the list (locate)', () => {
  it('says the index of a finding in the list as it is asked for, and -1 when it is not in it', () => {
    const s = store()
    expect(s.query({ offset: 0, limit: 1, locate: seq(s, 'w2') }).located).toBe(3)
    expect(s.query({ offset: 0, limit: 1, locate: seq(s, 'w2'), sort: 'score', dir: 'asc' }).located).toBe(2)
    expect(s.query({ offset: 0, limit: 1, locate: seq(s, 'w2'), severity: 'Alert' }).located).toBe(-1)
    s.setRelevant(seq(s, 'w2'), true, NOW)
    expect(s.query({ offset: 0, limit: 1, locate: seq(s, 'w2') }).located).toBe(0)
    expect(s.query({ offset: 0, limit: 1 }).located).toBeUndefined()
  })
})
