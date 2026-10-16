import { describe, expect, it } from 'vitest'
import { buildDetail } from '../src/main/detail'
import { classify } from '../src/main/events'
import { describeIssue, issueNotes, issuePart, issueSentence } from '../src/shared/findingIssues'

const truncated = { affected: '/subject/line', category: 'truncated', description: 'Truncated due to length' }
const CUT = "The log line was cut off (THOR: Truncated due to length). The rest is not in THOR's log, so what is shown is incomplete."

describe('what THOR reports for a finding, in words', () => {
  it('names the part of the record in plain words', () => {
    expect(issuePart('/subject/line')).toBe('log line')
    expect(issuePart('/subject/content')).toBe('file content')
    expect(issuePart('/subject/entry')).toBe('event log entry')
    expect(issuePart('/subject/content/elements/0')).toBe('file content')
    expect(issuePart('/subject/some_new_field')).toBe('some new field')
    expect(issuePart('/reasons/0/matched')).toBe('field /reasons/0/matched')
    expect(issuePart(undefined)).toBe('')
    expect(issuePart('  ')).toBe('')
  })

  it('says a truncation as THOR means it, and what it means for what is shown', () => {
    expect(describeIssue(truncated)).toEqual({ summary: 'The log line was cut off', thor: 'Truncated due to length', effect: "The rest is not in THOR's log, so what is shown is incomplete." })
    expect(issueSentence(truncated)).toBe(CUT)
    expect(issueSentence({ ...truncated, affected: '/subject/entry' })).toBe(CUT.replace('log line', 'event log entry'))
    expect(issueSentence({ ...truncated, category: 'Truncated' })).toBe(CUT)
  })

  it('keeps THOR\'s words for a category it does not know', () => {
    expect(issueSentence({ affected: '/subject/line', category: 'encoding', description: 'Invalid UTF-8.' })).toBe('Log line: encoding (THOR: Invalid UTF-8).')
    expect(issueSentence({ affected: '/subject/line', category: 'encoding' })).toBe('Log line: encoding.')
    expect(issueSentence({ category: 'encoding' })).toBe('THOR noted: encoding.')
    expect(issueSentence({ affected: '/subject/line' })).toBe('Log line: issue.')
  })

  it('has something to say when THOR names no part or gives no description', () => {
    expect(issueSentence({ category: 'truncated' })).toBe("A value in this finding was cut off (THOR: truncated). The rest is not in THOR's log, so what is shown is incomplete.")
    expect(issueSentence({})).toBe('THOR noted an issue.')
  })

  it('is not thrown by what is not text, and does not repeat what is too long', () => {
    expect(issueSentence({ affected: 5 as any, category: {} as any, description: ['x'] as any })).toBe('THOR noted an issue.')
    const long = describeIssue({ category: 'x', description: 'y'.repeat(500) })
    expect(long.thor).toHaveLength(200)
    expect(long.thor.endsWith('…')).toBe(true)
    expect(describeIssue({ category: 'x\n  y', description: 'a\n\nb' })).toEqual({ summary: 'THOR noted: x y', thor: 'a b' })
  })

  it('says each issue of a finding once, a few of them, and how many more', () => {
    expect(issueNotes(undefined)).toBeUndefined()
    expect(issueNotes([])).toBeUndefined()
    expect(issueNotes('truncated')).toBeUndefined()
    expect(issueNotes([null, 5])).toBeUndefined()
    expect(issueNotes([truncated, { ...truncated }])).toEqual([CUT])
    expect(issueNotes(['odd'])).toEqual(['THOR noted an issue (THOR: odd).'])
    const many = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => ({ affected: `/subject/${k}`, category: 'x' }))
    expect(issueNotes(many)).toEqual(['A: x.', 'B: x.', 'C: x.', 'D: x.', 'And 2 more.'])
  })
})

describe('a finding that carries issues', () => {
  const record = (extra: object = {}) => ({
    type: 'THOR assessment',
    meta: { level: 'Warning', module: 'Filescan', time: '2026-10-12T13:49:00+02:00' },
    message: 'Suspicious log line found',
    score: 74,
    subject: { type: 'log line', line_index: 7, line: 'x'.repeat(10) },
    reasons: [{ type: 'reason', summary: 'YARA rule R', signature: { score: 74, rule_name: 'R', kind: 'YARA Rule' }, matched: [] }],
    reason_count: 1,
    ...extra
  })

  it('has the sentences on its row, for the tooltip of the icon in the list', () => {
    const flagged = classify(record({ issues: [truncated] }))
    expect(flagged.kind === 'finding' && flagged.row.hasIssues).toBe(true)
    expect(flagged.kind === 'finding' && flagged.row.issueNotes).toEqual([CUT])
  })

  it('has nothing on its row when THOR reported nothing', () => {
    for (const none of [{}, { issues: [] }]) {
      const plain = classify(record(none))
      expect(plain.kind === 'finding' && plain.row.hasIssues).toBe(false)
      expect(plain.kind === 'finding' && plain.row.issueNotes).toBeUndefined()
    }
  })

  it('has every issue in its details, also one that is only a text', () => {
    const obj = record({ issues: [truncated, 'odd', { affected: '/subject/entry', category: 'truncated', description: 5 }] })
    const ev = classify(obj)
    const d = buildDetail(obj, { ...(ev as any).row, seq: 0 }, 100)
    expect(d.issues).toEqual([truncated, { description: 'odd' }, { affected: '/subject/entry', category: 'truncated', description: undefined }])
  })
})
