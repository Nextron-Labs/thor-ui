import { FolderOpen, Plus, RotateCcw, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { plural } from '../../../shared/format'
import { unavailableReason } from '../../../shared/mode'
import { autoThreads, clampThreads } from '../../../shared/resources'
import type { ScopeValue } from '../../../shared/workflow/scope'
import { PUBLISH_LOCALS, SHELL_KINDS, SHELLS } from '../../../shared/workflow/steps'
import type { ReportKind, ShellInfo, ShellKind, Step, WorkflowDefinition, WorkflowIssue } from '../../../shared/workflow/types'
import { ENV_NAME } from '../../../shared/workflow/validate'
import { useLab } from '../../lib/store'
import { Button } from '../../ui/Button'
import { Checkbox, Field } from '../../ui/Field'
import { Unavailable } from '../../ui/Unavailable'
import { InsertValueMenu, ValueField } from './ValueField'

type Of<K extends Step['kind']> = Extract<Step, { kind: K }>

/**
 * The threads an automatic scan of this workflow gets now: the CPU budget divided by the items whose scans run together, at most the scans
 * allowed at a time. Other scans running then lower it further when the scan starts.
 */
export function useThreadShare(itemsAtOnce: number) {
  const { settings, capabilities } = useLab()
  const cores = capabilities.cpuCores
  const budget = clampThreads(settings.threadBudget, cores)
  const together = Math.max(1, Math.min(itemsAtOnce, settings.maxConcurrent))
  return { budget, together, perScan: autoThreads(budget, cores, together), maxConcurrent: settings.maxConcurrent }
}

/**
 * A list typed as text (exit codes, columns). What it shows is what the workflow holds: a change that cannot be taken is said at once and
 * the text goes back to what is kept when the field is left (audit L-62: "0;1" stayed in the field while the workflow held no exit code).
 */
function ListText({ label, help, value, error, problem, onChange }: { label: string; help: string; value: string[]; error?: string; problem: (parts: string[]) => string | undefined; onChange: (parts: string[]) => void }) {
  const split = (t: string) => t.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean)
  const [text, setText] = useState(value.join(', '))
  const kept = value.join(',')
  // Follows the workflow when it changes from elsewhere (undo, another step), not while the person types an equal list.
  useEffect(() => setText((t) => (split(t).join(',') === kept ? t : value.join(', '))), [kept]) // eslint-disable-line react-hooks/exhaustive-deps
  const wrong = problem(split(text))
  return (
    <Field label={label} help={help} error={wrong ?? error}>
      {(a) => (
        <input
          {...a}
          className="input input--mono"
          spellCheck={false}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            const parts = split(e.target.value)
            if (!problem(parts)) onChange(parts)
          }}
          onBlur={() => setText(value.join(', '))}
        />
      )}
    </Field>
  )
}

/**
 * Tab in a script indents instead of leaving the box (audit L-61). Esc, then Tab, moves on: the box does not hold the keyboard. The text is
 * inserted as typing, so that Undo takes it back.
 */
function indentOnTab(e: React.KeyboardEvent<HTMLTextAreaElement>, indent: string, escaped: React.MutableRefObject<boolean>) {
  if (e.key === 'Escape') {
    escaped.current = true
    return
  }
  if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || escaped.current) {
    escaped.current = false
    return
  }
  e.preventDefault()
  if (!document.execCommand('insertText', false, indent)) {
    const el = e.currentTarget
    el.setRangeText(indent, el.selectionStart, el.selectionEnd, 'end')
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
}

export interface FormProps<K extends Step['kind']> {
  step: Of<K>
  def: WorkflowDefinition
  scope: ScopeValue[]
  issues: WorkflowIssue[]
  change: (mutate: (s: Of<K>) => void) => void
}

/** The message of the first issue for a field (or one of its parts). */
export const errFor = (issues: WorkflowIssue[], field: string) => issues.find((i) => i.severity === 'error' && (i.field === field || i.field?.startsWith(`${field}.`)))?.message

