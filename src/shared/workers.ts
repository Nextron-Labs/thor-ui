import type { WorkerLevel, WorkerSnapshot } from './types'

/** An element that has been in progress this long is shown as slow. */
export const SLOW_AFTER_MS = 5 * 60_000
/** An element that has been in progress this long is marked as possibly hanging. */
export const HANGING_AFTER_MS = 15 * 60_000

export type Pace = 'normal' | 'slow' | 'hanging'

export function paceOf(startedAt: string | undefined, now: number): Pace {
  const t = startedAt ? Date.parse(startedAt) : Number.NaN
  if (!Number.isFinite(t)) return 'normal'
  const age = now - t
  return age >= HANGING_AFTER_MS ? 'hanging' : age >= SLOW_AFTER_MS ? 'slow' : 'normal'
}

/** One line of what a worker has been told to work through: an element, or a step on it. */
export interface RawEntry {
  element: string
  startedAt: string
  /** A step on the element rather than the element itself, e.g. "parse GZIP archive". */
  action?: string
  id?: string
  canceled?: boolean
  kind?: string
  size?: number
  unpackedFrom?: string[]
}

/**
 * THOR reports a worker as a stack: an element, then the step it is on, then (for an archive) the entry inside, then the step on
 * that entry. Consecutive lines about the same element are one level of the worker's work. A level keeps the id and start time of its
 * first line: cancelling that task skips the element together with everything inside it.
 */
export function toLevels(entries: RawEntry[]): WorkerLevel[] {
  const levels: WorkerLevel[] = []
  for (const e of entries) {
    const last = levels[levels.length - 1]
    if (last && last.element === e.element) {
      if (e.action) last.action = e.action
      if (e.canceled) last.skipping = true
      continue
    }
    levels.push({
      element: e.element,
      ...(e.kind ? { kind: e.kind } : {}),
      ...(e.size !== undefined ? { size: e.size } : {}),
      ...(e.unpackedFrom?.length ? { unpackedFrom: e.unpackedFrom } : {}),
      startedAt: e.startedAt,
      ...(e.action ? { action: e.action } : {}),
      ...(e.id ? { taskId: e.id } : {}),
      ...(e.canceled ? { skipping: true } : {})
    })
  }
  return levels
}

/** The element a worker is on right now. */
export const currentLevel = (w: WorkerSnapshot): WorkerLevel | undefined => w.levels[w.levels.length - 1]

/**
 * What the worker is doing: the step on the element it is on, or, when THOR has not named one for it yet, the step on the nearest
 * container (an archive being parsed is what produces the entries inside it).
 */
export function currentAction(w: WorkerSnapshot): string | undefined {
  for (let i = w.levels.length - 1; i >= 0; i--) if (w.levels[i].action) return w.levels[i].action
  return undefined
}

const pathLike = (s: string) => /[\\/]/.test(s)

/** What to call the element a worker is on: its path, or for things without one (a log line) what it is and where it is. */
export function describeWorker(w: WorkerSnapshot): { title: string; context?: string } {
  const cur = currentLevel(w)
  if (!cur) return { title: '–' }
  const parent = w.levels.length > 1 ? w.levels[w.levels.length - 2] : undefined
  if (pathLike(cur.element)) return { title: cur.element, context: cur.unpackedFrom?.length ? `Unpacked from ${cur.unpackedFrom.join(' › ')}` : undefined }
  const name = cur.element.charAt(0).toUpperCase() + cur.element.slice(1)
  return { title: name, context: parent ? `In ${parent.element}` : undefined }
}

/** Longest-running worker first: the one that may be stuck is at the top and the order does not jump around between updates. */
export function sortWorkers(workers: WorkerSnapshot[]): WorkerSnapshot[] {
  const t = (w: WorkerSnapshot) => {
    const v = Date.parse(currentLevel(w)?.startedAt ?? '')
    return Number.isFinite(v) ? v : Number.POSITIVE_INFINITY
  }
  return [...workers].sort((a, b) => t(a) - t(b) || (currentLevel(a)?.taskId ?? currentLevel(a)?.element ?? '').localeCompare(currentLevel(b)?.taskId ?? currentLevel(b)?.element ?? ''))
}

/** The element that has been in progress longest across all workers (what "Longest running" shows). */
export function longestRunning(workers: WorkerSnapshot[]): { element: string; startedAt: string } | undefined {
  const first = sortWorkers(workers)[0]
  const cur = first && currentLevel(first)
  return cur && Number.isFinite(Date.parse(cur.startedAt)) ? { element: cur.element, startedAt: cur.startedAt } : undefined
}
