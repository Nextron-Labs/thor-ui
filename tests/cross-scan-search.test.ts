import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import { hrefFor, parseRoute } from '../src/renderer/lib/router'
import type { RunSummary, Settings } from '../src/shared/types'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

async function fixture(count = 3) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cross-search-'))
  dirs.push(base)
  const settings: Settings = { thorDir: '', resultsDir: base, threadBudget: 1, maxConcurrent: 1, auditTrail: false }
  for (const id of ['old', 'new']) {
    const dir = path.join(base, id)
    fs.mkdirSync(dir)
    const scan: RunSummary = { config: { id, sourceHostname: 'same-host', evidenceLabel: 'same-host', roots: [{ path: '/evidence' }], targetOs: 'auto', threads: 1, mappings: [], excludePaths: [], auditTrail: false, outputDir: dir, createdAt: id === 'old' ? '2026-10-01T00:00:00Z' : '2026-10-02T00:00:00Z' }, state: 'Completed', partial: false, counts: { Alert: 0, Warning: 0, Notice: 0 }, issueCount: 0, issueErrors: 0, infoAssessments: 0, progress: { stale: true }, jsonPath: path.join(dir, 'thor.jsonl') }
    const rows = Array.from({ length: count }, (_, i) => ({ type: 'THOR assessment', meta: { level: i % 2 ? 'Warning' : 'Alert', module: 'Filescan' }, subject: { type: 'file', path: `/evidence/${id}/payload-${i}.exe`, hashes: { sha256: 'feedface' + 'a'.repeat(56) } }, score: 90, message: 'Suspicious payload found', reasons: [{ summary: 'First reason', signature: { rule_name: 'FIRST_RULE' } }, { summary: 'Second reason', signature: { rule_name: 'SECOND_RULE' } }] }))
    fs.writeFileSync(scan.jsonPath, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(scan))
  }
  const mgr = new RunManager(() => settings)
  await mgr.restore(['old', 'new'].map(id => path.join(base, id)))
  return mgr
}

describe('cross-scan search', () => {
  it('matches all reasons, paths and hashes with case-insensitive AND terms and stable scan identity', async () => {
    const mgr = await fixture()
    const result = await mgr.search({ text: 'SECOND_RULE PAYLOAD', severity: 'Alert' })
    expect(result.matched).toBe(4)
    expect(result.scansSearched).toBe(2)
    expect(result.rows.map(r => r.runId)).toEqual(['new', 'new', 'old', 'old'])
    expect((await mgr.search({ text: 'feedface', runIds: ['old'] })).matched).toBe(3)
    expect((await mgr.search({ text: 'feedfac' })).matched).toBe(0)
    expect((await mgr.search({ text: '/evidence/new/payload-1' })).matched).toBe(1)
    const hit = result.rows[0]
    expect((await mgr.finding(hit.runId, hit.finding.seq))?.recordKey).toBe(hit.key)
  })

  it('honors archive scope and triage visibility while keeping relevant findings visible', async () => {
    const mgr = await fixture()
    mgr.archive('old', true)
    expect((await mgr.search({ text: 'payload' })).matched).toBe(3)
    expect((await mgr.search({ text: 'payload', includeArchived: true })).rows.filter(r => r.archived)).toHaveLength(3)
    mgr.addFilter('new', 'payload')
    expect((await mgr.search({ text: 'payload' })).rows.every(r => r.hidden)).toBe(true)
    expect((await mgr.search({ text: 'payload', includeHidden: false })).matched).toBe(0)
    mgr.setRelevant('new', 1, true)
    const result = await mgr.search({ text: 'payload', includeHidden: false })
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0].finding.relevant).toBeTruthy()
    expect(result.rows[0].hidden).toBe(false)
  })

  it('bounds returned rows, cancels superseded searches and rejects stale triage snapshots', async () => {
    const mgr = await fixture(2600)
    const result = await mgr.search({ text: 'payload' })
    expect(result.matched).toBe(5200)
    expect(result.rows).toHaveLength(5000)
    expect(result.truncated).toBe(true)
    const first = expect(mgr.search({ text: 'payload' })).rejects.toThrow(/superseded/)
    const second = mgr.search({ text: 'payload-2599' })
    await first
    expect((await second).matched).toBe(2)
    const changing = expect(mgr.search({ text: 'payload' })).rejects.toThrow(/changed/)
    mgr.addFilter('new', 'payload')
    await changing
    await expect(mgr.search({ text: 'a' })).rejects.toThrow(/2 and 512/)
    await expect(mgr.search({ text: 'payload', runIds: [] })).rejects.toThrow(/Select/)
  })
})

it('round-trips finding links and handles malformed routes without breaking navigation', () => {
  const route = { name: 'run', id: 'scan/id', tab: 'findings', finding: 42, findingKey: 'record-key' } as const
  expect(parseRoute(hrefFor(route))).toEqual(route)
  expect(parseRoute('#/search')).toEqual({ name: 'search' })
  expect(parseRoute('#/settings')).toEqual({ name: 'settings' })
  expect(parseRoute('#/scans/%ZZ')).toEqual({ name: 'scans' })
  expect(parseRoute('#/scans/id?finding=-1')).toEqual({ name: 'run', id: 'id', tab: 'findings' })
  expect(parseRoute('#/scans/id/activity')).toEqual({ name: 'run', id: 'id', tab: 'activity' })
})
