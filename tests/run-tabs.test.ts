import { describe, expect, it } from 'vitest'
import { classify } from '../src/main/events'
import { FindingStore, recordKey } from '../src/main/findings'
import { AFFECTED_SAMPLE, affectedPaths, groupIssues } from '../src/shared/issues'
import type { IssueRow } from '../src/shared/types'

// Audit 2026-11-12, wave 4.4: Scan issues count every affected object (M-36); a search hit in a hash says which (L-70).

const warning = (seq: number, file: string): IssueRow => ({ seq, origin: 'thor', level: 'Warning', module: 'Filescan', message: `Cannot read file ${file}: permission denied`, time: `2026-11-14T02:00:${String(seq % 60).padStart(2, '0')}Z` })

describe('affected objects of a group of scan issues (M-36)', () => {
  it('counts every distinct path, carries the first 200, and gives all of them on request', () => {
    const issues: IssueRow[] = []
    for (let i = 0; i < 2000; i++) issues.push(warning(i, `/ev/dir/file${i}.bin`))
    // The same file twice is one object.
    issues.push(warning(2000, '/ev/dir/file7.bin'))
    const [g] = groupIssues(issues)
    expect(g.count).toBe(2001)
    expect(g.affectedCount).toBe(2000)
    expect(g.affected).toHaveLength(AFFECTED_SAMPLE)
    const all = affectedPaths(issues, g.key)
    expect(all).toHaveLength(2000)
    expect(all[0]).toBe('/ev/dir/file0.bin')
    expect(new Set(all).size).toBe(2000)
  })
  it('gives nothing for a group that does not exist', () => {
    expect(affectedPaths([warning(0, '/ev/a/b')], 'no such group')).toEqual([])
  })
})

describe('a search hit in a hash (L-70)', () => {
  const SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  const store = () => {
    const s = new FindingStore()
    const o = { type: 'THOR assessment', meta: { level: 'Warning', module: 'Filescan', time: '2026-10-12T13:49:00.000000+02:00' }, message: 'Suspicious file found', score: 70, subject: { type: 'file', path: '/ev/tool.exe', hashes: { sha256: SHA } }, reasons: [{ summary: 'Rule R1', signature: { score: 70, rule_name: 'R1' }, matched: [] }], reason_count: 1 }
    const raw = JSON.stringify(o)
    const ev = classify(o)
    if (ev.kind !== 'finding') throw new Error('not a finding')
    s.add(ev.row, ev.searchText, 0, raw.length, recordKey(raw), ev.hashText)
    return s
  }
  it('names the hash that was found when nothing else in the row holds the text', () => {
    const [hit] = store().searchChunk(['49afbf4c8996fb92'], 'all', true, 0, 10)
    expect(hit.matchedHash).toBe(SHA)
  })
  it('names none when the text is in what the row shows', () => {
    const [hit] = store().searchChunk(['tool.exe'], 'all', true, 0, 10)
    expect(hit.matchedHash).toBeUndefined()
  })
})
