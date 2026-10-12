import { describe, expect, it } from 'vitest'
import { applyProgress, parseProgress, stackEntries } from '../src/main/progress'
import { elementName, snapshotFromProgress, snapshotFromStatus } from '../src/main/workers'
import type { CommandStatus } from '../src/main/command/proto'
import { currentLevel, describeWorker, HANGING_AFTER_MS, longestRunning, paceOf, SLOW_AFTER_MS, sortWorkers, toLevels } from '../src/shared/workers'
import type { ProgressInfo, WorkerSnapshot } from '../src/shared/types'

const T0 = 1791821031 // seconds
const at = (s: number) => new Date((T0 + s) * 1000).toISOString()

describe('reading a worker\'s stack from the progress file', () => {
  it('turns "element", "element (step)" lines into levels, with the step on the level it belongs to', () => {
    const lines = [
      { Element: '/ev/a.json.gz', Start: T0 },
      { Element: '/ev/a.json.gz (parse GZIP archive)', Start: T0 },
      { Element: '/ev/a.json.gz/a.json', Start: T0 + 1 },
      { Element: '/ev/a.json.gz/a.json (scan with file YARA rules)', Start: T0 + 1 }
    ]
    const levels = toLevels(stackEntries(lines, at(5)))
    expect(levels).toEqual([
      { element: '/ev/a.json.gz', startedAt: at(0), action: 'parse GZIP archive' },
      { element: '/ev/a.json.gz/a.json', startedAt: at(1), action: 'scan with file YARA rules' }
    ])
  })

  it('does not mistake a name that ends in parentheses for a step, and drops object ids', () => {
    const lines = [
      { Element: '/ev/report (1)', Start: T0 },
      { Element: '/ev/report (1)/log.txt', Start: T0 },
      { Element: '/ev/report (1)/log.txt (id 62353733626164332d336139312d34313437)', Start: T0 },
      { Element: 'log line (id 34623861613036342d303832362d343432352d383332652d393661313038376539383066)', Start: T0 + 2 }
    ]
    const levels = toLevels(stackEntries(lines, at(5)))
    expect(levels.map((l) => l.element)).toEqual(['/ev/report (1)', '/ev/report (1)/log.txt', 'log line'])
    expect(levels.every((l) => l.action === undefined)).toBe(true)
  })

  it('falls back to the time of the record when a line has no start, and ignores lines without an element', () => {
    const l = stackEntries([{ Element: '/e/x' }, { Start: 5 }, { Element: '' }], at(9))
    expect(l).toEqual([{ element: '/e/x', startedAt: at(9) }])
  })

  it('parses a whole record: levels per worker, and the element that has been in progress longest', () => {
    const d = parseProgress({
      CurrentModuleName: 'Filescan',
      WorkerTasks: [
        { Element: '/ev/new.zip', Start: T0 + 100, StackTrace: [{ Element: '/ev/new.zip', Start: T0 + 100 }] },
        {
          Element: '/ev/big.zip',
          Start: T0,
          StackTrace: [
            { Element: '/ev/big.zip', Start: T0 },
            { Element: '/ev/big.zip (parse ZIP archive)', Start: T0 },
            { Element: '/ev/big.zip/stuck.bin', Start: T0 + 10 }
          ]
        },
        { Element: '/ev/plain.exe', Start: T0 + 50 } // no stack at all
      ]
    })!
    expect(d.workers.map((w) => w.levels.length)).toEqual([1, 2, 1])
    expect(d.workers[2].levels[0].element).toBe('/ev/plain.exe')
    expect(d.workers[1].levels[0].action).toBe('parse ZIP archive') // the step belongs to the archive
    expect(d.workers[1].action).toBe('parse ZIP archive') // the entry inside has none yet, so the worker is described by its container
    const info: ProgressInfo = { stale: true }
    applyProgress(info, d)
    // the entry inside the archive started at +10 s; that is older than the others, so that is what a stuck scan would show
    expect(info.longest).toEqual({ element: '/ev/big.zip/stuck.bin', startedAt: at(10) })
    // and the outer element is not what counts: the archive itself started long before, but its current entry is what is slow
    expect(info.activity).toBe('/ev/big.zip')
  })
})

describe('what a worker is on', () => {
  const w = (...levels: [string, number, Partial<WorkerSnapshot['levels'][0]>?][]): WorkerSnapshot => ({ levels: levels.map(([element, s, extra]) => ({ element, startedAt: at(s), ...extra })) })

  it('names a file by its path, and a thing without a path by what it is and where it is', () => {
    expect(describeWorker(w(['/ev/a.zip', 0], ['/ev/a.zip/b.bin', 1, { unpackedFrom: ['ZIP'] }]))).toEqual({ title: '/ev/a.zip/b.bin', context: 'Unpacked from ZIP' })
    expect(describeWorker(w(['C:\\ev\\x.log', 0], ['log line', 3]))).toEqual({ title: 'Log line', context: 'In C:\\ev\\x.log' })
    expect(describeWorker(w(['/ev/plain', 0]))).toEqual({ title: '/ev/plain', context: undefined })
    expect(describeWorker({ levels: [] }).title).toBe('–')
  })

  it('orders workers with the longest-running element first and keeps the order stable', () => {
    const a = w(['/a', 100])
    const b = w(['/b', 5])
    const c = w(['/c', 5])
    expect(sortWorkers([a, c, b]).map((x) => currentLevel(x)!.element)).toEqual(['/b', '/c', '/a'])
    expect(longestRunning([a, b])).toEqual({ element: '/b', startedAt: at(5) })
    expect(longestRunning([])).toBeUndefined()
  })

  it('calls an element slow after 5 minutes and possibly hanging after 15', () => {
    const start = new Date(2026, 9, 12, 12, 0, 0).toISOString()
    const t = Date.parse(start)
    expect(paceOf(start, t + SLOW_AFTER_MS - 1)).toBe('normal')
    expect(paceOf(start, t + SLOW_AFTER_MS)).toBe('slow')
    expect(paceOf(start, t + HANGING_AFTER_MS - 1)).toBe('slow')
    expect(paceOf(start, t + HANGING_AFTER_MS)).toBe('hanging')
    expect(paceOf(undefined, t)).toBe('normal')
    expect(paceOf('not a date', t)).toBe('normal')
    expect(HANGING_AFTER_MS).toBe(15 * 60_000)
    expect(SLOW_AFTER_MS).toBe(5 * 60_000)
  })
})

