import { useSyncExternalStore } from 'react'

/**
 * Analyst notes that are typed but not saved yet, for every scan, outside the note editor: the editor goes away when the finding is closed
 * or another one is opened, and its text must not go with it. A draft is here from the first key press until the text is saved (or is the
 * saved text again). One whose save failed carries the reason: the Findings tab says so above the list, so a failure is not lost when
 * the editor is gone. When the window goes, every draft is saved while the page waits (see flushOnUnload).
 */
export interface NoteDraft {
  runId: string
  seq: number
  key: string
  text: string
  /** The time of the saved note the text was typed over (the main process refuses a save over a note that changed since). */
  at?: string
  /** Why the last save failed. */
  error?: string
}

const drafts = new Map<string, NoteDraft>()
const listeners = new Set<() => void>()
let version = 0
const id = (runId: string, key: string) => `${runId}\u0000${key}`
const changed = () => {
  version++
  for (const l of listeners) l()
}

export const getDraft = (runId: string, key: string): NoteDraft | undefined => drafts.get(id(runId, key))
export function setDraft(d: NoteDraft) {
  drafts.set(id(d.runId, d.key), d)
  changed()
}
export function deleteDraft(runId: string, key: string) {
  if (drafts.delete(id(runId, key))) changed()
}

/** Who wants to know that a note of a scan was saved (the list marks the findings with notes: see useTriage). */
const savedListeners = new Set<(runId: string) => void>()
export function onNoteSaved(cb: (runId: string) => void) {
  savedListeners.add(cb)
  return () => {
    savedListeners.delete(cb)
  }
}
export const noteSaved = (runId: string) => {
  for (const l of savedListeners) l(runId)
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
let cacheKey = ''
let cache: NoteDraft[] = []
/** The notes of a scan whose last save failed, in the order they were typed. */
export function useFailedNotes(runId: string): NoteDraft[] {
  return useSyncExternalStore(subscribe, () => {
    const k = `${version}\u0000${runId}`
    if (k !== cacheKey) {
      cacheKey = k
      cache = [...drafts.values()].filter((d) => d.runId === runId && d.error)
    }
    return cache
  })
}

/**
 * The window is going (closed, or reloaded): the drafts are saved now, while the page waits, because nothing asynchronous finishes after
 * this. A save that fails here has no one left to tell; it is written to the application's log by the main process.
 */
function flushOnUnload() {
  if (drafts.size === 0) return
  try {
    window.lab.flushNotes([...drafts.values()].map(({ runId, seq, key, text, at }) => ({ id: runId, seq, key, text, at })))
  } catch {
    /* the main process is gone already */
  }
}
if (typeof window !== 'undefined') window.addEventListener('beforeunload', flushOnUnload)
