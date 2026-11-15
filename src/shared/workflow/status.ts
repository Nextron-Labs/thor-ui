import { placedSteps } from './steps'
import { isLoopExec, type ExecStatus, type ItemRun, type LoopExec, type RunListEntry, type RunStatus, type StepExec, type WorkflowRun } from './types'

/**
 * What a run's state is, worked out from its record each time instead of being kept beside it, so that it can never disagree with what
 * the steps did. The engine stores the result in the run for lists; the run view works it out the same way.
 */

const ACTIVE_EXEC: ExecStatus[] = ['running', 'waiting', 'retry-wait']

export interface ExecRef {
  exec: StepExec
  item?: ItemRun
  cleanup: boolean
}

export function allExecs(run: WorkflowRun): ExecRef[] {
  const out: ExecRef[] = []
  for (const n of run.nodes) {
    if (isLoopExec(n)) {
      for (const item of n.items) {
        for (const exec of item.steps) out.push({ exec, item, cleanup: false })
        for (const exec of item.cleanup) out.push({ exec, item, cleanup: true })
      }
    } else out.push({ exec: n, cleanup: false })
  }
  for (const exec of run.cleanup) out.push({ exec, cleanup: true })
  return out
}

export const loopOf = (run: WorkflowRun): LoopExec | undefined => run.nodes.find(isLoopExec)

export function hasActiveWork(run: WorkflowRun): boolean {
  if (allExecs(run).some((x) => ACTIVE_EXEC.includes(x.exec.status))) return true
  return !!loopOf(run)?.items.some((i) => i.status === 'active' || i.status === 'cleaning-up')
}

/**
 * Every step and the For each are through and the run has not ended: only its workflow cleanup is left. Pause and Stop do nothing to cleanup,
 * so they are not offered then (audit L-57: Stop only relabelled the run "Stopped").
 */
export function onlyCleanupLeft(run: WorkflowRun): boolean {
  if (run.endedAt || run.interruptedAt) return false
  return run.nodes.every((n) => (isLoopExec(n) ? n.status === 'done' || n.status === 'skipped' || n.status === 'failed' : !n.attention && ['succeeded', 'skipped', 'not-needed', 'cancelled', 'failed', 'blocked'].includes(n.status)))
}

/** Something waits for the person: an item after a failure, the choice of items, a top-level step after a failure. */
export function needsAttention(run: WorkflowRun): boolean {
  const loop = loopOf(run)
  if (loop?.status === 'choosing') return true
  if (loop?.items.some((i) => i.status === 'attention')) return true
  return run.nodes.some((n) => !isLoopExec(n) && (n.attention || n.status === 'uncertain'))
}

export function finalStatus(run: WorkflowRun): RunStatus {
  if (run.control.stop?.reason === 'user' || run.control.stop?.reason === 'app-quit') return 'stopped'
  if (run.control.stop?.reason === 'policy') return 'failed'
  if (run.nodes.some((n) => (isLoopExec(n) ? n.status === 'failed' : n.status === 'failed' || n.status === 'blocked' || n.status === 'uncertain'))) return 'failed'
  if (loopOf(run)?.items.some((i) => i.status === 'failed' || i.status === 'skipped' || i.status === 'cancelled')) return 'completed-with-failures'
  return 'completed'
}

export function deriveStatus(run: WorkflowRun): RunStatus {
  if (run.interruptedAt) return 'interrupted'
  if (hasActiveWork(run)) return run.control.stop ? 'stopping' : run.control.pause ? 'pausing' : 'running'
  if (needsAttention(run)) return 'needs-attention'
  if (run.endedAt) return finalStatus(run)
  if (run.control.stop) return 'stopping'
  if (run.control.pause) return 'paused'
  return 'running'
}

export const isTerminal = (s: RunStatus) => s === 'completed' || s === 'completed-with-failures' || s === 'failed' || s === 'stopped'

export interface ItemCounts {
  total: number
  completed: number
  failed: number
  skipped: number
  cancelled: number
  active: number
  pending: number
  attention: number
  notRun: number
}

export function itemCounts(run: WorkflowRun): ItemCounts | undefined {
  const loop = loopOf(run)
  if (!loop || !loop.collectedAt) return undefined
  const c: ItemCounts = { total: loop.items.length, completed: 0, failed: 0, skipped: 0, cancelled: 0, active: 0, pending: 0, attention: 0, notRun: 0 }
  for (const i of loop.items) {
    if (i.status === 'completed') c.completed++
    else if (i.status === 'failed') c.failed++
    else if (i.status === 'skipped') c.skipped++
    else if (i.status === 'cancelled') c.cancelled++
    else if (i.status === 'active' || i.status === 'cleaning-up') c.active++
    else if (i.status === 'attention') c.attention++
    else if (i.status === 'not-run') c.notRun++
    else c.pending++
  }
  return c
}

