import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyProgress, parseProgress, stackEntries } from '../src/main/progress'
import { commonText, elementName, kindOf, snapshotFromProgress, snapshotFromStatus } from '../src/main/workers'
import type { CommandStatus } from '../src/main/command/proto'
import { currentLevel, describeWorker, HANGING_AFTER_MS, INTERNAL_TASK, isDirectoryWalk, longestRunning, paceOf, skipTarget, SLOW_AFTER_MS, sortWorkers, toLevels, UNNAMED_ELEMENT } from '../src/shared/workers'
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
    // an element THOR sends without a path, a name or a type is still an element; a task with no element at all is THOR's own work
    expect(elementName({})).toBe(UNNAMED_ELEMENT)
    expect(elementName(undefined)).toBeUndefined()
    expect(elementName(null)).toBeUndefined()
    expect(elementName('')).toBeUndefined()
  })

  it('falls back to the progress file, read only, and says why', () => {
    expect(snapshotFromProgress(undefined, 'no file')).toBeUndefined()
    const detail = parseProgress({ CurrentModuleName: 'Filescan', WorkerTasks: [{ Element: '/ev/a', Start: T0 }] })!
    const snap = snapshotFromProgress(detail, 'THOR has not connected yet')!
    expect(snap).toMatchObject({ source: 'progress', canSkip: false, reason: 'THOR has not connected yet' })
    expect(snap.workers[0].levels[0].taskId).toBeUndefined() // no ids in that file, so nothing can be skipped
  })
})

