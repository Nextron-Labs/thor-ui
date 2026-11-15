import { FileText, FolderOpen, History, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { formatShortDateTime } from '../../../shared/format'
import { pasteRows, valuesFromRun } from '../../../shared/workflow/params'
import type { ParamValue, WorkflowDefinition, WorkflowIssue, WorkflowParameter, WorkflowRun } from '../../../shared/workflow/types'
import { cleanError } from '../../lib/hooks'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Ic } from '../../ui/Ic'
import { commandsShort, WorkflowCommands } from './WorkflowCommands'

/** The value a parameter starts with in the form: its saved default, or empty. */
function initial(p: WorkflowParameter): ParamValue {
  if (p.type === 'list') return Array.isArray(p.default) ? (p.default as string[]) : []
  if (p.type === 'table') return Array.isArray(p.default) ? (p.default as string[][]).map((r) => [...r]) : [(p.columns ?? []).map(() => '')]
  return typeof p.default === 'string' ? p.default : ''
}

export function ParamInput({ p, value, onChange, error }: { p: WorkflowParameter; value: ParamValue; onChange: (v: ParamValue) => void; error?: string }) {
  const label = p.label || p.name
  if (p.type === 'list') {
    return (
      <Field label={label} optional={!p.required} help={p.description ?? 'One value per line.'} error={error}>
        {(a) => <textarea {...a} className="textarea" rows={4} value={(value as string[]).join('\n')} onChange={(e) => onChange(e.target.value.split('\n'))} />}
      </Field>
    )
  }
  if (p.type === 'table') {
    const rows = value as string[][]
    const cols = p.columns ?? []
    return (
      <fieldset className="wf-table">
        <legend className="field__label">
          {label}
          {!p.required && <span className="opt">(optional)</span>}
        </legend>
        {p.description && <div className="field__help">{p.description}</div>}
        <table className="table wf-table__grid">
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c} scope="col">
                  {c}
                </th>
              ))}
              <th scope="col">
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {cols.map((c, i) => (
                  <td key={c}>
                    <input
                      className="input input--sm input--mono"
                      aria-label={`${c}, row ${r + 1}`}
                      value={row[i] ?? ''}
                      onChange={(e) => onChange(rows.map((x, j) => (j === r ? x.map((y, k) => (k === i ? e.target.value : y)) : x)))}
                      onPaste={(e) => {
                        // Rows copied from a spreadsheet or a list fill the table from this cell on (audit L-56).
                        const next = pasteRows(rows, cols.length, e.clipboardData.getData('text'), { row: r, col: i })
                        if (!next) return
                        e.preventDefault()
                        onChange(next)
                      }}
                    />
                  </td>
                ))}
                <td>
                  <Button variant="ghost" size="sm" iconOnly icon={X} aria-label={`Remove row ${r + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== r))} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="wf-table__tools">
          <Button size="sm" icon={Plus} onClick={() => onChange([...rows, cols.map(() => '')])}>
            Add a row
          </Button>
          <span className="meta">Or paste rows into a cell: copied from a spreadsheet, or one row per line with the columns separated by commas or semicolons.</span>
        </div>
        {error && <div className="field__error">{error}</div>}
      </fieldset>
    )
  }
  return (
    <Field label={label} optional={!p.required} help={p.type === 'secret' ? 'Used for this run only and never saved. Commands get it as an input, and it is concealed in what THOR UI shows and writes.' : p.description} error={error}>
      {(a) => (
        <div className="input-row">
          <input {...a} className={`input ${p.type === 'path' ? 'input--mono' : ''}`} type={p.type === 'secret' ? 'password' : 'text'} autoComplete="off" value={value as string} onChange={(e) => onChange(e.target.value)} />
          {p.type === 'path' && (
            <>
              <Button icon={FolderOpen} aria-label={`Choose a folder for ${label}`} onClick={async () => {
                const dir = await window.lab.pickFolder(label)
                if (dir) onChange(dir)
              }}>
                Folder…
              </Button>
              <Button icon={FileText} aria-label={`Choose a file for ${label}`} onClick={async () => {
                const file = await window.lab.pickFile(label)
                if (file) onChange(file)
              }}>
                File…
              </Button>
            </>
          )}
        </div>
      )}
    </Field>
  )
}

/**
 * Review or supply the parameters, then start. The run keeps the values (secrets excepted); `prefill` fills them in from an earlier run (Start
 * again), and otherwise the last run of the workflow is offered to fill them in from (audit L-56: everything was typed again each time).
 */
export function StartDialog({
  definition,
  onClose,
  onStarted,
  prefill
}: {
  definition: WorkflowDefinition
  onClose: () => void
  onStarted: (runId: string) => void
  prefill?: { createdAt: string; params: WorkflowRun['params'] }
}) {
  const [values, setValues] = useState<Record<string, ParamValue>>(() => ({
    ...Object.fromEntries(definition.parameters.map((p) => [p.name, initial(p)])),
    ...(prefill ? valuesFromRun(definition, prefill.params) : {})
  }))
  const [issues, setIssues] = useState<WorkflowIssue[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [touched, setTouched] = useState(false)
  const [askDiscard, setAskDiscard] = useState(false)
  /** The last run of this workflow, to fill the form in from. */
  const [last, setLast] = useState<{ id: string; createdAt: string }>()
  const [filledFrom, setFilledFrom] = useState(prefill?.createdAt)
  /** Set before the first await: a second activation of Start (a double click, Enter held down) does not start a second run. */
  const starting = useRef(false)
  const first = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    first.current?.querySelector<HTMLElement>('input, textarea, button')?.focus()
    return () => opener?.focus?.()
  }, [])
  useEffect(() => {
    if (prefill || !definition.parameters.some((p) => p.type !== 'secret')) return
    let gone = false
    void window.lab.workflowRuns().then((runs) => {
      const r = runs.filter((x) => x.workflowId === definition.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
      if (!gone && r) setLast({ id: r.id, createdAt: r.createdAt })
    })
    return () => {
      gone = true
    }
  }, [definition, prefill])

  const fillFromLast = async () => {
    if (!last) return
    const view = await window.lab.workflowRun(last.id)
    if (!view) return setError('That run is no longer available.')
    setValues((v) => ({ ...v, ...valuesFromRun(definition, view.run.params) }))
    setFilledFrom(last.createdAt)
    setTouched(true)
  }

  const start = async () => {
    if (starting.current) return
    starting.current = true
    setBusy(true)
    setError(undefined)
    try {
      const params: Record<string, ParamValue> = {}
      const secrets: Record<string, string> = {}
      for (const p of definition.parameters) {
        const v = values[p.name]
        if (p.type === 'secret') secrets[p.name] = v as string
        else if (p.type === 'list') params[p.name] = (v as string[]).map((s) => s.trim()).filter(Boolean)
        else if (p.type === 'table') params[p.name] = (v as string[][]).filter((r) => r.some((c) => c.trim()))
        else params[p.name] = v
      }
      const r = await window.lab.startWorkflow(definition.id, params, secrets)
      if (r.runId) return onStarted(r.runId)
      setIssues(r.issues ?? [])
    } catch (e) {
      setError(cleanError(e))
    } finally {
      starting.current = false
      setBusy(false)
    }
  }

  const general = issues.filter((i) => !i.field?.startsWith('params.'))
  return (
    <>
      {/* A click beside the dialog closes it only while nothing has been typed: a host table must not vanish by accident. */}
      <div className="scrim scrim--dialog" onClick={() => !touched && onClose()} />
      <form
        className="dialog dialog--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-start-title"
        onSubmit={(e) => {
          e.preventDefault()
          void start()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            // What was typed (a host table) is not dropped by one key (audit L-75).
            if (touched) setAskDiscard(true)
            else onClose()
          }
          if (e.key === 'Tab') {
            // Keep focus inside the dialog.
            const f = e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])')
            const firstEl = f[0]
            const last = f[f.length - 1]
            if (e.shiftKey && document.activeElement === firstEl) {
              e.preventDefault()
              last.focus()
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault()
              firstEl.focus()
            }
          }
        }}
      >
        <h2 className="dialog__title" id="wf-start-title">
          Start “{definition.name}”
        </h2>
        <div className="wf-start" ref={first}>
          {/* What it runs, at every start (audit M-47). */}
          <details className="wf-details">
            <summary>What it runs: {commandsShort(definition)}</summary>
            <WorkflowCommands def={definition} />
          </details>
          {definition.parameters.length === 0 ? <p className="muted">This workflow has no parameters. It starts with the steps as they are saved.</p> : <p className="muted">The run keeps these values and the steps as they are now. Editing the workflow later does not change it.</p>}
          {filledFrom ? (
            <p className="meta wf-start__from">
              <Ic as={History} size={14} /> Filled in with the values of the run of {formatShortDateTime(filledFrom)}
              {definition.parameters.some((p) => p.type === 'secret') ? '; secrets are not kept with a run, enter them again' : ''}.
            </p>
          ) : (
            last && (
              <p className="wf-start__from">
                <Button size="sm" variant="ghost" icon={History} onClick={() => void fillFromLast()}>
                  Fill in the values of the run of {formatShortDateTime(last.createdAt)}
                </Button>
              </p>
            )
          )}
          {definition.parameters.map((p) => (
            <ParamInput
              key={p.name}
              p={p}
              value={values[p.name]}
              onChange={(v) => {
                setTouched(true)
                setValues((x) => ({ ...x, [p.name]: v }))
              }}
              error={issues.find((i) => i.field === `params.${p.name}`)?.message}
            />
          ))}
          {general.length > 0 && (
            <div className="banner banner--error" role="alert">
              <div className="banner__body">
                <div className="banner__title">The workflow cannot start yet</div>
                <ul className="wf-issues">
                  {general.map((i, n) => (
                    <li key={n}>{i.message}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          {error && <div className="field__error">{error}</div>}
        </div>
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <Button type="submit" variant="primary" loading={busy} disabled={busy}>
            Start
          </Button>
        </div>
      </form>
      {askDiscard && (
        <ConfirmDialog
          title="Discard what you typed?"
          confirmLabel="Discard"
          cancelLabel="Keep editing"
          onClose={() => setAskDiscard(false)}
          onConfirm={() => {
            setAskDiscard(false)
            onClose()
          }}
        >
          The values typed for this start are lost.
        </ConfirmDialog>
      )}
    </>
  )
}
