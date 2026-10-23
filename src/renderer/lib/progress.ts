import { formatCount } from '../../shared/format'
import type { ProgressInfo, RunSummary } from '../../shared/types'

/** The bar is determinate only while THOR reports a total; otherwise it stays indeterminate. */
export const hasTotal = (p: ProgressInfo) => !!p.total && typeof p.percent === 'number'
export const percentText = (p: ProgressInfo) => `${Math.min(100, Math.floor(p.percent ?? 0))}%`
/** THOR counts files, not bytes. */
export const filesText = (p: ProgressInfo) => `${formatCount(p.completed ?? 0)} of ${formatCount(p.total ?? 0)} files`
export const moduleText = (p: ProgressInfo) => (!p.phase ? undefined : p.moduleCount && p.moduleCount > 1 ? `${p.phase} (module ${p.moduleIndex} of ${p.moduleCount})` : p.phase)
export const secondsSince = (iso: string | undefined, now: number) => (iso ? Math.max(0, Math.round((now - Date.parse(iso)) / 1000)) : undefined)
export const COUNTS_NOTE = 'Counts files, not bytes. A large archive holds the counter while its contents are processed.'

export type ScanStep = 'starting' | 'signatures' | 'counting' | 'gathering' | 'scanning' | 'finalizing' | 'stopping'
export interface StepInfo {
  step: ScanStep
  label: string
  /** The label where room is short (the Scans table), when the label itself is too long for it. */
  short?: string
  /** A short line shown next to the label, for the steps that hold the counter at nothing. */
  note?: string
  /** The longer explanation, as a tooltip. */
  hint?: string
}

/**
 * What a scan that is under way is doing, named from what THOR reports. Measured on a mounted image of 282,948 files (THOR 11.0.0-rc.3, lab
 * mode, 15 threads): before THOR's first progress record the scan is starting (10 s in a test under a CPU limit); THOR's "Initializing" module compiles the
 * signatures (12 s); the Filescan module then counts the files and folders without a total (8 s); then it walks them again and reads each
 * file's name, size and type into batches, at 0 of 282,948 files (78 s); the counter moves once the first batch has been checked. Each of
 * these looked like "Scanning" before. A THOR build without the progress stream reports none of it, so its scans are "Scanning" throughout.
 */
export function scanStep(run: Pick<RunSummary, 'state' | 'progress' | 'progressFile'>): StepInfo | undefined {
  const p = run.progress
  switch (run.state) {
    case 'Starting':
      return { step: 'starting', label: 'Starting THOR' }
    case 'Finalizing':
      return { step: 'finalizing', label: 'Finalizing results' }
    case 'Cancelling':
      return { step: 'stopping', label: 'Stopping' }
    case 'Running':
      break
    default:
      return undefined
  }
  if (run.progressFile && !p.reporting) return { step: 'starting', label: 'Starting THOR' }
  if (p.phase === 'Initializing') return { step: 'signatures', label: 'Loading signatures', hint: 'THOR reads and compiles its signatures before it looks at the evidence.' }
  if (p.phase === 'Filescan' && !hasTotal(p)) {
    return {
      step: 'counting',
      label: 'Counting files',
      note: 'The progress bar starts once THOR has the total.',
      hint: 'THOR counts the files and folders it is going to scan, before it scans any of them.'
    }
  }
  if (p.phase === 'Filescan' && !p.completed) {
    return {
      step: 'gathering',
      label: 'Gathering file information',
      short: 'Gathering file info',
      note: 'The counter starts once the first batch of files has been checked.',
      hint: 'THOR walks the folders and reads the name, size and type of every file into batches, which it checks before it scans the contents. No file counts as done until its batch has been checked; on a large image that can take a minute or more.'
    }
  }
  return { step: 'scanning', label: 'Scanning' }
}

/** Steps in which no file has been done yet. The bar stays indeterminate in them: an empty bar would look stuck. */
export const beforeFirstFile = (step: ScanStep | undefined) => step === 'starting' || step === 'signatures' || step === 'counting' || step === 'gathering'

/** How far the bar is filled, once THOR has a total and files are being done. */
export const barPercent = (run: Pick<RunSummary, 'state' | 'progress' | 'progressFile'>) => (hasTotal(run.progress) && !beforeFirstFile(scanStep(run)?.step) ? run.progress.percent : undefined)
