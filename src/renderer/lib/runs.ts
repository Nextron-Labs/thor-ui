import { formatDuration } from '../../shared/format'
import type { RunState, RunSummary } from '../../shared/types'

export const isActive = (s: RunState) => s === 'Starting' || s === 'Running' || s === 'Finalizing' || s === 'Cancelling'
export const isFinished = (s: RunState) => !isActive(s) && s !== 'Queued'

export function elapsedMs(r: RunSummary, now: number): number | undefined {
  if (!r.startedAt) return undefined
  return Math.max(0, (r.endedAt ? Date.parse(r.endedAt) : now) - Date.parse(r.startedAt))
}

export const elapsedText = (r: RunSummary, now: number) => {
  const ms = elapsedMs(r, now)
  return ms === undefined ? '–' : formatDuration(ms)
}

export const totalFindings = (r: RunSummary) => r.counts.Alert + r.counts.Warning + r.counts.Notice

export type StateFilter = 'all' | 'running' | 'queued' | 'completed' | 'stopped' | 'archived'

/** Archived scans are listed only under Archived; every other filter, All included, leaves them out. */
export function matchesFilter(r: RunSummary, f: StateFilter): boolean {
  if (f === 'archived') return !!r.archivedAt
  if (r.archivedAt) return false
  switch (f) {
    case 'running':
      return isActive(r.state)
    case 'queued':
      return r.state === 'Queued'
    case 'completed':
      return r.state === 'Completed' || r.state === 'Completed with issues'
    case 'stopped':
      return r.state === 'Failed' || r.state === 'Cancelled' || r.state === 'Interrupted'
    default:
      return true
  }
}

/** Short label for the mapping summary, e.g. "C:\ ← /Volumes/image". */
export const mappingText = (r: RunSummary) => r.config.mappings.map((m) => `${m.original} ← ${m.current}`).join(', ')