/**
 * A whole number typed as text and applied when it is one within the range, on leaving the field: clearing the field to type another number
 * never turns it into something else on the way.
 */
export function NumberField({ label, value, min, max, onChange, help, error }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void; help?: string; error?: string }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const n = Number(text)
  const problem = !/^\d+$/.test(text.trim()) || n < min || n > max ? `Use a whole number from ${min.toLocaleString('en')} to ${max.toLocaleString('en')}.` : undefined
  return (
    <Field label={label} help={help} error={problem ?? error}>
      {(a) => (
        <input
          {...a}
          className="input input--num"
          inputMode="numeric"
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            const v = Number(e.target.value)
            if (/^\d+$/.test(e.target.value.trim()) && v >= min && v <= max) onChange(v)
          }}
          onBlur={() => !problem || setText(String(value))}
        />
      )}
    </Field>
  )
}

const textValues = (scope: ScopeValue[]) => scope.filter((v) => v.kind === 'text' && !v.sensitive)

/** One line to a command's outputs file, in the syntax of the shell. */
export function outputExample(shell: ShellKind, name = 'dir', value?: string): string {
  switch (shell) {
    case 'pwsh':
    case 'powershell':
      return `"${name}=${value ?? '$folder'}" | Out-File -Append -Encoding utf8 $env:THOR_UI_OUTPUT`
    case 'cmd':
      return `echo ${name}=${value ?? '!FOLDER!'}>> "!THOR_UI_OUTPUT!"`
    case 'python':
      return `open(os.environ["THOR_UI_OUTPUT"], "a", encoding="utf-8").write("${name}=" + ${value ?? 'folder'} + "\\n")`
    default:
      return `echo "${name}=${value ?? '$THOR_UI_WORK_DIR/mnt'}" >> "$THOR_UI_OUTPUT"`
  }
}

/** An input name for a value: item.path → ITEM_PATH, steps.mount.dir → MOUNT_DIR, params.share → SHARE. */
function inputNameFor(path: string, taken: string[]): string {
  const parts = path.split('.')
  const base = (parts[0] === 'steps' ? parts.slice(1) : parts[0] === 'params' ? parts.slice(1) : parts).join('_').toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/^(\d)/, '_$1')
  const reserved = /^(PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|HOME|USERPROFILE|TEMP|TMP|THOR_UI_.*)$/
  let name = reserved.test(base) ? `${base}_VALUE` : base
  for (let n = 2; taken.some((t) => t.toUpperCase() === name); n++) name = `${base}_${n}`
  return name
}