describe('what THOR\'s command channel reports', () => {
  // Shape and values of a real Status answer (THOR 11.0.0-dev.260609, a .json.gz with its .json): every element appears twice,
  // as the element and as the step on it.
  const file = (p: string, extra: object = {}) => ({ type: 'file', path: p, exists: 'yes', ...extra })
  const task = (id: string, start: number, element: unknown, canceled = false) => ({ id, start: T0 + start, element, canceled })
  const status: CommandStatus = {
    modules: ['Filescan'],
    currentModule: 'Filescan',
    moduleStart: T0,
    moduleProgress: 0.1,
    recentCpuWait: 0,
    workerTasks: [
      [
        task('id-a0', 1, file('/ev/b.json.gz', { magic_header: 'GZIP' })),
        task('id-a1', 1, file('/ev/b.json.gz', { magic_header: 'GZIP' })),
        task('id-a2', 2, file('/ev/b.json.gz/b.json', { size: 152924453, unpack_source: ['GZIP'] })),
        task('id-a3', 2, file('/ev/b.json.gz/b.json', { size: 152924453, unpack_source: ['GZIP'] }))
      ],
      [task('id-b0', 0, file('/ev/old.zip')), task('id-b1', 0, file('/ev/old.zip'), true)],
      []
    ]
  }

  it('groups the doubled lines into levels, keeps the id that skips a level, and lists the oldest work first', () => {
    const snap = snapshotFromStatus(status)
    expect(snap.source).toBe('command')
    expect(snap.canSkip).toBe(true)
    expect(snap.workers).toHaveLength(2) // the empty stack is a worker with nothing to do
    expect(snap.workers[0].levels.map((l) => [l.element, l.taskId])).toEqual([['/ev/old.zip', 'id-b0']]) // started first
    const nested = snap.workers[1].levels
    expect(nested.map((l) => [l.element, l.taskId])).toEqual([
      ['/ev/b.json.gz', 'id-a0'],
      ['/ev/b.json.gz/b.json', 'id-a2']
    ])
    expect(nested[1]).toMatchObject({ kind: 'file', size: 152924453, unpackedFrom: ['GZIP'], startedAt: at(2) })
    // THOR flags the task of /ev/old.zip as cancelled, but nobody asked for that (it also does so for tasks that merely finish), so it
    // is not shown as being skipped. Only what this application requested is.
    expect(snap.workers[0].levels[0].skipping).toBeUndefined()
    const asked = snapshotFromStatus(status, undefined, new Set(['id-a0']))
    expect(asked.workers[1].levels.map((l) => l.skipping)).toEqual([true, true]) // the archive, and so the entry inside it
    const entry = snapshotFromStatus(status, undefined, new Set(['id-a2']))
    expect(entry.workers[1].levels.map((l) => l.skipping)).toEqual([undefined, true]) // only the entry
  })

  it('takes the step a worker is on from the progress file, when that has the same worker', () => {
    const detail = parseProgress({
      CurrentModuleName: 'Filescan',
      WorkerTasks: [{ Element: '/ev/b.json.gz', Start: T0 + 1, StackTrace: [{ Element: '/ev/b.json.gz', Start: T0 + 1 }, { Element: '/ev/b.json.gz (parse GZIP archive)', Start: T0 + 1 }, { Element: '/ev/b.json.gz/b.json', Start: T0 + 2 }, { Element: '/ev/b.json.gz/b.json (scan with file YARA rules)', Start: T0 + 2 }] }]
    })!
    const snap = snapshotFromStatus(status, detail)
    const nested = snap.workers[1].levels
    expect(nested[nested.length - 1].action).toBe('scan with file YARA rules')
  })

  it('names elements the way THOR describes them and never fails on odd ones', () => {
    expect(elementName({ type: 'file', path: '/a/b' })).toBe('/a/b')
    expect(elementName({ type: 'log line', name: 'x' })).toBe('x')
    expect(elementName({ type: 'registry key' })).toBe('registry key')
    expect(elementName('plain')).toBe('plain')
    expect(elementName(undefined)).toBe('unknown element')
    expect(elementName({})).toBe('unknown element')
  })

  it('falls back to the progress file, read only, and says why', () => {
    expect(snapshotFromProgress(undefined, 'no file')).toBeUndefined()
    const detail = parseProgress({ CurrentModuleName: 'Filescan', WorkerTasks: [{ Element: '/ev/a', Start: T0 }] })!
    const snap = snapshotFromProgress(detail, 'THOR has not connected yet')!
    expect(snap).toMatchObject({ source: 'progress', canSkip: false, reason: 'THOR has not connected yet' })
    expect(snap.workers[0].levels[0].taskId).toBeUndefined() // no ids in that file, so nothing can be skipped
  })
})
