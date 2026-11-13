import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildArgs } from '../src/main/args'
import { applyProgress, markStale, parseProgress, ProgressReader } from '../src/main/progress'
import type { ProgressInfo, RunConfig } from '../src/shared/types'
import { tempDir } from './helpers/temp'

// Real records captured from THOR 11.0.0-dev.260609 (--progress-output), paths sanitised.
const sample = fs
  .readFileSync(path.join(__dirname, 'fixtures/thor-progress-sample.txt'), 'utf8')
  .split(/\r?\n\r?\n/) // THOR separates records by a blank line; a Windows checkout may have turned the file's line endings into CRLF
  .filter((d) => d.trim())
  .map((d) => JSON.parse(d))

describe('THOR progress records', () => {
  it('start-up is indeterminate: no total, no percentage', () => {
    const init = sample.find((o) => o.CurrentModuleName === 'Initializing')
    const info: ProgressInfo = { stale: true }
    applyProgress(info, parseProgress(init)!)
    expect(info).toMatchObject({ reporting: true, stale: false, phase: 'Initializing' })
    expect(info.percent).toBeUndefined()
    expect(info.total).toBeUndefined()
  })

  it('Filescan reports files done of files found, scoped to the module', () => {
    const info: ProgressInfo = { stale: true }
    const last = sample.filter((o) => o.CurrentModuleName === 'Filescan').at(-1)
    applyProgress(info, parseProgress(last)!)
    expect(info).toMatchObject({ phase: 'Filescan', completed: 80, total: 115, scope: 'module', unit: 'files', moduleIndex: 1, moduleCount: 1 })
    expect(info.percent).toBeCloseTo((80 / 115) * 100, 5)
  })

  it('names the longest-running file and the action on nested archive entries', () => {
    const rec = sample.filter((o) => o.CurrentModuleName === 'Filescan').reduce((a, b) => (Math.max(0, ...b.WorkerTasks.map((w: any) => w.StackTrace.length)) > Math.max(0, ...a.WorkerTasks.map((w: any) => w.StackTrace.length)) ? b : a))
    const d = parseProgress(rec)!
    const deepest = d.workers.reduce((a, b) => (b.stack.length > a.stack.length ? b : a))
    expect(deepest.stack.length).toBeGreaterThan(1)
    expect(deepest.action).toBeTruthy() // e.g. "parse GZIP archive"
    const info: ProgressInfo = { stale: true }
    applyProgress(info, d)
    const oldest = [...d.workers].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))[0]
    expect(info.activity).toBe(oldest.element)
  })

  it('does not show object ids as the action', () => {
    const d = parseProgress({
      CurrentModuleName: 'Filescan',
      WorkerTasks: [{ Element: '/e/a.gz', Start: 1791816456, StackTrace: [{ Element: '/e/a.gz' }, { Element: '/e/a.gz (parse GZIP archive)' }, { Element: '/e/a.json (id 62353733626164332d336139312d34313437)' }] }]
    })!
    expect(d.workers[0].action).toBe('parse GZIP archive')
    expect(parseProgress({ CurrentModuleName: 'F', WorkerTasks: [{ Element: '/e/b', StackTrace: [{ Element: '/e/b (id 62353733626164332d336139312d34313437)' }] }] })!.workers[0].action).toBeUndefined()
  })

  it('never reports more than 100% and tolerates missing or unknown fields', () => {
    const d = parseProgress({ CurrentModuleName: 'Filescan', ModuleProgressCurrent: 120, ModuleProgressTotal: 100, Future: { x: 1 } })!
    const info: ProgressInfo = { stale: true }
    applyProgress(info, d)
    expect(info.completed).toBe(100)
    expect(info.percent).toBe(100)
    expect(parseProgress({})).toBeUndefined()
    expect(parseProgress(null)).toBeUndefined()
    expect(parseProgress({ CurrentModuleName: 5 })).toBeUndefined()
    expect(parseProgress({ CurrentModuleName: 'X', WorkerTasks: [{ nope: 1 }, null, 'x'] })!.workers).toEqual([])
  })

  it('a missing update makes progress stale, a new one makes it live again; this says nothing about the process', () => {
    const info: ProgressInfo = { stale: true }
    applyProgress(info, parseProgress(sample.at(-1))!)
    const t = Date.parse(info.lastUpdate!)
    expect(markStale(info, t + 5_000)).toBe(false)
    expect(info.stale).toBe(false)
    expect(markStale(info, t + 20_000)).toBe(true)
    expect(info.stale).toBe(true)
    expect(markStale(info, t + 40_000)).toBe(false) // already stale: no second change
    applyProgress(info, parseProgress(sample.at(-1))!)
    expect(info.stale).toBe(false)
  })
})