export function CommandForm({ step, scope, issues, change, shells, onCheckShells }: FormProps<'command'> & { shells: ShellInfo[]; onCheckShells?: () => Promise<void> }) {
  const c = step.config
  const [checking, setChecking] = useState(false)
  /** Looks for the shells again: one installed after THOR UI started is found without a restart (audit L-65). */
  const checkAgain = async () => {
    setChecking(true)
    try {
      await onCheckShells?.()
    } finally {
      setChecking(false)
    }
  }
  const script = useRef<HTMLTextAreaElement>(null)
  /** Esc was pressed in the script: the next Tab leaves it. */
  const escaped = useRef(false)
  const shell = shells.find((s) => s.kind === c.shell)
  const insertInput = (v: ScopeValue) => {
    const existing = c.inputs.find((i) => i.value.trim() === `{{ ${v.path} }}`)
    const name = existing?.name ?? inputNameFor(v.path, c.inputs.map((i) => i.name))
    const text = SHELLS[c.shell].varSyntax(name)
    const el = script.current
    const start = el?.selectionStart ?? c.script.length
    const end = el?.selectionEnd ?? c.script.length
    change((s) => {
      if (!existing) s.config.inputs.push({ name, value: `{{ ${v.path} }}` })
      s.config.script = s.config.script.slice(0, start) + text + s.config.script.slice(end)
    })
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(start + text.length, start + text.length)
    })
  }
  return (
    <>
      <Field
        label="Shell"
        help={
          shell?.available ? (
            <>
              Runs with <span className="mono">{shell.path}</span>
              {shell.note ? `. Note: ${shell.note}.` : '.'} The script is not translated for other platforms.
            </>
          ) : shell ? (
            <>
              Not available on this computer: {shell.note}. The workflow can be edited here, but it cannot start until it is.{' '}
              {onCheckShells && (
                <Button variant="ghost" size="sm" icon={RotateCcw} loading={checking} disabled={checking} onClick={() => void checkAgain()}>
                  Check again
                </Button>
              )}
            </>
          ) : undefined
        }
        error={errFor(issues, 'shell')}
      >
        {(a) => (
          <select {...a} className="select" value={c.shell} onChange={(e) => change((s) => void (s.config.shell = e.target.value as ShellKind))}>
            {SHELL_KINDS.map((k) => {
              const info = shells.find((s) => s.kind === k)
              return (
                <option key={k} value={k}>
                  {SHELLS[k].label}
                  {info && !info.available ? ' (not on this computer)' : ''}
                </option>
              )
            })}
          </select>
        )}
      </Field>
      <Field
        label="Command or script"
        help={<>Workflow values reach the script as environment variables only: choose Insert value, and THOR UI adds an input and writes {SHELLS[c.shell].varSyntax('NAME')} for you. Output to stderr alone does not count as a failure. Tab indents; to move on with the keyboard, press Esc, then Tab.</>}
        error={errFor(issues, 'script')}
      >
        {(a) => (
          <div className="wf-value">
            {/* As tall as the script, within limits: the examples' comments are meant to be read. */}
            <textarea
              {...a}
              ref={script}
              className="textarea wf-script"
              rows={Math.min(30, Math.max(8, c.script.split('\n').length + 1))}
              spellCheck={false}
              value={c.script}
              onChange={(e) => change((s) => void (s.config.script = e.target.value))}
              onKeyDown={(e) => indentOnTab(e, c.shell === 'python' ? '    ' : '  ', escaped)}
            />
            <div className="wf-value__tools">
              <InsertValueMenu values={scope.filter((v) => !v.stepKey || v.stepKey !== step.key)} onPick={insertInput} />
            </div>
          </div>
        )}
      </Field>

      <fieldset className="wf-group">
        <legend className="h3">Inputs</legend>
        <p className="field__help">Each input is an environment variable with a workflow value. A list arrives as the path of a file with one entry per line. A secret is concealed wherever THOR UI shows or writes output: as typed and in the forms commands print it in (base64, URL-encoded, JSON, set -x quoting), not when a command changes it otherwise.</p>
        {c.inputs.map((input, i) => (
          <div key={i} className="wf-input">
            <input
              className="input input--mono wf-input__name"
              aria-label={`Name of input ${i + 1}`}
              aria-invalid={!ENV_NAME.test(input.name) || !!errFor(issues, `inputs.${i}`) || undefined}
              value={input.name}
              spellCheck={false}
              onChange={(e) => change((s) => void (s.config.inputs[i].name = e.target.value.toUpperCase()))}
            />
            <span className="wf-input__eq" aria-hidden="true">=</span>
            <ValueField label={`Value of input ${input.name || i + 1}`} value={input.value} onChange={(v) => change((s) => void (s.config.inputs[i].value = v))} values={scope.filter((x) => x.stepKey !== step.key)} invalid={!!errFor(issues, `inputs.${i}`)} />
            <Button variant="ghost" size="sm" iconOnly icon={X} aria-label={`Remove input ${input.name || i + 1}`} onClick={() => change((s) => void s.config.inputs.splice(i, 1))} />
          </div>
        ))}
        {issues.filter((x) => x.field?.startsWith('inputs.')).map((x, n) => (
          <div key={n} className={x.severity === 'error' ? 'field__error' : 'field__help status--warn'}>
            {x.message}
          </div>
        ))}
        <div>
          <Button size="sm" icon={Plus} onClick={() => change((s) => void s.config.inputs.push({ name: inputNameFor('value', s.config.inputs.map((x) => x.name)), value: '' }))}>
            Add input
          </Button>
        </div>
      </fieldset>

      <fieldset className="wf-group">
        <legend className="h3">Outputs</legend>
        <p className="field__help">
          Named values for later steps. The command reports one by appending a line to the file named in THOR_UI_OUTPUT, for example <span className="mono">{outputExample(c.shell)}</span>. A required output that is not reported fails the step, so nothing that needs it runs.
        </p>
        {c.outputs.map((o, i) => (
          <div key={i} className="wf-output">
            <input className="input input--mono" aria-label={`Name of output ${i + 1}`} value={o.name} spellCheck={false} aria-invalid={!!errFor(issues, `outputs.${i}`) || undefined} onChange={(e) => change((s) => void (s.config.outputs[i].name = e.target.value))} />
            <select className="select" aria-label={`Kind of output ${o.name || i + 1}`} value={o.kind} onChange={(e) => change((s) => void (s.config.outputs[i].kind = e.target.value as 'text'))}>
              <option value="path">Path</option>
              <option value="text">Text</option>
              <option value="list">List (one line each)</option>
            </select>
            <Checkbox checked={o.required} onChange={(v) => change((s) => void (s.config.outputs[i].required = v))} label="Required" />
            <Button variant="ghost" size="sm" iconOnly icon={X} aria-label={`Remove output ${o.name || i + 1}`} onClick={() => change((s) => void s.config.outputs.splice(i, 1))} />
          </div>
        ))}
        {issues.filter((x) => x.field?.startsWith('outputs.')).map((x, n) => (
          <div key={n} className="field__error">
            {x.message}
          </div>
        ))}
        <div>
          <Button size="sm" icon={Plus} onClick={() => change((s) => void s.config.outputs.push({ name: s.config.outputs.length ? `value${s.config.outputs.length + 1}` : 'dir', kind: 'path', required: true }))}>
            Add output
          </Button>
        </div>
      </fieldset>

      <fieldset className="wf-group">
        <legend className="h3">Where and how long</legend>
        <Field label="Working directory" optional help="Empty: the folder of the step's attempt in the run folder. THOR_UI_WORK_DIR names a work folder of the item for mount points and copies." error={errFor(issues, 'workingDir')}>
          {(a) => <ValueField id={a.id} describedBy={a['aria-describedby']} value={c.workingDir ?? ''} onChange={(v) => change((s) => void (s.config.workingDir = v || undefined))} values={textValues(scope)} />}
        </Field>
        <NumberField label="Time limit in minutes" min={0} max={10080} value={c.timeoutMin} help="0 has no limit. At the limit the command and everything it started are ended." error={errFor(issues, 'timeoutMin')} onChange={(n) => change((s) => void (s.config.timeoutMin = n))} />
      </fieldset>

      <fieldset className="wf-group">
        <legend className="h3">Success checks</legend>
        <ListText
          label="Exit codes that mean success"
          help="Separated by commas, for example 0, 1."
          value={c.checks.exitCodes.map(String)}
          error={errFor(issues, 'checks.exitCodes')}
          problem={(parts) => {
            const bad = parts.filter((x) => !/^-?\d+$/.test(x))
            return bad.length ? `Not a whole number: ${bad.join(', ')}. Only whole numbers are kept.` : undefined
          }}
          onChange={(parts) => change((s) => void (s.config.checks.exitCodes = parts.map(Number)))}
        />
        <Field label="The output must contain" optional>
          {(a) => <input {...a} className="input" value={c.checks.outputContains ?? ''} onChange={(e) => change((s) => void (s.config.checks.outputContains = e.target.value || undefined))} />}
        </Field>
        <Field label="This path must exist afterwards" optional error={errFor(issues, 'checks.pathExists')}>
          {(a) => <ValueField id={a.id} value={c.checks.pathExists ?? ''} onChange={(v) => change((s) => void (s.config.checks.pathExists = v || undefined))} values={textValues(scope)} />}
        </Field>
        <Field label="Verification command" optional help="Runs in the same shell after the checks above passed, with the same inputs and each text output as OUT_<NAME>. It must exit with 0." error={errFor(issues, 'checks.verifyScript')}>
          {(a) => <textarea {...a} className="textarea" rows={3} spellCheck={false} value={c.checks.verifyScript ?? ''} onChange={(e) => change((s) => void (s.config.checks.verifyScript = e.target.value || undefined))} />}
        </Field>
      </fieldset>
    </>
  )
}

