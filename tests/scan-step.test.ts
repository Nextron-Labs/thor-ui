import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { applyProgress, parseProgress } from '../src/main/progress'
import { barPercent, scanStep } from '../src/renderer/lib/progress'
import { matchesFilter } from '../src/renderer/lib/runs'
import type { ProgressInfo, RunState, RunSummary } from '../src/shared/types'

// Real records of THOR's own work at the start of a scan (11.0.0-dev.261013, lab mode): Initializing, then Filescan at 0 of 61,510 while
// the walk queues files and the workers gather information on them, then the counter moving.
const ownWork = fs
  .readFileSync(path.join(__dirname, 'fixtures/thor-progress-own-work.txt'), 'utf8')
  .split(/\r?\n\r?\n/)
  .filter((d) => d.trim())
  .map((d) => JSON.parse(d))

// The record THOR writes while it counts (the dry run before the walk): Filescan without a total, one task. Shaped like the records of a
// 282,948-file scan with THOR 11.0.0-rc.3; the path is made up.
const counting = {
  CurrentModuleIndex: 1,
  TotalModuleCount: 1,
  CurrentModuleName: 'Filescan',
  ModuleStart: 1792662309,
  ModuleProgressTotal: 0,
  ModuleProgressCurrent: 0,
  WorkerTasks: [{ Element: 'Enumerating files under /ev', Start: 1792662309, StackTrace: [{ Element: 'Enumerating files under /ev', Start: 1792662309 }] }],
  RecentCpuWaitPercentage: 0
}

const progressOf = (...records: object[]) => {
  const p: ProgressInfo = { stale: true }
  for (const r of records) applyProgress(p, parseProgress(r)!)
  return p
}
const run = (state: RunState, progress: ProgressInfo, progressFile: string | undefined = '/out/progress.jsonl') => ({ state, progress, progressFile })

describe('what a scan is doing before its first file is done', () => {
  it('names each step from what THOR reports, in the order THOR goes through them', () => {
    expect(scanStep(run('Starting', { stale: true }))?.label).toBe('Starting THOR')
    // THOR runs, and has not written its first progress record yet.
    expect(scanStep(run('Running', { stale: true }))?.label).toBe('Starting THOR')
    expect(scanStep(run('Running', progressOf(ownWork[0])))).toMatchObject({ step: 'signatures', label: 'Loading signatures' })
    expect(scanStep(run('Running', progressOf(ownWork[0], counting)))).toMatchObject({ step: 'counting', label: 'Counting files' })
    expect(scanStep(run('Running', progressOf(ownWork[0], counting, ownWork[1], ownWork[2])))).toMatchObject({ step: 'gathering', label: 'Gathering file information', short: 'Gathering file info' })
    expect(scanStep(run('Running', progressOf(...ownWork)))).toMatchObject({ step: 'scanning', label: 'Scanning' })
    expect(scanStep(run('Finalizing', progressOf(...ownWork)))?.label).toBe('Finalizing results')
    expect(scanStep(run('Cancelling', progressOf(...ownWork)))?.label).toBe('Stopping')
    expect(scanStep(run('Completed', progressOf(...ownWork)))).toBeUndefined()
  })

  it('says why the counter stays at nothing while it counts and gathers', () => {
    expect(scanStep(run('Running', progressOf(counting)))?.note).toMatch(/progress bar starts once THOR has the total/)
    expect(scanStep(run('Running', progressOf(ownWork[2])))?.note).toMatch(/first batch/)
  })

  it('keeps the bar moving until a file is done, then fills it', () => {
    expect(barPercent(run('Running', progressOf(counting)))).toBeUndefined()
    const gathering = progressOf(ownWork[2])
    expect(gathering.total).toBe(61510)
    expect(barPercent(run('Running', gathering))).toBeUndefined()
    const scanning = progressOf(ownWork[3])
    expect(barPercent(run('Running', scanning))).toBeCloseTo((295 / 61510) * 100, 5)
    // The last report stays on the bar while THOR stops or finishes.
    expect(barPercent(run('Cancelling', scanning))).toBeCloseTo((295 / 61510) * 100, 5)
  })

  it('a THOR build without the progress stream is scanning from the start', () => {
    expect(scanStep({ state: 'Running', progress: { stale: true }, progressFile: undefined })?.label).toBe('Scanning')
  })

  it('other modules keep their own counter: only the file scan counts and gathers first', () => {
    const p = progressOf({ CurrentModuleName: 'ProcessCheck', CurrentModuleIndex: 1, TotalModuleCount: 3, ModuleProgressTotal: 0, ModuleProgressCurrent: 0, WorkerTasks: [] })
    expect(scanStep(run('Running', p))?.label).toBe('Scanning')
  })
})

describe('archived scans', () => {
  const r = (state: RunState, archivedAt?: string) => ({ state, archivedAt }) as RunSummary
  it('are listed only under Archived', () => {
    const archived = r('Completed', '2026-10-23T10:00:00Z')
    expect(matchesFilter(archived, 'archived')).toBe(true)
    for (const f of ['all', 'completed', 'stopped', 'running', 'queued'] as const) expect(matchesFilter(archived, f)).toBe(false)
    expect(matchesFilter(r('Completed'), 'all')).toBe(true)
    expect(matchesFilter(r('Completed'), 'archived')).toBe(false)
  })
})
