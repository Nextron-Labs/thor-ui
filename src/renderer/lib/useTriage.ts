import { useCallback, useEffect, useRef, useState } from 'react'
import type { AddFilterResult, TriageState } from '../../shared/types'

export interface Triage {
  /** What the reader has decided about this scan (exclusion filters, relevant findings). Null until the main process has answered. */
  state: TriageState | null
  /** Hides every finding that contains the text. */
  addFilter(text: string): Promise<AddFilterResult>
  removeFilter(id: string): Promise<void>
  clearFilters(): Promise<void>
  /** Marks a finding (by its number in the scan) relevant, or takes the mark off. */
  setRelevant(seq: number, on: boolean): Promise<void>
}

/**
 * The triage decisions of one scan. They live in the main process, which applies them to every finding of the scan and saves them with
 * it; this keeps the latest answer, whose `rev` tells the list when it has to be read again.
 * While findings arrive the numbers in the answer (how many each filter hides) change without any decision, so it is read again then.
 */
export function useTriage(runId: string, findings: number): Triage {
  const [state, setState] = useState<TriageState | null>(null)
  const current = useRef(runId)
  current.current = runId

  const take = useCallback((id: string, s: TriageState | undefined) => {
    // An answer about another scan, or one that is older than what is shown, is dropped.
    if (s && id === current.current) setState((prev) => (prev && s.rev < prev.rev ? prev : s))
  }, [])

  useEffect(() => {
    setState(null)
    window.lab.triage(runId).then((s) => take(runId, s), () => undefined)
  }, [runId, take])

  const hasFilters = (state?.filters.length ?? 0) > 0
  const lastLook = useRef(0)
  useEffect(() => {
    if (!hasFilters) return
    // At most once a second, however often findings arrive: the timer is set again with each new finding, but always for the same moment.
    const t = window.setTimeout(() => {
      lastLook.current = Date.now()
      window.lab.triage(runId).then((s) => take(runId, s), () => undefined)
    }, Math.max(0, 1000 - (Date.now() - lastLook.current)))
    return () => window.clearTimeout(t)
  }, [findings, hasFilters, runId, take])

  const addFilter = useCallback(
    async (text: string) => {
      const r = await window.lab.addFilter(runId, text)
      take(runId, r.state)
      return r
    },
    [runId, take]
  )
  const removeFilter = useCallback(async (id: string) => take(runId, await window.lab.removeFilter(runId, id)), [runId, take])
  const clearFilters = useCallback(async () => take(runId, await window.lab.clearFilters(runId)), [runId, take])
  const setRelevant = useCallback(async (seq: number, on: boolean) => take(runId, await window.lab.setRelevant(runId, seq, on)), [runId, take])

  return { state, addFilter, removeFilter, clearFilters, setRelevant }
}
