import { FileText, FolderOpen, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ParamValue, WorkflowDefinition, WorkflowIssue, WorkflowParameter } from '../../../shared/workflow/types'
import { cleanError } from '../../lib/hooks'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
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
                    <input className="input input--sm input--mono" aria-label={`${c}, row ${r + 1}`} value={row[i] ?? ''} onChange={(e) => onChange(rows.map((x, j) => (j === r ? x.map((y, k) => (k === i ? e.target.value : y)) : x)))} />
                  </td>
                ))}
                <td>
                  <Button variant="ghost" size="sm" iconOnly icon={X} aria-label={`Remove row ${r + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== r))} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Button size="sm" icon={Plus} onClick={() => onChange([...rows, cols.map(() => '')])}>
          Add a row
        </Button>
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

/** Review or supply the parameters, then start. Values are not remembered here: the run keeps them (secrets excepted). */
export function StartDialog({ definition, onClose, onStarted }: { definition: WorkflowDefinition; onClose: () => void; onStarted: (runId: string) => void }) {
  const [values, setValues] = useState<Record<string, ParamValue>>(() => Object.fromEntries(definition.parameters.map((p) => [p.name, initial(p)])))
  const [issues, setIssues] = useState<WorkflowIssue[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [touched, setTouched] = useState(false)
  const first = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    first.current?.querySelector<HTMLElement>('input, textarea, button')?.focus()
    return () => opener?.focus?.()
  }, [])

  const start = async () => {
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
            onClose()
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
          <Button type="submit" variant="primary" loading={busy}>
            Start
          </Button>
        </div>
      </form>
    </>
  )
}
