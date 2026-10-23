import { useEffect, useRef, useState } from 'react'
import type { NoteState } from '../../../shared/types'
import { useAsync } from '../../lib/useAsync'
import { Button } from '../../ui/Button'

// Retain unsaved text when a user changes findings after a failed write.
const drafts = new Map<string, string>()

function Editor({ runId, seq, initial }: { runId: string; seq: number; initial: NoteState }) {
  const draftKey = `${runId}:${initial.key}`
  const [text, setText] = useState(() => drafts.get(draftKey) ?? initial.note?.text ?? '')
  const [status, setStatus] = useState('')
  const [error, setError] = useState(initial.problem)
  const value = useRef(text)
  const saved = useRef(initial.note?.text ?? '')
  const at = useRef(initial.note?.updatedAt)
  const busy = useRef(false)
  const mounted = useRef(true)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const save = async () => {
    if (busy.current || value.current === saved.current || initial.problem) return
    busy.current = true
    const next = value.current
    if (mounted.current) { setStatus('Saving…'); setError(undefined) }
    try {
      const result = await window.lab.setNote(runId, seq, initial.key, next, at.current)
      at.current = result.note?.updatedAt
      saved.current = next
      if (next === value.current) drafts.delete(draftKey)
      if (mounted.current) setStatus('Saved')
      busy.current = false
      if (value.current !== saved.current) void save()
    } catch (e) {
      busy.current = false
      if (mounted.current) { setStatus('Not saved'); setError((e as Error).message) }
    }
  }
  const saveRef = useRef(save)
  saveRef.current = save
  useEffect(() => () => {
    mounted.current = false
    clearTimeout(timer.current)
    void saveRef.current()
  }, [])

  return <section className="dsection">
    <h3 className="h2">Analyst note</h3>
    <p className="meta">Your assessment, separate from THOR's score and reasons. Saved with this scan and included when this finding is exported.</p>
    <label className="field__label" htmlFor={`note-${seq}`}>Note</label>
    <textarea id={`note-${seq}`} className="input analyst-note" rows={8} maxLength={10000} value={text} disabled={!!initial.problem}
      onBlur={() => void save()} onChange={e => {
        const next = e.target.value
        setText(next); value.current = next; drafts.set(draftKey, next); setStatus('Not saved yet')
        clearTimeout(timer.current)
        timer.current = setTimeout(() => void saveRef.current(), 500)
      }} />
    <div className="note-actions"><Button size="sm" disabled={!!initial.problem} onClick={() => void save()}>Save note</Button><span className="meta" role="status">{status}</span><span className="meta">{text.length.toLocaleString()} / 10,000</span></div>
    {error && <p className="status--err" role="alert">{error} Your unsaved text is kept while the app remains open.</p>}
  </section>
}

export function NoteEditor({ runId, seq }: { runId: string; seq: number }) {
  const state = useAsync(() => window.lab.note(runId, seq), [runId, seq])
  if (state.error) return <p role="alert" className="status--err">{state.error}</p>
  return state.data ? <Editor key={state.data.key} runId={runId} seq={seq} initial={state.data} /> : <p className="muted">Loading note…</p>
}