export function ScanForm({ step, def, scope, issues, change }: FormProps<'thor-scan'>) {
  const { scanner, settings } = useLab()
  const f = step.config.scan
  const loop = def.steps.find((n) => n.kind === 'for-each')
  const share = useThreadShare(loop?.kind === 'for-each' && loop.steps.some((s) => s.id === step.id) ? loop.maxActive : 1)
  const threadsHelp =
    share.together > 1
      ? `Empty: each scan gets its share of the CPU budget. With ${share.together} items scanned at the same time, that is ${share.perScan} of the ${plural(share.budget, 'thread')}, fewer when other scans run then. THOR cannot change it once a scan has started.`
      : `Empty: its share of the CPU budget (${plural(share.budget, 'thread')}): all of it when it runs alone, less when other scans run at the same time.`
  const text = textValues(scope)
  const mappingOff = unavailableReason('pathRemap', scanner)
  const auditOff = unavailableReason('auditTrail', scanner)
  const set = (mutate: (form: typeof f) => void) => change((s) => mutate(s.config.scan))
  return (
    <>
      <p className="field__help">The scan is checked and started like a new scan, and waits in the same queue: the limit of scans at a time, the CPU budget and the license apply. The step ends when THOR has finished writing its results. Findings never fail it.</p>
      <Field label="Source host name" help="Written into the scan's results, for example {{ item.name }} for a folder per system." error={errFor(issues, 'scan.host')}>
        {(a) => <ValueField id={a.id} value={f.host} onChange={(v) => set((x) => void (x.host = v))} values={text} placeholder="{{ item.name }}" invalid={!!errFor(issues, 'scan.host')} />}
      </Field>
      {f.roots.map((r, i) => (
        <Field key={i} label={f.roots.length > 1 ? `Evidence directory ${i + 1}` : 'Evidence directory'} error={errFor(issues, `scan.roots.${i}`) ?? (i === 0 ? errFor(issues, 'scan.roots') : undefined)}>
          {(a) => (
            <ValueField
              id={a.id}
              value={r}
              onChange={(v) => set((x) => void (x.roots[i] = v))}
              values={text}
              placeholder="{{ steps.mount.dir }}"
              extra={f.roots.length > 1 && <Button variant="ghost" size="sm" iconOnly icon={X} aria-label={`Remove evidence directory ${i + 1}`} onClick={() => set((x) => void x.roots.splice(i, 1))} />}
            />
          )}
        </Field>
      ))}
      <div>
        <Button size="sm" icon={Plus} onClick={() => set((x) => void x.roots.push(''))}>
          Add another directory
        </Button>
      </div>
      <fieldset className="wf-group">
        <legend className="h3">Original locations (optional)</legend>
        {mappingOff ? (
          <p className="muted">
            <Unavailable>{mappingOff}</Unavailable>
          </p>
        ) : (
          <p className="field__help">Where a directory was on the source system, so findings show paths like C:\Windows. A mapping never adds a directory to the scan.</p>
        )}
        {f.mappings.map((m, i) => (
          <div key={i} className="wf-mapping">
            <ValueField label={`Path here, original location ${i + 1}`} value={m.current} onChange={(v) => set((x) => void (x.mappings[i].current = v))} values={text} placeholder="{{ steps.mount.dir }}" />
            <span aria-hidden="true">→</span>
            <ValueField label={`Original path, original location ${i + 1}`} value={m.original} onChange={(v) => set((x) => void (x.mappings[i].original = v))} values={text} placeholder="C:\" />
            <Button variant="ghost" size="sm" iconOnly icon={X} aria-label={`Remove original location ${i + 1}`} onClick={() => set((x) => void x.mappings.splice(i, 1))} />
          </div>
        ))}
        {!mappingOff && (
          <div>
            <Button size="sm" icon={Plus} onClick={() => set((x) => void x.mappings.push({ current: '', original: '' }))}>
              Add original location
            </Button>
          </div>
        )}
      </fieldset>
      <fieldset className="wf-group">
        <legend className="h3">Advanced</legend>
        <Field label="Target operating system">
          {(a) => (
            <select {...a} className="select" value={f.targetOs} onChange={(e) => set((x) => void (x.targetOs = e.target.value as typeof f.targetOs))}>
              <option value="auto">Automatic</option>
              <option value="Windows">Windows</option>
              <option value="Linux">Linux</option>
            </select>
          )}
        </Field>
        <Field label="Threads" optional help={threadsHelp} error={errFor(issues, 'scan.threads')}>
          {(a) => <input {...a} className="input input--num input--num-wide" inputMode="numeric" value={f.threads} placeholder={`Automatic (${share.perScan})`} onChange={(e) => set((x) => void (x.threads = e.target.value))} />}
        </Field>
        <Field label="File size limit" optional help="For example 200MB. Empty keeps THOR's default.">
          {(a) => <input {...a} className="input input--mono" value={f.sizeLimit} onChange={(e) => set((x) => void (x.sizeLimit = e.target.value))} />}
        </Field>
        <Field label="Exclusions" optional help="One pattern per line, as on the New scan page." error={errFor(issues, 'scan.excludes')}>
          {(a) => <ValueField id={a.id} multiline value={f.excludes} onChange={(v) => set((x) => void (x.excludes = v))} values={text} />}
        </Field>
        <Field label="Audit trail" help={auditOff ? <Unavailable>{auditOff}</Unavailable> : `“As in Settings” is ${settings.auditTrail ? 'on' : 'off'} now.`}>
          {(a) => (
            <select {...a} className="select" disabled={!!auditOff} value={f.audit === null ? '' : f.audit ? 'on' : 'off'} onChange={(e) => set((x) => void (x.audit = e.target.value === '' ? null : e.target.value === 'on'))}>
              <option value="">As in Settings</option>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          )}
        </Field>
        <Field label="When the coverage is incomplete" help="Incomplete coverage (a source lost, files not read) is kept apart from findings and from failures.">
          {(a) => (
            <select {...a} className="select" value={step.config.incompleteCoverage} onChange={(e) => change((s) => void (s.config.incompleteCoverage = e.target.value as 'warn'))}>
              <option value="warn">Warn, and count the step as succeeded</option>
              <option value="fail">Count the step as failed</option>
            </select>
          )}
        </Field>
      </fieldset>
    </>
  )
}