describe('tasks that have no element: THOR\'s own work', () => {
  // Measured with THOR 11.0.0-dev.261013 (lab mode, 171,000 files, 6 threads): in the first seconds of the Filescan module one thread
  // walks the directory tree (a task for the walk and one for every directory it is in) and the others each collect information on a
  // file. None of these has an element, so the command channel sends `null`; the progress file writes them as text.
  const file = (p: string, extra: object = {}) => ({ type: 'file', path: p, exists: 'yes', ...extra })
  const task = (id: string, start: number, element: unknown) => ({ id, start: T0 + start, element, canceled: false })
  const status: CommandStatus = {
    modules: ['Filescan'],
    currentModule: 'Filescan',
    moduleStart: T0,
    moduleProgress: 0,
    recentCpuWait: 0,
    workerTasks: [
      [task('w0', 0, null), task('w1', 0, null), task('w2', 1, null), task('w3', 1, null)], // the walk
      [task('g0', 5, null)], // two threads collecting information at the same moment ...
      [task('g1', 5, null)],
      [task('z0', 4, file('/ev/a.zip')), task('z1', 4, file('/ev/a.zip')), task('z2', 5, null)], // opening an archive
      [task('f0', 5, file('/ev/c.exe')), task('f1', 5, file('/ev/c.exe'))] // ... and one on a file, which started in the same second
    ]
  }
  const detail = () =>
    parseProgress({
      CurrentModuleName: 'Filescan',
      WorkerTasks: [
        { Element: 'Walking files under /ev', Start: T0, StackTrace: [{ Element: 'Walking files under /ev', Start: T0 }, { Element: '/ev', Start: T0 }, { Element: '/ev/Windows', Start: T0 + 1 }, { Element: '/ev/Windows/System32', Start: T0 + 1 }] },
        { Element: 'gathering information on /ev/a.exe', Start: T0 + 5, StackTrace: [{ Element: 'gathering information on /ev/a.exe', Start: T0 + 5 }] },
        { Element: 'gathering information on /ev/b.exe', Start: T0 + 5, StackTrace: [{ Element: 'gathering information on /ev/b.exe', Start: T0 + 5 }] },
        { Element: '/ev/a.zip', Start: T0 + 4, StackTrace: [{ Element: '/ev/a.zip', Start: T0 + 4 }, { Element: '/ev/a.zip (parse ZIP archive)', Start: T0 + 4 }, { Element: 'Opening archive', Start: T0 + 5 }] },
        { Element: '/ev/c.exe', Start: T0 + 5, StackTrace: [{ Element: '/ev/c.exe', Start: T0 + 5 }, { Element: '/ev/c.exe (scan with file YARA rules)', Start: T0 + 5 }] }
      ]
    })!
  const find = (snap: ReturnType<typeof snapshotFromStatus>, id: string) => snap.workers.find((w) => w.levels.some((l) => l.taskId === id || l.element.includes(id)))!

  it('marks them as THOR\'s own, without an id to skip, and names them from the words of the progress file', () => {
    const snap = snapshotFromStatus(status, detail())
    const walk = snap.workers.find(isDirectoryWalk)!
    // the walk is one level, called what THOR calls the first of its tasks, however deep in the tree it is
    expect(walk.levels).toEqual([{ element: 'Walking files under /ev', startedAt: at(0), internal: true }])
    expect(skipTarget(walk)).toBe(-1)
    // two threads collected information in the same second: what they share, not one file's path for both
    const gathering = snap.workers.filter((w) => currentLevel(w)!.element === 'Gathering information on …')
    expect(gathering).toHaveLength(2)
    expect(gathering.every((w) => w.levels.length === 1 && w.levels[0].internal && w.levels[0].taskId === undefined)).toBe(true)
    // a step inside an element is its own level, with no id; Skip lands on the archive
    const zip = snap.workers.find((w) => w.levels[0].element === '/ev/a.zip')!
    expect(zip.levels.map((l) => [l.element, l.taskId, l.internal])).toEqual([
      ['/ev/a.zip', 'z0', undefined],
      ['Opening archive', undefined, true]
    ])
    expect(skipTarget(zip)).toBe(0)
    // a file keeps its id, and the line of its own (a file that started in the same second as the others) names nothing else
    const exe = snap.workers.find((w) => w.levels[0].element === '/ev/c.exe')!
    expect(exe.levels[0]).toMatchObject({ taskId: 'f0', action: 'scan with file YARA rules' })
    expect(skipTarget(exe)).toBe(0)
  })

  it('calls them an internal task when the progress file has nothing for them, and still offers no skip', () => {
    for (const snap of [snapshotFromStatus(status), snapshotFromStatus(status, parseProgress({ CurrentModuleName: 'Filescan', WorkerTasks: [] })), snapshotFromStatus(status, parseProgress({ CurrentModuleName: 'Filescan', WorkerTasks: [{ Element: 'x', Start: T0 + 50 }] }))]) {
      const walk = snap.workers.find((w) => w.levels[0].taskId === undefined && w.levels.length === 1 && w.levels[0].startedAt === at(0))!
      expect(walk.levels[0]).toMatchObject({ element: INTERNAL_TASK, internal: true })
      expect(skipTarget(walk)).toBe(-1)
      expect(isDirectoryWalk(walk)).toBe(true) // no name, but a stack of THOR's own tasks that goes down the directories is the walk, not a scan thread
      // a single such task is a thread collecting information, not the walk
      expect(snap.workers.filter((w) => w.levels.length === 1 && w.levels[0].internal && !isDirectoryWalk(w))).toHaveLength(2)
      expect(find(snap, 'z0').levels[1]).toMatchObject({ element: INTERNAL_TASK, internal: true })
      expect(JSON.stringify(snap)).not.toMatch(/unknown element/i)
    }
  })

  it('matches by place and start, so a line with the right text at another place or time is not used', () => {
    // the walk started one second earlier in the progress file than in the status: not the same task
    const late = parseProgress({
      CurrentModuleName: 'Filescan',
      WorkerTasks: [{ Element: 'Walking files under /ev', Start: T0 - 1, StackTrace: [{ Element: 'Walking files under /ev', Start: T0 - 1 }, { Element: '/ev', Start: T0 - 1 }] }]
    })!
    const lateSnap = snapshotFromStatus(status, late)
    expect(lateSnap.workers.find(isDirectoryWalk)!.levels[0].element).toBe(INTERNAL_TASK) // still the walk, but not named from a line of another time
    // and a stack whose upper tasks started at other times than the status says is another worker's
    const other = parseProgress({
      CurrentModuleName: 'Filescan',
      WorkerTasks: [{ Element: '/ev/a.zip', Start: T0 + 3, StackTrace: [{ Element: '/ev/a.zip', Start: T0 + 3 }, { Element: '/ev/a.zip (parse ZIP archive)', Start: T0 + 3 }, { Element: 'Opening archive', Start: T0 + 5 }] }]
    })!
    expect(snapshotFromStatus(status, other).workers.find((w) => w.levels[0].element === '/ev/a.zip')!.levels[1].element).toBe(INTERNAL_TASK)
  })

  it('shares what several texts have in common, up to the first path', () => {
    expect(commonText([])).toBeUndefined()
    expect(commonText(['Checking bulk', 'Checking bulk'])).toBe('Checking bulk')
    expect(commonText(['gathering information on /a/x', 'gathering information on /a/y'])).toBe('gathering information on …')
    expect(commonText(['EVTX chunk 3 / 40', 'EVTX chunk 4 / 40'])).toBe('EVTX chunk …')
    expect(commonText(['Walking files under /a', 'Opening archive'])).toBeUndefined()
    expect(commonText(['/a/x', '/a/y'])).toBeUndefined() // paths are never shared as a name
    expect(kindOf('gathering information on /ev/a.exe')).toBe('gathering information on …')
    expect(kindOf('Checking bulk')).toBe('Checking bulk')
    expect(kindOf('EVTX chunk 3 / 40')).toBe('EVTX chunk 3 / 40') // a lone slash is not a path
    expect(kindOf('/ev/a.exe')).toBeUndefined()
  })

  it('names several threads that started at the same moment by their kind, and only a lone thread by its file', () => {
    const gather = (n: number): CommandStatus => ({ ...status, workerTasks: Array.from({ length: n }, (_, i) => [task(`g${i}`, 5, null)]) })
    const line = (name: string) => ({ Element: `gathering information on ${name}`, Start: T0 + 5, StackTrace: [{ Element: `gathering information on ${name}`, Start: T0 + 5 }] })
    const progressOf = (...files: string[]) => parseProgress({ CurrentModuleName: 'Filescan', WorkerTasks: files.map(line) })!
    const names = (n: number, files: string[]) => snapshotFromStatus(gather(n), progressOf(...files)).workers.map((w) => w.levels[0].element)
    // one task and one line: it is that file
    expect(names(1, ['/ev/a.exe'])).toEqual(['Gathering information on /ev/a.exe'])
    // six tasks, one line: the line is one of the six files, and nobody can say which
    expect(names(6, ['/ev/a.exe'])).toEqual(Array(6).fill('Gathering information on …'))
    // as many lines as tasks: the same
    expect(names(2, ['/ev/a.exe', '/ev/b.exe'])).toEqual(Array(2).fill('Gathering information on …'))
    // no line: no name
    expect(names(2, [])).toEqual(Array(2).fill(INTERNAL_TASK))
  })

  it('describes them without calling them elements, and counts the walk apart from the scan threads', () => {
    const snap = snapshotFromStatus(status, detail())
    const walk = snap.workers.find(isDirectoryWalk)!
    expect(describeWorker(walk)).toEqual({ title: 'Walking files under /ev', context: 'Internal task, not a file' })
    expect(describeWorker({ levels: [{ element: INTERNAL_TASK, startedAt: at(0), internal: true }] })).toEqual({ title: 'Internal task', context: 'Not a file: THOR’s own work for the scan' })
    const zip = snap.workers.find((w) => w.levels[0].element === '/ev/a.zip')!
    expect(describeWorker(zip)).toEqual({ title: 'Opening archive', context: 'In /ev/a.zip' })
    expect(snap.workers.filter(isDirectoryWalk)).toHaveLength(1)
    // the progress file alone (no command channel yet): THOR's words for the walk, and for the count of the files that comes before it
    const fromProgress = (element: string) => snapshotFromProgress(parseProgress({ CurrentModuleName: 'Filescan', WorkerTasks: [{ Element: element, Start: T0 }] })!, 'x')!.workers[0]
    expect(isDirectoryWalk(fromProgress('Walking files under /ev'))).toBe(true)
    expect(isDirectoryWalk(fromProgress('Enumerating files under /ev'))).toBe(true)
    expect(isDirectoryWalk(fromProgress('/ev/Walking files under x'))).toBe(false) // a file with such a name is not
    expect(isDirectoryWalk(fromProgress('gathering information on /ev/a.exe'))).toBe(false)
  })

  it('has no skip target on a worker of the progress file, which has no ids at all', () => {
    const snap = snapshotFromProgress(detail(), 'not connected')!
    expect(snap.workers.every((w) => skipTarget(w) === -1)).toBe(true)
  })
})

