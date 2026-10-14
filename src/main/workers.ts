import type { ProgressDetail, WorkersSnapshot } from '../shared/types'
import { INTERNAL_TASK, looksLikeWalk, sortWorkers, toLevels, UNNAMED_ELEMENT, type RawEntry } from '../shared/workers'
import type { CommandStatus, CommandTask } from './command/proto'

/**
 * The path of an element as THOR describes it (a JSON log object), or what stands in for one. A task that has no element at all
 * (THOR's own work: reading the directory tree, collecting information on a file) has no name: that is `undefined`.
 */
export function elementName(element: unknown): string | undefined {
  if (element && typeof element === 'object') {
    const o = element as Record<string, unknown>
    for (const k of ['path', 'name']) if (typeof o[k] === 'string' && o[k]) return o[k] as string
    if (typeof o.type === 'string' && o.type) return o.type
    return UNNAMED_ELEMENT
  }
  return typeof element === 'string' && element ? element : undefined
}

const iso = (seconds: number) => (seconds > 0 ? new Date(seconds * 1000).toISOString() : new Date().toISOString())

/** `internalName` is what to call the task when it has no element (see `entriesOf`). */
export function entryOf(t: CommandTask, internalName = INTERNAL_TASK): RawEntry {
  const o = t.element && typeof t.element === 'object' ? (t.element as Record<string, unknown>) : {}
  const name = elementName(t.element)
  // THOR's own "Canceled" flag is not used: it is also set on tasks that are simply finishing (about 2 % of all tasks, seen for less
  // than a poll), so it cannot tell a skip from a normal end. Skips this application asked for are tracked by the caller.
  return {
    element: name ?? internalName,
    startedAt: iso(t.start),
    id: t.id,
    // THOR sends the element of a task as the JSON of its object, and `null` for a task without one.
    ...(name === undefined ? { internal: true } : {}),
    kind: typeof o.type === 'string' ? o.type : undefined,
    size: typeof o.size === 'number' ? o.size : undefined,
    unpackedFrom: Array.isArray(o.unpack_source) ? o.unpack_source.filter((x): x is string => typeof x === 'string') : undefined
  }
}

const upFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
/** A path, not a word of a sentence ("/" on its own, as in "chunk 3 / 40", is not). */
const isPathWord = (w: string) => w.length > 1 && /[\\/]/.test(w)

/** What kind of work a text describes, without the file it is about: "gathering information on /ev/a.exe" is "gathering information on …". */
export function kindOf(text: string): string | undefined {
  const words = text.split(' ')
  const i = words.findIndex(isPathWord)
  if (i < 0) return text
  return i === 0 ? undefined : `${words.slice(0, i).join(' ')} …`
}

/**
 * The first words that all the texts share, up to the first path: "Gathering information on …" for several files at once. The same
 * text several times is returned as it is.
 */
export function commonText(texts: string[]): string | undefined {
  if (texts.length === 0) return undefined
  if (texts.every((t) => t === texts[0])) return texts[0]
  const words = texts.map((t) => t.split(' '))
  const limit = Math.min(...words.map((w) => (w.findIndex(isPathWord) < 0 ? w.length : w.findIndex(isPathWord))))
  let k = 0
  while (k < limit && words.every((w) => w[k] === words[0][k])) k++
  return k > 0 ? `${words[0].slice(0, k).join(' ')} …` : undefined
}

/**
 * THOR's own words for the tasks that have no element. The command channel sends only the element of a task, so for work like
 * "Walking files under /ev" or "gathering information on /ev/a.exe" it says nothing. The progress file writes every task as text, and
 * lists the very same tasks in the very same order, so the line at the task's place that started in the same second is the task. Lines
 * of tasks that do have an element are left out. One task and one such line: the line is its name. Several tasks that started in the
 * same second at the same place (six threads collecting information at once) cannot be told apart, so they get what their lines share,
 * "Gathering information on …", and never one thread's file for all of them. No line: no name.
 */
