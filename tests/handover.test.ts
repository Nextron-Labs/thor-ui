import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NotesStore } from '../src/main/notes'
import { handoverHtml } from '../src/main/handover'
import { RunManager } from '../src/main/runner'
import type { RunSummary, Settings } from '../src/shared/types'
import { handoverFixture } from './fixtures/handover'
import { buildReasons } from '../src/main/detail'

const fixture = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handover-'))
  const settings: Settings = { thorDir: '', resultsDir: dir, threadBudget: 1, maxConcurrent: 1, auditTrail: false }
  const scan: RunSummary = { config: { id: 'case', sourceHostname: '<host>', evidenceLabel: 'host', roots: [{ path: '/evidence' }], targetOs: 'auto', threads: 1, mappings: [], excludePaths: ['excluded'], fileSizeLimit: '200MB', auditTrail: false, outputDir: dir, createdAt: new Date().toISOString() }, state: 'Completed with issues', partial: true, sourceCoverageUncertain: true, counts: { Alert: 0, Warning: 0, Notice: 0 }, issueCount: 0, issueErrors: 0, infoAssessments: 0, progress: { stale: true }, jsonPath: path.join(dir, 'thor.jsonl') }
  const rows = [1, 2].map(i => ({ type: 'THOR assessment', meta: { level: 'Alert', module: 'Filescan', time: `2026-10-01T00:00:0${i}Z` }, subject: { type: 'file', path: `/evidence/${i}`, hashes: { sha256: 'a'.repeat(64) } }, score: 90, message: 'Malicious file found', reasons: [{ summary: '<script>alert(1)</script>', signature: { rule_name: `RULE_${i}` }, matched: [{ data: { data: 'full match', encoding: 'plain' } }] }] }))
  fs.writeFileSync(scan.jsonPath, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ ...scan, extraIssues: [{ origin: 'user', level: 'Warning', message: 'Skipped by user', time: new Date().toISOString() }] }))
  return { dir, settings, scan }
}