describe('the first seconds of a real scan (THOR 11.0.0-dev.261013, lab mode, 171,000 files, 6 threads; paths sanitised)', () => {
  // Real progress records: still initializing, the walk alone, the walk with six threads collecting information, the first files.
  const records = fs
    .readFileSync(path.join(__dirname, 'fixtures/thor-progress-own-work.txt'), 'utf8')
    .split(/\r?\n\r?\n/)
    .filter((d) => d.trim())
    .map((d) => JSON.parse(d))

  it('has one module, Filescan, and the walk and the information tasks before any file is done', () => {
    expect(records.map((r) => [r.CurrentModuleName, r.CurrentModuleIndex, r.TotalModuleCount, r.ModuleProgressCurrent, r.WorkerTasks.length])).toEqual([
      ['Initializing', 0, 0, 0, 0],
      ['Filescan', 1, 1, 0, 1],
      ['Filescan', 1, 1, 0, 7],
      ['Filescan', 1, 1, 295, 6]
    ])
    const busy = records[2].WorkerTasks.map((w: { Element: string }) => w.Element.split(' ').slice(0, 3).join(' '))
    expect(busy.filter((e: string) => e === 'Walking files under')).toHaveLength(1)
    expect(busy.filter((e: string) => e === 'gathering information on')).toHaveLength(6)
  })

  it('names the walk and the threads from them, when the command channel sends the same tasks without an element', () => {
    const rec = records[2]
    const detail = parseProgress(rec)!
    // The command channel lists the same tasks in the same order; for tasks that have no element it sends `null`.
    const status: CommandStatus = {
      modules: ['Filescan'],
      currentModule: 'Filescan',
      moduleStart: rec.ModuleStart,
      moduleProgress: 0,
      recentCpuWait: 0,
      workerTasks: rec.WorkerTasks.map((w: { StackTrace: { Start: number }[] }, wi: number) => w.StackTrace.map((l, li) => ({ id: `t${wi}-${li}`, start: l.Start, element: null, canceled: false })))
    }
    const snap = snapshotFromStatus(status, detail)
    expect(snap.workers).toHaveLength(7)
    const walks = snap.workers.filter(isDirectoryWalk)
    expect(walks).toHaveLength(1)
    expect(walks[0].levels).toHaveLength(1) // eight tasks, one for the walk and one for each directory it was in, are one row
    expect(walks[0].levels[0]).toMatchObject({ element: 'Walking files under /ev', internal: true })
    const others = snap.workers.filter((w) => !isDirectoryWalk(w))
    expect(others).toHaveLength(6)
    expect(others.map((w) => w.levels[0].element)).toEqual(Array(6).fill('Gathering information on …')) // started in the same second
    expect(snap.workers.every((w) => skipTarget(w) === -1)).toBe(true) // nothing here is a file: no row has a Skip
    expect(JSON.stringify(snap)).not.toMatch(/unknown element/i)
  })
})