const lines = (v: string[]) => v.join('\n')
const unlines = (v: string) => v.split(/\n/).map((s) => s.trim()).filter(Boolean)

export function FindForm({ step, scope, issues, change }: FormProps<'find-files' | 'find-folders'>) {
  const c = step.config
  const files = step.kind === 'find-files'
  const split = step.kind === 'find-folders' && !!step.config.split
  return (
    <>
      <Field label="Directory" error={errFor(issues, 'directory')}>
        {(a) => (
          <ValueField
            id={a.id}
            value={c.directory}
            onChange={(v) => change((s) => void (s.config.directory = v))}
            values={textValues(scope)}
            invalid={!!errFor(issues, 'directory')}
            extra={
              <Button size="sm" icon={FolderOpen} onClick={async () => {
                const d = await window.lab.pickFolder('Directory')
                if (d) change((s) => void (s.config.directory = d))
              }}>
                Choose…
              </Button>
            }
          />
        )}
      </Field>
      <Field
        label={files ? 'File names' : 'Folder names'}
        help={split ? 'Not used while the directory is split: every folder takes part, so that no file is left out. Leave folders out below.' : 'One pattern per line: * any characters, ? one, [abc] one of them. Letter case is ignored on Windows and macOS.'}
        error={errFor(issues, 'include')}
      >
        {(a) => <textarea {...a} className="textarea" rows={3} spellCheck={false} disabled={split} value={lines(c.include)} onChange={(e) => change((s) => void (s.config.include = unlines(e.target.value)))} />}
      </Field>
      <Field label="Leave out" optional help={files ? 'Names, or folders not to look into, one pattern per line.' : 'Folder names, one pattern per line.'}>
        {(a) => <textarea {...a} className="textarea" rows={2} spellCheck={false} value={lines(c.exclude)} onChange={(e) => change((s) => void (s.config.exclude = unlines(e.target.value)))} />}
      </Field>
      {step.kind === 'find-files' ? (
        <Checkbox checked={step.config.recursive} onChange={(v) => change((s) => void ((s.config as Of<'find-files'>['config']).recursive = v))} label="Look in subdirectories too" help="Links are never followed." />
      ) : (
        <>
          <NumberField label="Depth" min={1} max={32} value={step.config.depth} help="1: only the immediate subdirectories." error={errFor(issues, 'depth')} onChange={(n) => change((s) => void ((s.config as Of<'find-folders'>['config']).depth = n))} />
          <Checkbox
            checked={split}
            onChange={(v) => change((s) => void ((s.config as Of<'find-folders'>['config']).split = v))}
            label="Split the directory: every file in exactly one result"
            help={
              <>
                The folders at this depth, shallower folders without subdirectories, and the directory and the folders above this depth with only the files directly in them. Give <code>{'{{ item.evidence }}'}</code> to a scan. Without this, a depth above 1 also returns the folders that hold other results, and scanning both scans their files twice.
              </>
            }
          />
        </>
      )}
      <Checkbox checked={c.hidden} onChange={(v) => change((s) => void (s.config.hidden = v))} label="Include names that start with a dot" />
      <NumberField label="Most matches" min={1} max={100000} value={c.limit} help="More fail the step instead of starting work on all of them." error={errFor(issues, 'limit')} onChange={(n) => change((s) => void (s.config.limit = n))} />
    </>
  )
}

