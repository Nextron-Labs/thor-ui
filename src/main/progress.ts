import type { ProgressInfo } from '../shared/types'

/**
 * Progress adapter boundary. The real transport (ASGARD-agent integration) is not yet specified,
 * so nothing here invents a pipe name, flag or percentage. Until the contract is confirmed the UI
 * shows elapsed time only and an indeterminate indicator.
 *
 * A future implementation should expose `attach(runId, onUpdate)` and map the wire format to ProgressInfo,
 * never synthesising a percentage from elapsed time, finding counts or log size.
 */
export function idleProgress(): ProgressInfo {
  return { stale: true }
}

/** Progress that has not updated for a while is stale/unavailable; this does not imply the scanner stopped. */
export function markStale(p: ProgressInfo, now = Date.now(), maxAgeMs = 15_000) {
  if (p.lastUpdate && now - Date.parse(p.lastUpdate) > maxAgeMs) p.stale = true
}