export function internalNames(stacks: CommandTask[][], progress: ProgressDetail | undefined): Map<CommandTask, string> {
  const names = new Map<CommandTask, string>()
  if (!progress) return names
  const placeOf = (starts: string[], i: number) => starts.slice(0, i + 1).join(',') // the start of this task and of every task above it
  const named = new Map<string, string[]>() // `${index}@${start}` -> the names of the tasks that have an element
  const groups = new Map<string, { index: number; starts: string[]; tasks: CommandTask[] }>()
  for (const stack of stacks) {
    const starts = stack.map((t) => iso(t.start))
    stack.forEach((t, i) => {
      const n = elementName(t.element)
      if (n !== undefined) {
        const k = `${i}@${starts[i]}`
        named.set(k, [...(named.get(k) ?? []), n])
        return
      }
      const g = groups.get(`${i}|${placeOf(starts, i)}`) ?? { index: i, starts: starts.slice(0, i + 1), tasks: [] }
      g.tasks.push(t)
      groups.set(`${i}|${placeOf(starts, i)}`, g)
    })
  }
  for (const g of groups.values()) {
    const i = g.index
    const texts: string[] = []
    for (const w of progress.workers) {
      const lines = w.lines
      if (!lines || lines.length <= i || lines[i].text === '') continue
      // the same start for this task and for everything above it: it is the same worker, not just one that started at that time
      if (g.starts.some((s, j) => lines[j].startedAt !== s)) continue
      const text = lines[i].text
      if ((named.get(`${i}@${g.starts[i]}`) ?? []).some((n) => text === n || text.startsWith(`${n} (`))) continue
      texts.push(text)
    }
    let name: string | undefined
    if (g.tasks.length === 1 && texts.length === 1) name = texts[0]
    else if (texts.length > 0) {
      const kinds = texts.map(kindOf)
      name = kinds.every((k) => k !== undefined && k === kinds[0]) ? kinds[0] : commonText(kinds.filter((k): k is string => k !== undefined))
    }
    if (name) for (const t of g.tasks) names.set(t, upFirst(name))
  }
  return names
}

/**
 * The entries of one worker's stack. Consecutive tasks of THOR's own (the walk through the directory tree is a task in every directory
 * it is in) are one level, called what THOR calls the first of them.
 */
export function entriesOf(stack: CommandTask[], names: ReadonlyMap<CommandTask, string> = new Map()): RawEntry[] {
  let runName: string | undefined
  return stack.map((t, i) => {
    if (elementName(t.element) !== undefined) {
      runName = undefined
      return entryOf(t)
    }
    if (i === 0 || elementName(stack[i - 1].element) !== undefined) runName = names.get(t)
    return entryOf(t, runName ?? INTERNAL_TASK)
  })
}

/**
 * What the workers are doing, from THOR's command channel: it knows the id of every task, which is what skipping needs. The step
 * a worker is on ("parse GZIP archive") is only in the progress file, so it is taken from there when that file has the same worker.
 */
export function snapshotFromStatus(status: CommandStatus, progress?: ProgressDetail, skipRequested: ReadonlySet<string> = new Set()): WorkersSnapshot {
  const stacks = status.workerTasks.filter((stack) => stack.length > 0)
  const names = internalNames(stacks, progress)
  const workers = stacks.map((stack) => {
    const levels = toLevels(entriesOf(stack, names))
    // An element this application asked THOR to skip is being stopped, and so is everything inside it.
    let skipping = false
    for (const l of levels) {
      if (l.taskId && skipRequested.has(l.taskId)) skipping = true
      if (skipping) l.skipping = true
    }
    const theirs = progress?.workers.find((w) => w.element === levels[0].element)
    const action = theirs?.levels[theirs.levels.length - 1]?.action
    if (action && !levels[levels.length - 1].action) levels[levels.length - 1].action = action
    // The thread that walks the directory tree: a stack of tasks of THOR's own that goes down the directories (one task for the walk
    // and one for each directory it is in), or one that says so. A thread collecting information has a single such task.
    const walk = (stack.length >= 2 && stack.every((t) => elementName(t.element) === undefined)) || (!!levels[0].internal && looksLikeWalk(levels[0].element))
    return { levels, ...(walk ? { walk: true } : {}) }
  })
  return { updatedAt: new Date().toISOString(), source: 'command', workers: sortWorkers(workers), canSkip: true }
}

/** What the workers are doing, from the progress file. Read only: that file has no task ids. */
export function snapshotFromProgress(progress: ProgressDetail | undefined, reason: string): WorkersSnapshot | undefined {
  if (!progress) return undefined
  return {
    updatedAt: progress.updatedAt,
    source: 'progress',
    workers: sortWorkers(progress.workers.map((w) => ({ levels: w.levels, ...(looksLikeWalk(w.levels[0]?.element ?? '') ? { walk: true } : {}) }))),
    canSkip: false,
    reason
  }
}
