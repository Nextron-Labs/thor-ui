import type { ProgressDetail, ProgressInfo, WorkerTask } from '../shared/types'
import { currentAction, longestRunning, toLevels, type RawEntry } from '../shared/workers'
import { JsonlTailer } from './tailer'

/**
 * Progress from THOR's `--progress-output` stream (hidden flag, observed on 11.0.0-dev.260609).
 * THOR appends one JSON object per update, about once a second, each followed by a blank line:
 *   CurrentModuleName, CurrentModuleIndex, TotalModuleCount, ModuleStart (unix seconds),
 *   ModuleProgressCurrent / ModuleProgressTotal (FILES, over all scan roots), WorkerTasks[] (file in progress per thread,
 *   with its archive StackTrace) and RecentCpuWaitPercentage.
 * Verified: updates are monotonic; during start-up the module is "Initializing" with no totals; the stream ends WITHOUT a final
 * 100% record, so completion is decided by the process and the log, never by this counter.
 * A file is used as the transport on every OS: a FIFO makes THOR block at start-up when nothing reads it, and the Windows named-pipe
 * direction is unverified, whereas a file can be tailed safely everywhere.
 */

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const iso = (unixSeconds: unknown) => (typeof unixSeconds === 'number' && unixSeconds > 0 ? new Date(unixSeconds * 1000).toISOString() : undefined)
const ID_SUFFIX = / \(id [0-9a-f]{16,}\)$/i
/**
 * Reads the lines of a worker's stack. THOR writes the element, then "<element> (<step>)", then the next element inside it, and so on.
 * A line that extends the previous element by "(<step>)" is a step on it. Names that end in parentheses are not mistaken for steps,
 * because only an extension of the element just before counts. Object ids ("(id 6235…)", used for things without a path) are dropped.
 */
export function stackEntries(lines: { Element?: unknown; Start?: unknown }[], receivedAt: string): RawEntry[] {
  const out: RawEntry[] = []
  let element: string | undefined
  for (const l of lines) {
    if (typeof l?.Element !== 'string' || !l.Element) continue
    const startedAt = iso(l.Start) ?? receivedAt
    const withId = ID_SUFFIX.test(l.Element)
    if (!withId && element && l.Element.startsWith(`${element} (`) && l.Element.endsWith(')')) {
      out.push({ element, startedAt, action: l.Element.slice(element.length + 2, -1) })
      continue
    }
    element = l.Element.replace(ID_SUFFIX, '')
    out.push({ element, startedAt })
  }
  return out
}

const actionOfWorker = (levels: WorkerTask['levels']) => currentAction({ levels })

/** Reads one record; anything unrecognised is ignored rather than guessed at. */
export function parseProgress(obj: any, receivedAt = new Date()): ProgressDetail | undefined {
  if (!obj || typeof obj !== 'object' || typeof obj.CurrentModuleName !== 'string') return undefined
  const at = receivedAt.toISOString()
  const workers: WorkerTask[] = (Array.isArray(obj.WorkerTasks) ? obj.WorkerTasks : [])
    .filter((w: any) => w && typeof w.Element === 'string')
    .map((w: any): WorkerTask => {
      const lines: { Element?: unknown; Start?: unknown }[] = Array.isArray(w.StackTrace) ? w.StackTrace : []
      const stack: string[] = lines.map((s) => (typeof s?.Element === 'string' ? s.Element : '')).filter(Boolean)
      const levels = toLevels(stackEntries(lines, at))
      // A worker with no stack is working on its one element.
      if (levels.length === 0) levels.push({ element: w.Element, startedAt: iso(w.Start) ?? at })
      // Every line, in order: the command channel lists the same tasks in the same order, and names the ones it has no element for from these.
      const raw = lines.map((l) => ({ text: typeof l?.Element === 'string' ? l.Element : '', startedAt: iso(l?.Start) ?? at }))
      return { element: w.Element, startedAt: iso(w.Start) ?? at, action: actionOfWorker(levels), stack, levels, lines: raw }
    })
  return {
    updatedAt: receivedAt.toISOString(),
    moduleName: obj.CurrentModuleName,
    moduleIndex: num(obj.CurrentModuleIndex),
    moduleCount: num(obj.TotalModuleCount),
    moduleStartedAt: iso(obj.ModuleStart),
    completed: num(obj.ModuleProgressCurrent),
    total: num(obj.ModuleProgressTotal),
    workers,
    cpuWaitPercent: typeof obj.RecentCpuWaitPercentage === 'number' ? obj.RecentCpuWaitPercentage : undefined
  }
}

/** Folds a record into the run's progress model. Without a total the progress stays indeterminate. */
export function applyProgress(info: ProgressInfo, d: ProgressDetail) {
  info.reporting = true
  info.stale = false
  info.lastUpdate = d.updatedAt
  info.phase = d.moduleName
  info.moduleIndex = d.moduleIndex || undefined
  info.moduleCount = d.moduleCount || undefined
  if (d.total > 0) {
    info.completed = Math.min(d.completed, d.total)
    info.total = d.total
    info.percent = (info.completed / d.total) * 100
    info.scope = 'module'
    info.unit = 'files'
  } else {
    info.completed = info.total = info.percent = info.scope = info.unit = undefined
  }
  const oldest = [...d.workers].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))[0]
  info.activity = oldest?.element
  // The element that has gone longest without finishing, whatever level of an archive it is on: this is what a stuck scan shows.
  info.longest = longestRunning(d.workers.map((w) => ({ levels: w.levels })))
}

export function idleProgress(): ProgressInfo {
  return { stale: true }
}

/** No update for a while means stale or unavailable progress; it does not mean the scanner stopped. Returns true when this changed. */
export function markStale(p: ProgressInfo, now = Date.now(), maxAgeMs = 15_000): boolean {
  if (!p.lastUpdate || p.stale) return false
  if (now - Date.parse(p.lastUpdate) > maxAgeMs) {
    p.stale = true
    return true
  }
  return false
}

/** Follows the progress file of one run. Independent of the process state and of the finding log. */
export class ProgressReader {
  detail?: ProgressDetail
  /** Records that could not be parsed (kept for diagnostics, never fatal). */
  malformed = 0
  private tailer: JsonlTailer

  constructor(
    file: string,
    private onDetail: (d: ProgressDetail) => void
  ) {
    this.tailer = new JsonlTailer(file, {
      onRecord: (obj) => {
        const d = parseProgress(obj)
        if (!d) return
        this.detail = d
        this.onDetail(d)
      },
      onMalformed: () => {
        this.malformed++
      },
      onReset: () => {
        this.detail = undefined
      }
    })
  }

  poll() {
    return this.tailer.poll()
  }
}