describe('analyst notes', () => {
  it('persists notes atomically, detects stale edits, removes notes, and sets a damaged file aside', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-'))
    const file = path.join(dir, 'analyst-notes.json')
    try {
      const notes = new NotesStore(file)
      const first = notes.set('key', 'Known admin tool')!
      expect(new NotesStore(file).get('key')).toEqual(first)
      expect(() => notes.set('key', 'stale')).toThrow(/changed elsewhere/)
      expect(() => notes.set('other', 'a'.repeat(10001))).toThrow(/10.*000|10000/)
      notes.set('key', '', first.updatedAt)
      expect(new NotesStore(file).get('key')).toBeUndefined()
      // A damaged file is set aside, kept as it was, and notes start afresh (audit L-22): nothing in it is written over.
      fs.writeFileSync(file, 'broken original')
      const fresh = new NotesStore(file)
      expect(fresh.problem).toMatch(/kept as analyst-notes\.json\.unreadable/)
      fresh.set('key', 'replacement')
      expect(fs.readFileSync(`${file}.unreadable`, 'utf8')).toBe('broken original')
      expect(new NotesStore(file).get('key')?.text).toBe('replacement')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('readable HTML handover', () => {
  // Inspect the analyst-facing body independently of the optional JSON references.
  const visible = (html: string) => html.replace(/<details\b[\s\S]*?<\/details>/g, '')

  it('includes UI evidence, notes and scan provenance outside collapsed JSON', () => {
    const h = handoverFixture()
    const html = handoverHtml(h)
    const report = visible(html)
    for (const value of ['New-Object Net.WebClient', 'Invoke-Expression $payload', 'Content excerpt', 'SHA256', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', '2026-10-23 22:14:02 UTC', 'LAB\\analyst', '/mnt/evidence/WS-042/Users/analyst', 'SUSP_PowerShell_Download_Execute', 'T1059.001', 'THOR demo rules', 'Offset 42', '1842', '-WindowStyle Hidden', 'The log line was cut off', 'extracted from archive', 'correlate the download URL', '11.0.0-demo', '2026/10/24-080000', 'password protected', 'Excluded paths', '200MB']) expect(report).toContain(value)
    expect(report).toContain('href="#finding-1"')
    expect(report).toContain('href="#finding-3"')
    expect(report).toContain('3 selected findings')
    expect(html.match(/<details /g)).toHaveLength(4)
    expect(html).not.toContain('<details open')
  })

  it('prints all recorded matches and excerpts without the UI preview limits', () => {
    const h = handoverFixture()
    const record = h.findings[0].record as any
    const longMatch = 'x'.repeat(600) + 'END_OF_MATCH'
    const longContent = 'line\n'.repeat(600) + 'END_OF_CONTENT'
    record.reasons[0].matched = Array.from({ length: 7 }, (_, i) => ({ field: '/content', offset: i, data: { encoding: 'plain', data: `${longMatch}_${i}` } }))
    record.subject.content.elements = [{ data: { data: longContent, encoding: 'plain' } }, { data: { data: 'SECOND_CONTENT_ELEMENT', encoding: 'plain' } }]
    record.subject.entry = { EventID: 4688, CommandLine: 'VISIBLE_EVENT_ENTRY' }
    record.reasons[0].matched[0].context = { data: 'SURROUNDING_CONTEXT', encoding: 'plain' }
    record.subject.first_bytes = { ascii: 'MZ\u0000FIRST_BYTES', hex: '4d5a00' }
    const report = visible(handoverHtml(h))
    expect(report).toContain(longMatch + '_6')
    expect(report).toContain(longContent)
    expect(report).toContain('SECOND_CONTENT_ELEMENT')
    expect(report).toContain('VISIBLE_EVENT_ENTRY')
    expect(report).toContain('FIRST_BYTES')
    expect(report).toContain(`MZ${String.fromCharCode(0x27e8)}NUL${String.fromCharCode(0x27e9)}FIRST_BYTES`) // a control character is shown as its mark
    expect(report).toContain('4d5a00')
    expect(report).toContain('SURROUNDING_CONTEXT')
    // The application panel keeps its existing, bounded previews.
    expect(buildReasons(record, { offset: 0, limit: 1 }).items[0].matched).toHaveLength(5)
    expect(buildReasons(record, { offset: 0, limit: 1 }).items[0].matched[0].data).toHaveLength(401)
  })

  it('escapes evidence and preserves original records in optional JSON references', () => {
    const h = handoverFixture()
    const record = h.findings[0].record as any
    record.reasons[0].matched[0].data.data = '</pre><img src=x onerror=alert(1)>'
    record.reasons[0].signature.reference = ['javascript:alert(1)']
    record.subject.entry = '<script>alert(1)</script>'
    h.findings[0].note!.text = '<svg onload=alert(1)> & analyst note'
    const before = JSON.stringify(h)
    const html = handoverHtml(h)
    expect(html).not.toMatch(/<(?:img|script|svg)\b|href="javascript:/i)
    expect(visible(html)).toContain('&lt;/pre&gt;&lt;img src=x onerror=alert(1)&gt;')
    expect(visible(html)).toContain('&lt;svg onload=alert(1)&gt; &amp; analyst note')
    expect(JSON.stringify(h)).toBe(before)
    const raws = [...html.matchAll(/<details\b[^>]*>[\s\S]*?<pre>([\s\S]*?)<\/pre><\/details>/g)]
    const unescape = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, entity: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[entity]!)
    expect(JSON.parse(unescape(raws[0][1]))).toEqual(record)
    expect(JSON.parse(unescape(raws[3][1]))).toEqual(h.scan)
  })

  it('handles sparse records and does not describe an active scan as complete', () => {
    const h = handoverFixture()
    h.findings = [{ ...h.findings[2], record: null }]
    h.scan.state = 'Running'
    h.issues = []
    const report = visible(handoverHtml(h))
    expect(report).toContain('Results may be incomplete')
    expect(report).toContain('No detection reasons recorded')
    expect(report).not.toMatch(/undefined|\[object Object\]/)
    expect(report).toContain('1 selected finding')
  })
})

it('exports selected complete records and persisted notes without changing THOR logs; escapes active content', async () => {
  const { dir, settings, scan } = fixture()
  const original = fs.readFileSync(scan.jsonPath, 'utf8')
  try {
    const mgr = new RunManager(() => settings)
    await mgr.restore([dir])
    await expect(mgr.handover('case')).rejects.toThrow(/Mark the findings/)
    mgr.setRelevant('case', 1, true)
    const note = mgr.note('case', 1)
    mgr.setNote('case', 1, note.key, '<img src=x onerror=alert(1)>\nAnalyst assessment')
    expect(() => mgr.setNote('case', 0, note.key, 'wrong record')).toThrow(/finding changed/)
    const handover = await mgr.handover('case')
    expect(handover.findings).toHaveLength(1)
    expect(handover.findings[0].record).toMatchObject({ subject: { hashes: { sha256: 'a'.repeat(64) } }, reasons: [{ signature: { rule_name: 'RULE_2' }, matched: [{ data: { data: 'full match' } }] }] })
    expect(handover.scan.config.excludePaths).toEqual(['excluded'])
    expect(handover.issues[0].message).toBe('Skipped by user')
    const html = handoverHtml(handover)
    expect(html).toContain('&lt;img src=x')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img ')
    expect(html).toContain('Results may be incomplete')
    const again = new RunManager(() => settings)
    await again.restore([dir])
    expect(again.note('case', 1).note?.text).toContain('Analyst assessment')
    expect(fs.readFileSync(scan.jsonPath, 'utf8')).toBe(original)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
