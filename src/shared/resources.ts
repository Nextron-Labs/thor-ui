/**
 * Thread and CPU budget arithmetic, shared by the main process (which applies it to THOR) and the interface (which explains it).
 *
 * What THOR offers, measured against THOR 11.0.0-dev.260609 (see docs/integration-note.md):
 *  - --threads is fixed when a scan starts. Nothing in THOR changes the number of worker threads of a running scan.
 *  - The CPU limit (--cpu-limit at start, SetCPULimit over the command channel afterwards) is a SYSTEM-WIDE ceiling: THOR pauses
 *    its work while the whole computer is busier than the limit. It is clipped to 15..100 %. Scans with the same limit share the
 *    CPU about evenly; a scan with a lower limit than another one stops almost completely while the other one is busy.
 * So the budget is one number for all scans: as a percentage of the cores it is the ceiling for all scans together, and a new scan starts
 * with its share of it in threads (the whole budget when it runs alone). Running scans share the ceiling without anyone rebalancing threads.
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

/**
 * THOR cannot be held below MIN_CPU_LIMIT % of the computer: on a computer with many cores a small budget gives more than it says (4 of
 * 64 threads is 6 %, THOR is held to 15 %, which is 9.6 cores). The limit THOR is actually held to then, in percent and in cores; undefined
 * when the budget itself is what applies (audit L-48).
 */
export function cpuFloor(budget: number, cores: number): { limit: number; cores: number } | undefined {
  const c = wholeCores(cores)
  const wanted = (100 * clampThreads(budget, c)) / c
  const limit = cpuCeiling(budget, c)
  if (limit <= Math.round(wanted)) return undefined
  return { limit, cores: ceilingCores(limit, c) }
}

/** More scans at a time than this is a typing slip, not a plan: each one is a THOR process with its own memory. */
export const MAX_CONCURRENT_SCANS = 64

/**
 * How many scans will run at the same time as one that starts now, itself included: those running and those waiting to start, as many as
 * the limit of scans at a time lets run. A workflow runs `hint` items at once, whose scans start a moment apart: `batch` of them (this one
 * included; 1 for a scan of its own) are running or waiting already, and the rest are counted as if they were. A scan that runs alone (file
 * scan mode) is 1.
 */
export function scansTogether(o: { running: number; waiting: number; maxConcurrent: number; hint?: number; batch?: number; alone?: boolean }): number {
  if (o.alone) return 1
  const cap = Math.max(1, Math.floor(o.maxConcurrent) || 1)
  const batch = Math.max(1, o.batch ?? 1)
  const others = Math.max(0, o.running + o.waiting - batch)
  return Math.min(cap, Math.max(1, others + Math.max(batch, Math.floor(o.hint ?? 1) || 1)))
}

/**
 * Threads for a scan that follows the CPU budget: its share of the budget among the scans that run with it, at least one. THOR cannot change
 * the thread count of a running scan, so the share is fixed when THOR starts: a scan that started alone keeps the whole budget.
 */
export function autoThreads(budget: number, cores: number, together: number): number {
  return Math.max(1, Math.floor(clampThreads(budget, cores) / Math.max(1, Math.floor(together) || 1)))
}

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
