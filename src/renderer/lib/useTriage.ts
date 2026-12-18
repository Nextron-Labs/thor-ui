import { useCallback, useEffect, useRef, useState } from 'react'
import type { AddFilterResult, FilterImportResult, RuleChangeResult, TriageState } from '../../shared/types'
import { onNoteSaved } from './noteDrafts'

export interface Triage {
  /** What the reader has decided about this scan (exclusion filters, relevant findings). Null until the main process has answered. */
  state: TriageState | null
  /** Hides every finding that contains the text. */
  addFilter(text: string): Promise<AddFilterResult>
  removeFilter(id: string): Promise<TriageState | undefined>
  clearFilters(): Promise<TriageState | undefined>
  /** Removes several filters in one step (the Undo of an import). */
  removeFilters(ids: string[]): Promise<TriageState | undefined>
  /** Adds the filters of a filter set that was read and previewed (see FilterImportPreview). */
  applyImport(token: string): Promise<FilterImportResult>
  /** The Undo of an import: removes its filters and activates its rules again, in one step. */
  undoImport(ids: string[], keys: string[]): Promise<TriageState | undefined>
  /** Deactivates rules (by key): a finding is hidden when every rule that matched it is deactivated. */
  deactivateRules(list: { key: string; createdAt?: string }[]): Promise<RuleChangeResult>
  activateRules(keys: string[]): Promise<RuleChangeResult>
  /**
   * Marks a finding (by its number in the scan, and its key when the page has it) relevant, or takes the mark off. Answers why it was
   * refused, when it was.
   */
  setRelevant(seq: number, on: boolean, key?: string): Promise<string | undefined>
  /** Tries again to save decisions that could not be saved. */
  retry(): Promise<void>
}

/**
 * Every page that shows the decisions of a scan (the Findings and the Matching rules tab) gets the answers to the others' decisions too: a
 * rule deactivated in one is hidden in the other at once.
 */
const listeners = new Set<(id: string, s: TriageState) => void>()

/**
 * The triage decisions of one scan. They live in the main process, which applies them to every finding of the scan and saves them with
 * it; this keeps the latest answer, whose `rev` tells the list when it has to be read again.
 * While findings arrive the numbers in the answer (how many each filter hides) change without any decision, so it is read again then.
 */
export function useTriage(runId: string, findings: number): Triage {
  const [state, setState] = useState<TriageState | null>(null)
  const current = useRef(runId)
  current.current = runId

  const keep = useCallback((id: string, s: TriageState) => {
    // An answer about another scan, or one that is older than what is shown, is dropped.
    if (id === current.current) setState((prev) => (prev && s.rev < prev.rev ? prev : s))
  }, [])
  useEffect(() => {
    listeners.add(keep)
    return () => void listeners.delete(keep)
  }, [keep])
  const take = useCallback((id: string, s: TriageState | undefined) => {
    if (s) for (const l of listeners) l(id, s)
  }, [])

  useEffect(() => {
    setState(null)
    window.lab.triage(runId).then((s) => take(runId, s), () => undefined)
  }, [runId, take])
  // A note saved or emptied changes which findings have one: the list reads its rows again (the revision changed).
  useEffect(() => onNoteSaved((id) => id === runId && void window.lab.triage(runId).then((s) => take(runId, s), () => undefined)), [runId, take])

  const hasFilters = (state?.filters.length ?? 0) > 0 || (state?.rules.length ?? 0) > 0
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
  const removeFilter = useCallback(
    async (id: string) => {
      const s = await window.lab.removeFilter(runId, id)
      take(runId, s)
      return s
    },
    [runId, take]
  )
  const clearFilters = useCallback(async () => {
    const s = await window.lab.clearFilters(runId)
    take(runId, s)
    return s
  }, [runId, take])
  const setRelevant = useCallback(
    async (seq: number, on: boolean, key?: string) => {
      const s = await window.lab.setRelevant(runId, seq, on, key)
      take(runId, s)
      return s?.refused
    },
    [runId, take]
  )
  const removeFilters = useCallback(
    async (ids: string[]) => {
      const s = await window.lab.removeFilters(runId, ids)
      take(runId, s)
      return s
    },
    [runId, take]
  )
  const applyImport = useCallback(
    async (token: string) => {
      const r = await window.lab.applyFilterImport(runId, token)
      take(runId, r.state)
      return r
    },
    [runId, take]
  )
  const undoImport = useCallback(
    async (ids: string[], keys: string[]) => {
      const s = await window.lab.undoFilterImport(runId, ids, keys)
      take(runId, s)
      return s
    },
    [runId, take]
  )
  const deactivateRules = useCallback(
    async (list: { key: string; createdAt?: string }[]) => {
      const r = await window.lab.deactivateRules(runId, list)
      take(runId, r.state)
      return r
    },
    [runId, take]
  )
  const activateRules = useCallback(
    async (keys: string[]) => {
      const r = await window.lab.activateRules(runId, keys)
      take(runId, r.state)
      return r
    },
    [runId, take]
  )
  const retry = useCallback(async () => take(runId, await window.lab.retryTriage(runId)), [runId, take])

  return { state, addFilter, removeFilter, clearFilters, removeFilters, applyImport, undoImport, deactivateRules, activateRules, setRelevant, retry }
}
