import { CircleAlert, Plus, TriangleAlert, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { plural } from '../../../shared/format'
import { parseTemplate, refName } from '../../../shared/workflow/refs'
import { collectionsFor, itemShape, scopeFor } from '../../../shared/workflow/scope'
import { isCleanup, placedSteps, STEP_TYPES, stepOutputs, templateFields } from '../../../shared/workflow/steps'
import type { CleanupStep, ForEachNode, Outcome, ParamType, ShellInfo, Step, WorkflowDefinition, WorkflowIssue, WorkflowParameter } from '../../../shared/workflow/types'
import { IDENT, KEY, RESERVED_KEYS } from '../../../shared/workflow/validate'
import { Button } from '../../ui/Button'
import { Checkbox, Field } from '../../ui/Field'
import { Ic } from '../../ui/Ic'
import { CommandForm, errFor, FindForm, InputListForm, NumberField, PublishForm, ScanForm, useThreadShare } from './forms'
import { STEP_ICONS } from './icons'

function IssueList({ issues }: { issues: WorkflowIssue[] }) {
  if (!issues.length) return null
  return (
    <ul className="wf-panel-issues" aria-label="Problems of this step">
      {issues.map((i, n) => (
        <li key={n} className={i.severity === 'error' ? 'status--err' : 'status--warn'}>
          <Ic as={i.severity === 'error' ? CircleAlert : TriangleAlert} size={14} />
          <span>{i.message}</span>
        </li>
      ))}
    </ul>
  )
}

/** The key, edited as text and applied when it is valid and unique: every reference to it follows. */
function KeyField({ value, taken, onRename, error }: { value: string; taken: string[]; onRename: (k: string) => void; error?: string }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const problem = !KEY.test(text) ? 'Start with a letter; use letters, digits, - and _.' : RESERVED_KEYS.includes(text.toLowerCase()) ? `“${text}” is the name of each item's work folder. Choose another.` : text !== value && taken.includes(text) ? 'Another step has this key.' : undefined
  return (
    <Field label="Key" help="Later steps refer to this step's values as steps.<key>.<output>. Changing it updates those references." error={problem ?? error}>
      {(a) => <input {...a} className="input input--mono" value={text} spellCheck={false} onChange={(e) => setText(e.target.value)} onBlur={() => (!problem && text !== value ? onRename(text) : setText(value))} />}
    </Field>
  )
}

const WHEN: { value: Outcome; label: string }[] = [
  { value: 'success', label: 'After success' },
  { value: 'failure', label: 'After a failure (also when the item was skipped)' },
  { value: 'cancelled', label: 'After Stop' }
]

export function StepPanel({
  def,
  step,
  issues,
  shells,
  onCheckShells,
  onChange,
  onRename
}: {
  def: WorkflowDefinition
  step: Step | CleanupStep
  issues: WorkflowIssue[]
  shells: ShellInfo[]
  /** Looks for the shells again (one was installed after THOR UI started). */
  onCheckShells?: () => Promise<void>
  onChange: (mutate: (s: Step | CleanupStep) => void) => void
  onRename: (from: string, to: string) => void
}) {
  const scope = scopeFor(def, step.id)
  const placed = placedSteps(def).find((p) => p.step.id === step.id)!
  const inLoop = placed.section === 'loop'
  const cleanup = isCleanup(step)
  const info = STEP_TYPES[step.kind]
  const taken = [...placedSteps(def).map((p) => p.step.key), ...def.steps.filter((n) => n.kind === 'for-each').map((n) => n.key)]
  const used = [...new Set(templateFields(step).flatMap((f) => parseTemplate(f.value).refs.map((r) => refName(r))))]
  const outputs = stepOutputs(step, def.parameters)
  const props = { def, scope, issues, change: onChange as never }
  const undoable = cleanup ? (placed.section === 'loop-cleanup' ? placed.loop!.steps : def.steps.filter((n): n is Step => n.kind !== 'for-each')) : []
  return (
    <div className="wf-panel">
      <div className="wf-panel__type">
        <Ic as={STEP_ICONS[step.kind]} size={16} />
        <span className="wf-type">{info.label}</span>
        <span className="meta">{cleanup ? (placed.section === 'loop-cleanup' ? 'Cleanup for each item' : 'Workflow cleanup') : inLoop ? 'Runs for each item' : 'Runs once'}</span>
      </div>
      {step.kind === 'command' && <p className="field__help">THOR UI runs your command as it is. It does not know what the command does: the title is your name for it.</p>}
      <IssueList issues={issues} />
      <Field label="Title" error={errFor(issues, 'title')}>
        {(a) => <input {...a} className="input" value={step.title} onChange={(e) => onChange((s) => void (s.title = e.target.value))} />}
      </Field>
      <Field label="Description" optional>
        {(a) => <textarea {...a} className="textarea wf-desc-input" rows={2} value={step.description ?? ''} onChange={(e) => onChange((s) => void (s.description = e.target.value || undefined))} />}
      </Field>
      <KeyField value={step.key} taken={taken} onRename={(k) => onRename(step.key, k)} error={errFor(issues, 'key')} />

      <section className="wf-panel__section" aria-label="Configuration">
        <h3 className="h3">Configuration</h3>
        {step.kind === 'command' && <CommandForm {...props} step={step} shells={shells} onCheckShells={onCheckShells} />}
        {step.kind === 'thor-scan' && <ScanForm {...props} step={step} />}
        {(step.kind === 'find-files' || step.kind === 'find-folders') && <FindForm {...props} step={step} />}
        {step.kind === 'input-list' && <InputListForm {...props} step={step} />}
        {step.kind === 'publish-reports' && <PublishForm {...props} step={step} />}
      </section>

      <section className="wf-panel__section" aria-label="Inputs and outputs">
        <h3 className="h3">Uses and produces</h3>
        <dl className="kv wf-kv">
          <dt>Uses</dt>
          <dd>{used.length ? used.map((u) => <code key={u} className="wf-ref">{u}</code>) : <span className="faint">No workflow values</span>}</dd>
          <dt>Produces</dt>
          <dd>{outputs.length ? outputs.map((o) => <code key={o.name} className="wf-ref" title={o.label}>steps.{step.key}.{o.name}</code>) : <span className="faint">No values</span>}</dd>
        </dl>
      </section>

      {cleanup ? (
        <section className="wf-panel__section" aria-label="When it runs">
          <h3 className="h3">When it runs</h3>
          {WHEN.map((w) => (
            <Checkbox key={w.value} checked={step.when.includes(w.value)} label={w.label} onChange={(on) => onChange((s) => void ((s as CleanupStep).when = on ? [...(s as CleanupStep).when, w.value] : (s as CleanupStep).when.filter((x) => x !== w.value)))} />
          ))}
          {errFor(issues, 'when') && <div className="field__error">{errFor(issues, 'when')}</div>}
          <fieldset className="wf-group">
            <legend className="field__label">Undoes</legend>
            <p className="field__help">The step runs only when one of these was started (a mount that failed half way may still need undoing). With none chosen it runs whenever its conditions apply and its values are there.</p>
            {undoable.map((u) => (
              <Checkbox key={u.id} checked={step.undoes.includes(u.key)} label={u.title} onChange={(on) => onChange((s) => void ((s as CleanupStep).undoes = on ? [...(s as CleanupStep).undoes, u.key] : (s as CleanupStep).undoes.filter((k) => k !== u.key)))} />
            ))}
          </fieldset>
          <p className="field__help">A value of a step that did not produce it keeps the cleanup from running, and it is listed as outstanding. Write {'{{ steps.mount.dir ?? "" }}'} where a missing value is fine.</p>
        </section>
      ) : null}

      <section className="wf-panel__section" aria-label="When it fails">
        <h3 className="h3">When it fails</h3>
        <div className="wf-row">
          <NumberField label="Retries" min={0} max={10} value={step.retry.count} error={errFor(issues, 'retry')} onChange={(n) => onChange((s) => void (s.retry.count = n))} />
          <NumberField label="Seconds between attempts" min={0} max={3600} value={step.retry.delaySec} onChange={(n) => onChange((s) => void (s.retry.delaySec = n))} />
        </div>
        {cleanup ? (
          <p className="field__help">When its retries are used up, a cleanup step is listed as outstanding with its error, and can be retried on its own. The other cleanup steps still run.</p>
        ) : (
          <Field label="If it fails" help={step.retry.count > 0 ? `After ${plural(step.retry.count, 'retry', 'retries')} that failed as well.` : undefined} error={errFor(issues, 'onFailure')}>
            {(a) => (
              <select {...a} className="select" value={step.onFailure} onChange={(e) => onChange((s) => void (s.onFailure = e.target.value as Step['onFailure']))}>
                {inLoop && <option value="skip-item">Skip the item and go on with the next (its cleanup runs)</option>}
                <option value="pause">Wait for me (the item keeps what it prepared)</option>
                <option value="stop">{inLoop ? 'Stop the workflow: no other item starts' : 'Stop the workflow'}</option>
              </select>
            )}
          </Field>
        )}
      </section>
    </div>
  )
}

export function LoopPanel({ def, loop, issues, onChange, onRename }: { def: WorkflowDefinition; loop: ForEachNode; issues: WorkflowIssue[]; onChange: (mutate: (n: ForEachNode) => void) => void; onRename: (from: string, to: string) => void }) {
  const collections = collectionsFor(def, loop)
  const shape = itemShape(def, loop)
  const taken = [...placedSteps(def).map((p) => p.step.key)]
  // How many items at once meets the limit of scans at a time and the CPU budget, in numbers for this computer.
  const share = useThreadShare(loop.maxActive)
  const hasScan = loop.steps.some((s) => s.kind === 'thor-scan')
  const atOnceHelp = !hasScan
    ? 'Steps of different items run side by side; work folders and commands count too.'
    : loop.maxActive <= 1
      ? `One item after the other: its scan gets the whole CPU budget (${share.budget} threads).`
      : loop.maxActive > share.maxConcurrent
        ? `Settings allows ${plural(share.maxConcurrent, 'scan')} at a time, so ${share.maxConcurrent === 1 ? 'only one item is scanned' : `only ${share.maxConcurrent} items are scanned`} at once; the others are prepared and wait for a slot. Each scan gets ${share.perScan} of the ${share.budget} threads.`
        : `Up to ${loop.maxActive} items are prepared and scanned at once, and each scan gets ${share.perScan} of the ${share.budget} threads of the CPU budget.`
  return (
    <div className="wf-panel">
      <div className="wf-panel__type">
        <span className="wf-type">For each item</span>
        <span className="meta">Repeats its steps for every item of a list</span>
      </div>
      <IssueList issues={issues} />
      <Field label="Title" error={errFor(issues, 'title')}>
        {(a) => <input {...a} className="input" value={loop.title} onChange={(e) => onChange((n) => void (n.title = e.target.value))} />}
      </Field>
      <KeyField value={loop.key} taken={taken} onRename={(k) => onRename(loop.key, k)} error={errFor(issues, 'key')} />
      <Field label="Items" help="A list parameter, or a list an earlier step produces (files found, folders, rows)." error={errFor(issues, 'collection')}>
        {(a) => (
          <select {...a} className="select" value={loop.collection} onChange={(e) => onChange((n) => void (n.collection = e.target.value))}>
            <option value="">Choose a list…</option>
            {collections.map((c) => (
              <option key={c.path} value={`{{ ${c.path} }}`}>
                {c.from}: {c.label}
              </option>
            ))}
            {loop.collection && !collections.some((c) => `{{ ${c.path} }}` === loop.collection) && <option value={loop.collection}>{loop.collection}</option>}
          </select>
        )}
      </Field>
      {shape?.kind === 'record' && (
        <Field label="Name the items by" help="Shown for each item in the run." error={errFor(issues, 'labelField')}>
          {(a) => (
            <select {...a} className="select" value={loop.labelField ?? ''} onChange={(e) => onChange((n) => void (n.labelField = e.target.value || undefined))}>
              <option value="">Automatic</option>
              {(shape.fields ?? []).map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      <div className="wf-row">
        <NumberField label="Items at the same time" min={1} max={16} value={loop.maxActive} help={atOnceHelp} error={errFor(issues, 'maxActive')} onChange={(v) => onChange((n) => void (n.maxActive = v))} />
        <NumberField label="Most items" min={1} max={100000} value={loop.maxItems} help="A longer list fails the step." error={errFor(issues, 'maxItems')} onChange={(v) => onChange((n) => void (n.maxItems = v))} />
      </div>
      <Checkbox checked={loop.confirmItems} onChange={(v) => onChange((n) => void (n.confirmItems = v))} label="Let me choose the items before they are processed" help="The run stops once the items are known and shows them as a list to tick." />
    </div>
  )
}

const PARAM_TYPES: { value: ParamType; label: string }[] = [
  { value: 'text', label: 'Text' },
  { value: 'path', label: 'Folder or file' },
  { value: 'list', label: 'List (one value per line)' },
  { value: 'table', label: 'Table (rows with columns)' },
  { value: 'secret', label: 'Secret (asked for at every start, never saved)' }
]

/** A text that is applied when leaving the field (a parameter name, a list of columns), and follows the definition when it changes. */
function CommitField({ label, value, onCommit, help, mono, check }: { label: string; value: string; onCommit: (v: string) => void; help?: string; mono?: boolean; check?: (v: string) => string | undefined }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const problem = check?.(text)
  return (
    <Field label={label} help={help} error={problem}>
      {(a) => <input {...a} className={`input ${mono ? 'input--mono' : ''}`} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => (!problem && text !== value ? onCommit(text) : setText(value))} />}
    </Field>
  )
}

export function WorkflowPanel({ def, issues, onChange, onRenameParam }: { def: WorkflowDefinition; issues: WorkflowIssue[]; onChange: (mutate: (d: WorkflowDefinition) => void) => void; onRenameParam: (from: string, to: string) => void }) {
  const setParam = (i: number, mutate: (p: WorkflowParameter) => void) => onChange((d) => mutate(d.parameters[i]))
  return (
    <div className="wf-panel">
      <div className="wf-panel__type">
        <span className="wf-type">Workflow</span>
      </div>
      <IssueList issues={issues.filter((i) => !i.stepId)} />
      <Field label="Name" error={errFor(issues, 'name')}>
        {(a) => <input {...a} className="input" value={def.name} onChange={(e) => onChange((d) => void (d.name = e.target.value))} />}
      </Field>
      <Field label="Description" optional>
        {(a) => <textarea {...a} className="textarea wf-desc-input" rows={3} value={def.description} onChange={(e) => onChange((d) => void (d.description = e.target.value))} />}
      </Field>
      <section className="wf-panel__section" aria-label="Parameters">
        <h3 className="h3">Parameters</h3>
        <p className="field__help">Values asked for when the workflow starts, used as {'{{ params.<name> }}'}. The run keeps them, secrets excepted.</p>
        {def.parameters.map((p, i) => (
          // By position: a key with the name made a renamed parameter's fields start over (audit L-62).
          <div key={i} className="wf-param">
            <div className="wf-row">
              <CommitField
                label="Name"
                mono
                value={p.name}
                help="Changing it updates the references to it."
                check={(v) => (!IDENT.test(v) ? 'Letters, digits and _, starting with a letter.' : v !== p.name && def.parameters.some((x) => x.name === v) ? 'Another parameter has this name.' : undefined)}
                onCommit={(v) => onRenameParam(p.name, v)}
              />
              <Field label="Label">
                {(a) => <input {...a} className="input" value={p.label} onChange={(e) => setParam(i, (x) => void (x.label = e.target.value))} />}
              </Field>
            </div>
            <div className="wf-row">
              <Field label="Kind">
                {(a) => (
                  <select
                    {...a}
                    className="select"
                    value={p.type}
                    onChange={(e) =>
                      setParam(i, (x) => {
                        x.type = e.target.value as ParamType
                        delete x.default
                        if (x.type === 'table') x.columns = x.columns?.length ? x.columns : ['host', 'path']
                      })
                    }
                  >
                    {PARAM_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              {p.type === 'table' && <CommitField label="Columns" mono help="Separated by commas." value={(p.columns ?? []).join(', ')} onCommit={(v) => setParam(i, (x) => void (x.columns = v.split(',').map((c) => c.trim()).filter(Boolean)))} />}
              {(p.type === 'text' || p.type === 'path') && (
                <Field label="Default" optional>
                  {(a) => <input {...a} className="input input--mono" value={(p.default as string) ?? ''} onChange={(e) => setParam(i, (x) => void (x.default = e.target.value || undefined))} />}
                </Field>
              )}
            </div>
            <div className="wf-param__foot">
              <Checkbox checked={p.required} onChange={(v) => setParam(i, (x) => void (x.required = v))} label="Required" />
              <Button variant="ghost" size="sm" icon={X} aria-label={`Remove parameter ${p.name}`} onClick={() => onChange((d) => void d.parameters.splice(i, 1))}>
                Remove
              </Button>
            </div>
          </div>
        ))}
        <div>
          <Button
            size="sm"
            icon={Plus}
            onClick={() =>
              onChange((d) => {
                // A name no other parameter has (audit L-62: param3 could be given twice after a removal).
                let n = d.parameters.length + 1
                while (d.parameters.some((x) => x.name === `param${n}`)) n++
                d.parameters.push({ name: `param${n}`, label: '', type: 'path', required: true })
              })
            }
          >
            Add parameter
          </Button>
        </div>
      </section>
    </div>
  )
}
