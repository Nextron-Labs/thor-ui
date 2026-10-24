import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NotesStore } from '../src/main/notes'
import { handoverHtml } from '../src/main/handover'
import { RunManager } from '../src/main/runner'
import type { RunSummary, Settings } from '../src/shared/types'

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
  it('persists notes atomically, detects stale edits, removes notes, and refuses to overwrite unreadable data', () => {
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
      fs.writeFileSync(file, 'broken original')
      expect(() => new NotesStore(file).set('key', 'replacement')).toThrow(/preserved/)
      expect(fs.readFileSync(file, 'utf8')).toBe('broken original')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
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