/**
 * Warnings of a step: those of its last attempt (a scan with incomplete coverage or issues, places a search could not read, links it did not
 * follow). They used to stay inside a step shown as succeeded and folded away, under an item and a run that read "Completed" (audit M-40).
 */
export const execWarnings = (e: StepExec): string[] => (e.status === 'succeeded' ? (e.attempts.at(-1)?.warnings ?? []) : [])

/** The warnings of an item's steps, each once. */
export const itemWarnings = (i: ItemRun): string[] => [...new Set(i.steps.flatMap(execWarnings))]

/** How many items, and steps that run once, have warnings. */
export function runWarnings(run: WorkflowRun): { items: number; steps: number } {
  const items = (loopOf(run)?.items ?? []).filter((i) => itemWarnings(i).length > 0).length
  const steps = run.nodes.filter((n): n is StepExec => !isLoopExec(n) && execWarnings(n).length > 0).length
  return { items, steps }
}

export type OutstandingKind = 'cleanup' | 'attention' | 'uncertain' | 'choose-items' | 'failed-step' | 'work-dir' | 'interrupted'
export type OutstandingAction =
  | 'retry'
  | 'skip-item'
  /** A failed item stopped the run (its failure setting): skip it and go on with the other items (audit M-50). */
  | 'skip-continue'
  | 'stop'
  | 'run-anyway'
  | 'mark-handled'
  | 'run-again'
  | 'treat-failed'
  | 'treat-done'
  | 'choose-items'
  | 'continue'
  | 'open-folder'

export interface Outstanding {
  key: string
  kind: OutstandingKind
  item?: number
  stepId?: string
  title: string
  message: string
  actions: OutstandingAction[]
  /** It is about cleanup: something the run set up may still be in place. */
  cleanup?: boolean
}

const FINAL_ITEM: ItemRun['status'][] = ['completed', 'failed', 'skipped', 'cancelled', 'not-run']

/**
 * The step that failed in each item that has ended with a failure: what Retry of that item, and Retry all failed items, run again. Also while
 * the run goes on with other items, or with the retry of one of them (audit M-51: every other Retry was gone then). Not while the run is
 * stopping, nor in a run the person stopped (it is started again instead), nor before Continue.
 */
export function failedItemSteps(run: WorkflowRun): { item: number; stepId: string }[] {
  if (run.interruptedAt || (run.control.stop && run.control.stop.reason !== 'policy') || deriveStatus(run) === 'stopping') return []
  const out: { item: number; stepId: string }[] = []
  for (const i of loopOf(run)?.items ?? []) {
    if (!FINAL_ITEM.includes(i.status)) continue
    const e = i.steps.find((x) => x.status === 'failed' || x.status === 'blocked')
    if (e && !e.attention) out.push({ item: i.index, stepId: e.stepId })
  }
  return out
}

/**
 * Runs that wait for the person: a decision, the choice of items, Continue after THOR UI ended. The navigation and the window title count
 * them, so that a batch that waits at item 3 of 40 is seen from every page (audit M-46).
 */
export const waitingForYou = (runs: RunListEntry[]): RunListEntry[] => runs.filter((r) => r.status === 'needs-attention' || r.status === 'interrupted')

const titleOf = (run: WorkflowRun, stepId: string) => placedSteps(run.definition).find((p) => p.step.id === stepId)?.step.title ?? 'A step'

/**
 * What is left for the person: cleanup that failed or could not run, decisions the run waits for, steps whose outcome is not known, failed
 * steps that can be tried again, work folders left in place.
 */
