import type { ProgressDetail, WorkersSnapshot } from '../shared/types'
import { sortWorkers, toLevels, type RawEntry } from '../shared/workers'
import type { CommandStatus, CommandTask } from './command/proto'

/** The path of an element as THOR describes it (a JSON log object), or what stands in for one. */
export function elementName(element: unknown): string {
  if (element && typeof element === 'object') {
    const o = element as Record<string, unknown>
    for (const k of ['path', 'name']) if (typeof o[k] === 'string' && o[k]) return o[k] as string
    if (typeof o.type === 'string' && o.type) return o.type
  }
  return typeof element === 'string' && element ? element : 'unknown element'
}

const iso = (seconds: number) => (seconds > 0 ? new Date(seconds * 1000).toISOString() : new Date().toISOString())

export function entryOf(t: CommandTask): RawEntry {
  const o = t.element && typeof t.element === 'object' ? (t.element as Record<string, unknown>) : {}
  // THOR's own "Canceled" flag is not used: it is also set on tasks that are simply finishing (about 2 % of all tasks, seen for less
  // than a poll), so it cannot tell a skip from a normal end. Skips this application asked for are tracked by the caller.
  return {
    element: elementName(t.element),
    startedAt: iso(t.start),
    id: t.id,
    kind: typeof o.type === 'string' ? o.type : undefined,
    size: typeof o.size === 'number' ? o.size : undefined,
    unpackedFrom: Array.isArray(o.unpack_source) ? o.unpack_source.filter((x): x is string => typeof x === 'string') : undefined
  }
}

/**
 * What the workers are doing, from THOR's command channel: it knows the id of every task, which is what skipping needs. The step
 * a worker is on ("parse GZIP archive") is only in the progress file, so it is taken from there when that file has the same worker.
 */
export function snapshotFromStatus(status: CommandStatus, progress?: ProgressDetail, skipRequested: ReadonlySet<string> = new Set()): WorkersSnapshot {
  const workers = status.workerTasks
    .filter((stack) => stack.length > 0)
    .map((stack) => {
      const levels = toLevels(stack.map(entryOf))
      // An element this application asked THOR to skip is being stopped, and so is everything inside it.
      let skipping = false
      for (const l of levels) {
        if (l.taskId && skipRequested.has(l.taskId)) skipping = true
        if (skipping) l.skipping = true
      }
      const theirs = progress?.workers.find((w) => w.element === levels[0].element)
      const action = theirs?.levels[theirs.levels.length - 1]?.action
      if (action && !levels[levels.length - 1].action) levels[levels.length - 1].action = action
      return { levels }
    })
  return { updatedAt: new Date().toISOString(), source: 'command', workers: sortWorkers(workers), canSkip: true }
}

/** What the workers are doing, from the progress file. Read only: that file has no task ids. */
export function snapshotFromProgress(progress: ProgressDetail | undefined, reason: string): WorkersSnapshot | undefined {
  if (!progress) return undefined
  return {
    updatedAt: progress.updatedAt,
    source: 'progress',
    workers: sortWorkers(progress.workers.map((w) => ({ levels: w.levels }))),
    canSkip: false,
    reason
  }
}
