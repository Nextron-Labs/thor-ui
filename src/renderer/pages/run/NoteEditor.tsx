import { useEffect, useRef, useState } from 'react'
import { formatDateTimeZone } from '../../../shared/format'
import type { NoteState } from '../../../shared/types'
import { cleanError } from '../../lib/hooks'
import { deleteDraft, getDraft, noteSaved, setDraft } from '../../lib/noteDrafts'
import { useAsync } from '../../lib/useAsync'
import { Button } from '../../ui/Button'

/**
 * The analyst note of one finding. It is saved half a second after typing stops, when the field is left, when the finding is closed and
 * when the window goes. Whenever the text in the field is not the saved note the status says "Not saved", with a way to save it, so text
 * that only looks saved cannot happen; the text is kept as a draft (lib/noteDrafts.ts) until it is saved, also when the finding is closed.
 */
function Editor({ runId, seq, initial }: { runId: string; seq: number; initial: NoteState }) {
  const draft = getDraft(runId, initial.key)
  const [text, setText] = useState(() => draft?.text ?? initial.note?.text ?? '')
  const [savedText, setSavedText] = useState(initial.note?.text ?? '')
  const [savedAt, setSavedAt] = useState(initial.note?.updatedAt)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(draft?.error)
  const value = useRef(text)
  const saved = useRef(savedText)
  const at = useRef(initial.note?.updatedAt)
  const busy = useRef(false)
  const mounted = useRef(true)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const locked = !!initial.problem

  const save = async () => {
    if (busy.current || value.current === saved.current || locked) return
    busy.current = true
    const next = value.current
    if (mounted.current) setSaving(true)
    try {
      const result = await window.lab.setNote(runId, seq, initial.key, next, at.current)
      at.current = result.note?.updatedAt
      saved.current = next
      noteSaved(runId)
      if (value.current === next) deleteDraft(runId, initial.key)
      else setDraft({ runId, seq, key: initial.key, text: value.current, at: at.current })
      if (mounted.current) {
        setSavedText(next)
        setSavedAt(at.current)
        setError(undefined)
      }
    } catch (e) {
      const message = cleanError(e)
      // Kept with the reason, also when the editor is gone: the Findings tab says that a note was not saved (see useFailedNotes).
      setDraft({ runId, seq, key: initial.key, text: value.current, at: at.current, error: message })
      if (mounted.current) setError(message)
      return
    } finally {
      busy.current = false
      if (mounted.current) setSaving(false)
    }
    // Typed on while it was being saved: that is saved too.
    if (value.current !== saved.current) void save()
  }
  const saveRef = useRef(save)
  saveRef.current = save
  useEffect(
    () => () => {
      mounted.current = false
      clearTimeout(timer.current)
      void saveRef.current()
    },
    []
  )

  const dirty = text !== savedText
  const status = locked ? '' : saving ? 'Saving…' : dirty ? (error ? 'Not saved' : 'Not saved yet') : savedAt ? `Saved ${formatDateTimeZone(savedAt)}` : ''
  return (
    // The note is the reader's text, not the finding's: nothing in it can be filtered out (it is not searched).
    <section className="dsection" data-noselmenu>
      <h3 className="h2">Analyst note</h3>
      <p className="meta">
        Your assessment, separate from THOR's score and reasons. Saved with this scan. A handover includes it when the finding is marked relevant, or when you choose to include the findings with notes.
      </p>
      <label className="field__label" htmlFor={`note-${seq}`}>
        Note
      </label>
      <textarea
        id={`note-${seq}`}
        className="input analyst-note"
        rows={8}
        maxLength={10000}
        value={text}
        disabled={locked}
        onBlur={() => void save()}
        onChange={(e) => {
          const next = e.target.value
          setText(next)
          value.current = next
          if (next === saved.current) deleteDraft(runId, initial.key)
          else setDraft({ runId, seq, key: initial.key, text: next, at: at.current })
          clearTimeout(timer.current)
          timer.current = setTimeout(() => void saveRef.current(), 500)
        }}
      />
      <div className="note-actions">
        {/* Not switched off while there is nothing to save: a button that is switched off loses the keyboard focus. */}
        <Button size="sm" disabled={locked} onClick={() => void save()}>
          {error && dirty ? 'Try again' : 'Save note'}
        </Button>
        <span className={`meta${dirty && error ? ' status--err' : ''}`} role="status">
          {status}
        </span>
        <span className="meta">{text.length.toLocaleString()} / 10,000</span>
      </div>
      {locked && (
        <p className="status--err" role="alert">
          {initial.problem}
        </p>
      )}
      {initial.notice && <p className="meta">{initial.notice}</p>}
      {error && dirty && (
        <p className="status--err" role="alert">
          {error} The text stays here, unsaved, while THOR UI is open.
        </p>
      )}
    </section>
  )
}

/** `loaded`: the note, read already by the details together with the finding (see FindingPanel), so that the tab changes in one step. */
export function NoteEditor({ runId, seq, loaded }: { runId: string; seq: number; loaded?: NoteState }) {
  const state = useAsync(loaded ? null : () => window.lab.note(runId, seq), [runId, seq, !!loaded])
  const data = loaded ?? state.data
  if (!data && state.error) return <p role="alert" className="status--err">{state.error}</p>
  return data ? <Editor key={data.key} runId={runId} seq={seq} initial={data} /> : <p className="muted">Loading note…</p>
}