export function InputListForm({ step, def, scope, issues, change }: FormProps<'input-list'>) {
  const c = step.config
  const lists = def.parameters.filter((p) => p.type === 'list' || p.type === 'table')
  return (
    <>
      <Field label="The values come from" help="A parameter is filled in at every start; values typed here are the same for every run.">
        {(a) => (
          <select {...a} className="select" value={c.parameter ?? ''} onChange={(e) => change((s) => void (s.config.parameter = e.target.value || undefined))}>
            <option value="">The rows below</option>
            {lists.map((p) => (
              <option key={p.name} value={p.name}>
                Parameter “{p.label || p.name}”
              </option>
            ))}
          </select>
        )}
      </Field>
      {errFor(issues, 'parameter') && <div className="field__error">{errFor(issues, 'parameter')}</div>}
      {!c.parameter && (
        <>
          <ListText
            label="Columns"
            help="Separated by commas, for example host, share. One column gives plain values ({{ item }}), several give records ({{ item.host }})."
            value={c.columns}
            error={errFor(issues, 'columns')}
            problem={(parts) => (parts.length ? undefined : 'Name at least one column.')}
            onChange={(cols) =>
              change((s) => {
                s.config.columns = cols
                s.config.rows = s.config.rows.map((r) => cols.map((_, i) => r[i] ?? ''))
              })
            }
          />
          <table className="table wf-table__grid">
            <thead>
              <tr>
                {c.columns.map((col) => (
                  <th key={col} scope="col">
                    {col}
                  </th>
                ))}
                <th scope="col">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {c.rows.map((row, r) => (
                <tr key={r}>
                  {c.columns.map((col, i) => (
                    <td key={col}>
                      <input className="input input--sm input--mono" aria-label={`${col}, row ${r + 1}`} value={row[i] ?? ''} onChange={(e) => change((s) => void (s.config.rows[r][i] = e.target.value))} />
                    </td>
                  ))}
                  <td>
                    <Button variant="ghost" size="sm" iconOnly icon={X} aria-label={`Remove row ${r + 1}`} onClick={() => change((s) => void s.config.rows.splice(r, 1))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {errFor(issues, 'rows') && <div className="field__error">{errFor(issues, 'rows')}</div>}
          <div>
            <Button size="sm" icon={Plus} onClick={() => change((s) => void s.config.rows.push(s.config.columns.map(() => '')))}>
              Add a row
            </Button>
          </div>
          {scope.length > 0 && <p className="field__help">Cells can hold workflow values too, typed as {'{{ params.name }}'}.</p>}
        </>
      )}
    </>
  )
}

const REPORTS: { kind: ReportKind; label: string }[] = [
  { kind: 'html', label: 'HTML report' },
  { kind: 'jsonl', label: 'JSON log' },
  { kind: 'log', label: 'Text log' },
  { kind: 'csv', label: 'CSV file' },
  { kind: 'audit', label: 'Audit trail (only when the scan wrote one)' }
]

export function PublishForm({ step, scope, issues, change }: FormProps<'publish-reports'>) {
  const c = step.config
  const scans = scope.filter((v) => v.path.endsWith('.scanId') && v.stepKey)
  const locals: ScopeValue[] = PUBLISH_LOCALS.map((p) => ({ path: p, kind: 'text', label: { 'file.name': 'File name, e.g. thor.html', 'file.stem': 'File name without extension', 'file.ext': 'Extension, e.g. html', 'scan.hostname': 'Host name of the scan', 'scan.id': 'Scan ID', 'scan.date': 'Start of the scan (YYYYMMDD-HHMMSS)' }[p]!, from: 'This report' }))
  return (
    <>
      <Field label="Reports of" error={errFor(issues, 'scanStep')}>
        {(a) => (
          <select {...a} className="select" value={c.scanStep} onChange={(e) => change((s) => void (s.config.scanStep = e.target.value))}>
            <option value="">Choose the THOR scan step…</option>
            {scans.map((v) => (
              <option key={v.stepKey} value={v.stepKey}>
                {v.from}
              </option>
            ))}
          </select>
        )}
      </Field>
      <fieldset className="wf-group">
        <legend className="field__label">Reports</legend>
        {REPORTS.map((r) => (
          <Checkbox key={r.kind} checked={c.reports.includes(r.kind)} onChange={(on) => change((s) => void (s.config.reports = on ? [...s.config.reports, r.kind] : s.config.reports.filter((x) => x !== r.kind)))} label={r.label} />
        ))}
        {errFor(issues, 'reports') && <div className="field__error">{errFor(issues, 'reports')}</div>}
      </fieldset>
      <Field label="Destination folder" help="A full path, such as /Volumes/reports, D:\Reports or \\server\reports; created when it does not exist. A value used in it may not lead out of the folder with “..”." error={errFor(issues, 'destination')}>
        {(a) => <ValueField id={a.id} value={c.destination} onChange={(v) => change((s) => void (s.config.destination = v))} values={textValues(scope)} invalid={!!errFor(issues, 'destination')} />}
      </Field>
      <Field label="File name" help="Characters that a file system does not take are replaced with _. A name longer than 200 bytes is shortened before its extension." error={errFor(issues, 'fileName')}>
        {(a) => <ValueField id={a.id} value={c.fileName} onChange={(v) => change((s) => void (s.config.fileName = v))} values={[...locals, ...textValues(scope)]} invalid={!!errFor(issues, 'fileName')} />}
      </Field>
      <Field label="When a file of that name exists" help="Existing files are never overwritten. Each copy is compared with the report (SHA-256) before it gets its name. Retrying a failed publication does not start another scan.">
        {(a) => (
          <select {...a} className="select" value={c.onCollision} onChange={(e) => change((s) => void (s.config.onCollision = e.target.value as 'fail'))}>
            <option value="fail">Fail the step</option>
            <option value="number">Add a number: -2, -3, …</option>
          </select>
        )}
      </Field>
    </>
  )
}
