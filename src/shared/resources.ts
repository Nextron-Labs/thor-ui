/**
 * Thread and CPU budget arithmetic, shared by the main process (which applies it to THOR) and the interface (which explains it).
 *
 * What THOR offers, measured against THOR 11.0.0-dev.260609 (see docs/integration-note.md):
 *  - --threads is fixed when a scan starts. Nothing in THOR changes the number of worker threads of a running scan.
 *  - The CPU limit (--cpu-limit at start, SetCPULimit over the command channel afterwards) is a SYSTEM-WIDE ceiling: THOR pauses
 *    its work while the whole computer is busier than the limit. It is clipped to 15..100 %. Scans with the same limit share the
 *    CPU about evenly; a scan with a lower limit than another one stops almost completely while the other one is busy.
 * So the budget is one number that every scan gets: it is the thread count a new scan starts with, and, as a percentage of the
 * cores, the ceiling for all scans together. Running scans share it without anyone having to rebalance threads.
 */

/** THOR clips the CPU limit to this range (`thor --help`). */
export const MIN_CPU_LIMIT = 15
export const MAX_CPU_LIMIT = 100

const wholeCores = (cores: number) => Math.max(1, Math.floor(cores) || 1)

/** A usable thread count: a whole number from 1 to the number of cores. Anything unusable means "all cores". */
export function clampThreads(n: unknown, cores: number): number {
  const c = wholeCores(cores)
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : c
  return Math.min(c, Math.max(1, v))
}

/** The CPU limit (percent of the whole computer) that corresponds to a budget of `budget` threads. */
export function cpuCeiling(budget: number, cores: number): number {
  const c = wholeCores(cores)
  return Math.min(MAX_CPU_LIMIT, Math.max(MIN_CPU_LIMIT, Math.round((100 * clampThreads(budget, c)) / c)))
}

/** What a CPU limit allows, in cores. */
export const ceilingCores = (limit: number, cores: number) => (Math.max(0, limit) / 100) * wholeCores(cores)

/** Even split of a budget between running scans, for explanations ("about 5 threads each"). */
export const fairShare = (budget: number, scans: number) => budget / Math.max(1, scans)

export interface Oversubscription {
  /** Threads of all running scans together. */
  threads: number
  cores: number
  scans: number
}

/** The running scans have more threads between them than the computer has cores: they compete for the CPU. */
export function oversubscribed(threadsPerScan: number[], cores: number): Oversubscription | undefined {
  const threads = threadsPerScan.reduce((n, t) => n + Math.max(0, t), 0)
  const c = wholeCores(cores)
  return threads > c ? { threads, cores: c, scans: threadsPerScan.length } : undefined
}