export function outstanding(run: WorkflowRun): Outstanding[] {
  const out: Outstanding[] = []
  const status = deriveStatus(run)
  const active = hasActiveWork(run)
  if (run.interruptedAt) out.push({ key: 'interrupted', kind: 'interrupted', title: 'THOR UI ended during this run', message: `THOR UI was closed while this run was working. Nothing runs until you choose Continue. Commands that were running are marked “Outcome unknown” below: they may have finished or may still be running outside THOR UI. Steps that had not really started (a scan still in the queue, a file search, a publication) run again when you continue.${run.control.pause?.reason === 'user' ? ' You had paused the run: it stays paused after Continue.' : ''}`, actions: ['continue', 'stop'] })
  const loop = loopOf(run)
  // A run the person stopped (or closed THOR UI on with Stop and exit) is not continued by retrying its steps: only its cleanup is open.
  const stoppedByPerson = !!run.control.stop && run.control.stop.reason !== 'policy'
  const retryable = new Set(failedItemSteps(run).map((f) => `${f.item}:${f.stepId}`))
  if (loop?.status === 'choosing') out.push({ key: 'choose', kind: 'choose-items', title: 'Choose the items to process', message: `${loop.items.length} items were found. The run continues with the ones you choose.`, actions: ['choose-items', 'stop'] })
  for (const { exec, item, cleanup } of allExecs(run)) {
    const where = item ? ` (${item.label})` : ''
    const key = `${item?.index ?? 'run'}:${exec.stepId}`
    const title = titleOf(run, exec.stepId) + where
    // An item's step can be decided while other items go on; a step that runs once waits until nothing else is active.
    if (exec.status === 'uncertain' && (item ? status !== 'stopping' : !active)) {
      out.push({ key, kind: 'uncertain', item: item?.index, stepId: exec.stepId, title, message: exec.reason ?? 'It is not known what this step did.', actions: cleanup ? ['retry', 'treat-done'] : ['run-again', 'treat-failed', 'treat-done'], ...(cleanup ? { cleanup: true } : {}) })
    } else if (cleanup && (exec.status === 'failed' || exec.status === 'blocked')) {
      const termination = exec.status === 'blocked' && exec.reason?.includes('could not be confirmed')
      out.push({ key, kind: 'cleanup', item: item?.index, stepId: exec.stepId, title, message: exec.reason ?? 'The cleanup step failed.', actions: termination ? ['run-anyway', 'mark-handled'] : ['retry', 'mark-handled'], cleanup: true })
    } else if (exec.attention) {
      out.push({ key, kind: 'attention', item: item?.index, stepId: exec.stepId, title, message: exec.reason ?? 'The step failed.', actions: item ? ['retry', 'skip-item', 'stop'] : ['retry', 'stop'] })
    } else if (!cleanup && (item ? retryable.has(key) : !active && !stoppedByPerson && isTerminal(status) && (exec.status === 'failed' || exec.status === 'blocked'))) {
      // The item whose failure stopped the run can also be skipped, so that the others go on (audit M-50).
      const skipGo = !!item && item.status === 'failed' && run.control.stop?.reason === 'policy' && !!run.endedAt
      out.push({ key, kind: 'failed-step', item: item?.index, stepId: exec.stepId, title, message: exec.reason ?? 'The step failed.', actions: skipGo ? ['retry', 'skip-continue'] : ['retry'] })
    }
  }
  for (const item of loop?.items ?? []) {
    if (item.workDirLeft) out.push({ key: `work:${item.index}`, kind: 'work-dir', item: item.index, title: `Work folder of ${item.label}`, message: `It was not empty after the cleanup, so it was left in place (it may still hold a mount point): ${item.workDirLeft}`, actions: ['open-folder'], cleanup: true })
  }
  return out
}

/** Scans a run started, oldest first. */
export function scanIdsOf(run: WorkflowRun): string[] {
  const ids: string[] = []
  // Steps carried over into a new round keep their attempts, so a scan can appear twice.
  const add = (e: StepExec) => e.attempts.forEach((a) => a.scan && !ids.includes(a.scan.id) && ids.push(a.scan.id))
  for (const n of run.nodes) {
    if (!isLoopExec(n)) add(n)
    else for (const i of n.items) [...i.history.flatMap((h) => h.steps), ...i.steps].forEach(add)
  }
  return ids
}

export function listEntry(run: WorkflowRun): RunListEntry {
  const c = itemCounts(run)
  const open = outstanding(run)
  const cleanupLeft = open.filter((o) => o.cleanup).length
  return {
    id: run.id,
    workflowId: run.definition.id,
    name: run.definition.name,
    status: deriveStatus(run),
    createdAt: run.createdAt,
    endedAt: run.endedAt,
    items: c && { total: c.total, completed: c.completed, failed: c.failed, skipped: c.skipped, cancelled: c.cancelled, active: c.active, pending: c.pending },
    ...(() => {
      const w = runWarnings(run)
      return w.items + w.steps ? { warnings: w.items + w.steps } : {}
    })(),
    scanIds: scanIdsOf(run),
    outstanding: open.filter((o) => o.kind !== 'interrupted' && o.kind !== 'choose-items').length,
    ...(cleanupLeft ? { cleanupOutstanding: cleanupLeft } : {}),
    ...(loopOf(run)?.status === 'choosing' ? { choosing: true } : {})
  }
}

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  running: 'Running',
  pausing: 'Pausing',
  paused: 'Paused',
  'needs-attention': 'Needs attention',
  stopping: 'Stopping',
  completed: 'Completed',
  'completed-with-failures': 'Completed with failures',
  failed: 'Failed',
  stopped: 'Stopped',
  interrupted: 'Interrupted'
}

/** A run as the run view gets it. */
export interface RunView {
  run: WorkflowRun
  folder: string
  outstanding: Outstanding[]
  saveError?: string
  /** Secret parameters the run needs to continue that are not known (they are not kept when THOR UI ends). */
  missingSecrets: string[]
  /** The end of the output of each command that runs now (concealed), by `<item index or "run">:<step id>` (audit L-60). */
  liveOutput?: Record<string, { tail: string; bytes: number }>
}