describe('ProgressReader', () => {
  it('follows a file that THOR appends to: delayed creation, partial record, garbage, blank separator lines', async () => {
    const file = path.join(tempDir('progress-'), 'progress.jsonl')
    const seen: number[] = []
    const r = new ProgressReader(file, (d) => seen.push(d.completed))
    await r.poll() // file does not exist yet
    expect(r.detail).toBeUndefined()
    const rec = (n: number) => JSON.stringify({ CurrentModuleIndex: 1, TotalModuleCount: 1, CurrentModuleName: 'Filescan', ModuleProgressTotal: 100, ModuleProgressCurrent: n, WorkerTasks: [] })
    fs.writeFileSync(file, rec(1) + '\n\n' + rec(2).slice(0, 30)) // second record only half written
    await r.poll()
    expect(seen).toEqual([1])
    fs.appendFileSync(file, rec(2).slice(30) + '\n\nthis is not json\n\n' + rec(3) + '\n\n')
    await r.poll()
    expect(seen).toEqual([1, 2, 3])
    expect(r.malformed).toBe(1) // counted, never fatal
    expect(r.detail!.completed).toBe(3)
  })
})

describe('arguments', () => {
  const cfg: RunConfig = { id: 'abc', evidenceLabel: 'x', sourceHostname: 'H', roots: [{ path: '/e' }], mappings: [], targetOs: 'auto', threads: 2, excludePaths: [], auditTrail: false, outputDir: '/o', createdAt: '' }
  it('adds the progress flag only when asked to', () => {
    expect(buildArgs(cfg)).not.toContain('--progress-output')
    const a = buildArgs(cfg, { progressOutput: path.join('/o', 'progress.jsonl') })
    expect(a[a.indexOf('--progress-output') + 1]).toBe(path.join('/o', 'progress.jsonl'))
  })
})

describe('the lines of a worker\'s stack', () => {
  it('are kept as THOR wrote them, in order and with their start, whatever they say, so tasks can be matched to the ones the command channel lists', () => {
    const at = new Date('2026-10-14T12:00:09.000Z')
    const d = parseProgress(
      {
        CurrentModuleName: 'Filescan',
        WorkerTasks: [
          { Element: 'Walking files under /ev', Start: 1791987476, StackTrace: [{ Element: 'Walking files under /ev', Start: 1791987476 }, { Element: '/ev/a', Start: 1791987477 }, { Element: '' }, { Start: 5 }] },
          { Element: '/ev/x', Start: 1791987478 } // no stack at all: nothing to match against
        ]
      },
      at
    )!
    expect(d.workers[0].lines).toEqual([
      { text: 'Walking files under /ev', startedAt: new Date(1791987476 * 1000).toISOString() },
      { text: '/ev/a', startedAt: new Date(1791987477 * 1000).toISOString() },
      { text: '', startedAt: at.toISOString() }, // a line without a start takes the time of the record
      { text: '', startedAt: new Date(5 * 1000).toISOString() }
    ])
    expect(d.workers[1].lines).toEqual([])
  })
})
