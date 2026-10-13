import type { RunConfig, ScanMode } from './types'

/** Runs saved before file scan mode existed have no mode: they are lab scans. */
export const scanModeOf = (cfg: Pick<RunConfig, 'mode'>): ScanMode => cfg.mode ?? 'lab'

/** Whether THOR is told the source host name (--overwrite-hostname). Lab scans do it by default, file scans cannot unless the license allows it. */
export const rewritesHostname = (cfg: Pick<RunConfig, 'mode' | 'rewriteHostname'>): boolean => cfg.rewriteHostname ?? scanModeOf(cfg) === 'lab'

export const modeName = (mode: ScanMode): string => (mode === 'lab' ? 'Forensic Lab' : 'File scan')

/** At most one scan runs at a time without lab mode: THOR itself refuses to start a second instance ("THOR already running"). */
export const runsAlone = (cfg: Pick<RunConfig, 'mode'>): boolean => scanModeOf(cfg) === 'filescan'

/** What THOR writes (or this application shows) when it refuses to start because another THOR instance holds its scan lock. */
export const ALREADY_RUNNING = /THOR already running/i
