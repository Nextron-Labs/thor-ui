import type { RunSummary } from '../../shared/types'
import { isActive } from './runs'

/** A scan that THOR is working on right now (not queued, not finishing up). */
export const isRunning = (r: RunSummary) => r.state === 'Starting' || r.state === 'Running'

/** Why a scan's CPU limit can or cannot be changed while it runs, in a sentence. */
export function controlText(r: RunSummary): string {
  const res = r.resources
  if (!res) return 'Not available for this scan.'
  if (!isActive(r.state)) return 'The scan has ended.'
  if (res.control === 'connected') return 'Connected. The CPU budget can be changed while this scan runs.'
  if (res.control === 'connecting') return 'Connecting. THOR opens the connection once it has finished starting up; until then the scan runs with the limit it started with.'
  return res.controlNote ?? 'Not available for this scan.'
}

/** Totals over the scans that are running: what the budget bar shows. */
export function runningTotals(runs: RunSummary[]) {
  const running = runs.filter(isRunning)
  const measured = running.filter((r) => r.resources?.cpuCores !== undefined)
  return {
    running,
    /** CPU in use by all running scans, in cores; undefined while nothing has been measured. */
    cpuInUse: measured.length ? measured.reduce((n, r) => n + (r.resources?.cpuCores ?? 0), 0) : undefined,
    /** Running scans whose CPU limit cannot be changed while they run. */
    fixed: running.filter((r) => r.resources && r.resources.control === 'none'),
    connected: running.filter((r) => r.resources?.control === 'connected')
  }
}
