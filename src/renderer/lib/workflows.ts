import { CircleAlert, CircleCheck, CircleDashed, CircleOff, CirclePause, CircleX, Clock, Hand, ListChecks, LoaderCircle, CircleMinus, Unplug, type LucideIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { waitingForYou, type RunView } from '../../shared/workflow/status'
import type { ExecStatus, ItemStatus, RunListEntry, RunStatus, ShellInfo } from '../../shared/workflow/types'
import { cleanError } from './hooks'

/** Workflow runs, kept current while the page shows them. */
export function useWorkflowRuns() {
  const [runs, setRuns] = useState<RunListEntry[]>([])
  const [loaded, setLoaded] = useState(false)
  const reload = useCallback(async () => {
    setRuns(await window.lab.workflowRuns())
    setLoaded(true)
  }, [])
  useEffect(() => {
    void reload()
    return window.lab.onWorkflowUpdate((e) => setRuns((list) => [e, ...list.filter((r) => r.id !== e.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt))))
  }, [reload])
  return { runs, loaded, reload }
}

/**
 * How many workflow runs wait for the person (audit M-46), for the navigation and the window title. Only the number is state: run updates
 * come often (a running command's output once a second), and the whole window must not be drawn again for each. `again` reads the list anew
 * (after the runs have been restored).
 */
export function useWaitingRuns(again: unknown) {
  const [count, setCount] = useState(0)
  useEffect(() => {
    const waits = new Map<string, boolean>()
    const apply = () => setCount([...waits.values()].filter(Boolean).length)
    const take = (e: RunListEntry) => waits.set(e.id, waitingForYou([e]).length > 0)
    let gone = false
    void window.lab.workflowRuns().then((list) => {
      if (gone) return
      for (const e of list) if (!waits.has(e.id)) take(e)
      apply()
    })
    const off = window.lab.onWorkflowUpdate((e) => {
      take(e)
      apply()
    })
    return () => {
      gone = true
      off()
    }
  }, [again])
  return count
}

/** One run with all its detail, read again when it changes (at most a few times a second). */
export function useWorkflowRun(id: string) {
  const [view, setView] = useState<RunView | undefined>()
  const [error, setError] = useState<string>()
  const [loaded, setLoaded] = useState(false)
  const pending = useRef<number | undefined>(undefined)
  const load = useCallback(async () => {
    try {
      setView(await window.lab.workflowRun(id))
      setError(undefined)
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setLoaded(true)
    }
  }, [id])
  useEffect(() => {
    void load()
    const off = window.lab.onWorkflowUpdate((e) => {
      if (e.id !== id || pending.current !== undefined) return
      pending.current = window.setTimeout(() => {
        pending.current = undefined
        void load()
      }, 250)
    })
    return () => {
      off()
      if (pending.current !== undefined) window.clearTimeout(pending.current)
    }
  }, [id, load])
  return { view, error, loaded, reload: load }
}

export function useShells() {
  const [shells, setShells] = useState<ShellInfo[]>([])
  const refresh = useCallback(async (again = false) => setShells(await window.lab.shells(again)), [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  return { shells, refresh }
}

export const RUN_STATUS: Record<RunStatus, { label: string; tone: string; icon: LucideIcon; spin?: boolean }> = {
  running: { label: 'Running', tone: 'accent', icon: LoaderCircle, spin: true },
  pausing: { label: 'Pausing', tone: 'accent', icon: LoaderCircle, spin: true },
  paused: { label: 'Paused', tone: '', icon: CirclePause },
  'needs-attention': { label: 'Needs attention', tone: 'warning', icon: Hand },
  stopping: { label: 'Stopping', tone: 'accent', icon: LoaderCircle, spin: true },
  completed: { label: 'Completed', tone: 'success', icon: CircleCheck },
  'completed-with-failures': { label: 'Completed with failures', tone: 'warning', icon: CircleAlert },
  failed: { label: 'Failed', tone: 'alert', icon: CircleX },
  stopped: { label: 'Stopped', tone: '', icon: CircleOff },
  interrupted: { label: 'Interrupted', tone: 'warning', icon: Unplug }
}

/** Shown instead of "Needs attention" while a run waits for its items to be chosen. */
export const CHOOSING: { label: string; tone: string; icon: LucideIcon; spin?: boolean } = { label: 'Choose the items', tone: 'accent', icon: ListChecks }

export const ITEM_STATUS: Record<ItemStatus, { label: string; tone: string; icon: LucideIcon; spin?: boolean }> = {
  pending: { label: 'Pending', tone: '', icon: Clock },
  active: { label: 'Active', tone: 'accent', icon: LoaderCircle, spin: true },
  attention: { label: 'Needs attention', tone: 'warning', icon: Hand },
  'cleaning-up': { label: 'Cleaning up', tone: 'accent', icon: LoaderCircle, spin: true },
  completed: { label: 'Completed', tone: 'success', icon: CircleCheck },
  failed: { label: 'Failed', tone: 'alert', icon: CircleX },
  skipped: { label: 'Skipped', tone: 'warning', icon: CircleMinus },
  cancelled: { label: 'Stopped', tone: '', icon: CircleOff },
  'not-run': { label: 'Not run', tone: '', icon: CircleDashed }
}

export const EXEC_STATUS: Record<ExecStatus, { label: string; tone: string; icon: LucideIcon; spin?: boolean }> = {
  pending: { label: 'Pending', tone: '', icon: Clock },
  waiting: { label: 'Waiting', tone: 'accent', icon: Clock },
  running: { label: 'Running', tone: 'accent', icon: LoaderCircle, spin: true },
  'retry-wait': { label: 'Retrying soon', tone: 'warning', icon: Clock },
  succeeded: { label: 'Succeeded', tone: 'success', icon: CircleCheck },
  failed: { label: 'Failed', tone: 'alert', icon: CircleX },
  blocked: { label: 'Could not start', tone: 'alert', icon: CircleOff },
  skipped: { label: 'Skipped', tone: '', icon: CircleMinus },
  cancelled: { label: 'Cancelled', tone: '', icon: CircleOff },
  uncertain: { label: 'Outcome unknown', tone: 'warning', icon: CircleAlert },
  'not-needed': { label: 'Not needed', tone: '', icon: CircleDashed }
}

/** A cleanup step that waits for a value or for a command to be confirmed as ended: held back, not failed. */
export const ON_HOLD = { label: 'On hold', tone: 'warning', icon: Clock }

/** What an attempt's outcome means, in words. */
export const ATTEMPT_OUTCOME: Record<string, string> = {
  succeeded: 'succeeded',
  failed: 'failed',
  cancelled: 'stopped',
  uncertain: 'outcome unknown',
  'not-launched': 'did not start',
  interrupted: 'THOR UI closed during it',
  'timed-out': 'ended at its time limit'
}

export const isRunActive = (s: RunStatus) => s === 'running' || s === 'pausing' || s === 'stopping'
