import { globProblem } from './glob'
import { parseTemplate, refName, soleRef } from './refs'
import { collectionsFor, itemShape, scopeAtNode, scopeFor, type ScopeValue } from './scope'
import { isCleanup, PLACEHOLDER, placedSteps, SHELLS, STEP_TYPES, stepOutputs, templateFields, type Placed } from './steps'
import type { CleanupStep, ForEachNode, ShellInfo, Step, WorkflowDefinition, WorkflowIssue } from './types'

/**
 * Checks a definition before it is saved and before it starts. Errors keep it from starting (it can still be saved, so half-done work is
 * not lost); warnings are shown and do not. Every issue names its step when it has one, so the editor can lead there.
 */

export const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
export const KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/
/** Each item keeps its work folder at items/<n>/work, beside the folders of its steps: a step may not take that name. */
export const RESERVED_KEYS = ['work']
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
/**
 * Names the application sets itself, that the shells need to work, or that an interpreter reads when it starts, so that an input of that name
 * would change what runs rather than hand over a value (audit L-63: PYTHONHOME, LD_PRELOAD and IFS were taken).
 */
const RESERVED_ENV =
  /^(PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|HOME|USERPROFILE|TEMP|TMP|TMPDIR|SHELL|IFS|PS4|ENV|BASH_ENV|BASHOPTS|SHELLOPTS|PROMPT_COMMAND|CDPATH|GLOBIGNORE|LD_.*|DYLD_.*|PYTHON.*|PERL5?LIB|PERL5OPT|NODE_OPTIONS|RUBYOPT|RUBYLIB|PSMODULEPATH|POWERSHELL_.*|THOR_UI_.*)$/i
/** A reference to a workflow value, as opposed to braces a script uses for itself (a Python f-string, docker inspect -f '{{.State}}'). */
const WORKFLOW_REF = /\{\{\s*(params|item|steps|run)\b/
const CREDENTIAL_NAME = /(PASS(WORD)?|PWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|CREDENTIAL)/i

export interface ValidateOptions {
  /** Shells on this computer (from main). Without it shells are not checked. */
  shells?: ShellInfo[]
}

export function validateDefinition(def: WorkflowDefinition, opts: ValidateOptions = {}): WorkflowIssue[] {
  const issues: WorkflowIssue[] = []
  const err = (message: string, stepId?: string, field?: string) => issues.push({ message, severity: 'error', ...(stepId ? { stepId } : {}), ...(field ? { field } : {}) })
  const warn = (message: string, stepId?: string, field?: string) => issues.push({ message, severity: 'warning', ...(stepId ? { stepId } : {}), ...(field ? { field } : {}) })

  if (!def.name.trim()) err('Give the workflow a name.', undefined, 'name')

  const paramNames = new Set<string>()
  for (const p of def.parameters) {
    if (!IDENT.test(p.name)) err(`Parameter “${p.name}”: use letters, digits and _ for its name, starting with a letter.`, undefined, 'parameters')
    else if (paramNames.has(p.name)) err(`There are two parameters named “${p.name}”.`, undefined, 'parameters')
    paramNames.add(p.name)
    if (p.type === 'table' && !(p.columns?.length && p.columns.every((c) => IDENT.test(c)))) err(`Parameter “${p.name}”: give the table at least one column, named with letters, digits and _.`, undefined, 'parameters')
    if (p.type === 'secret' && p.default !== undefined) err(`Parameter “${p.name}” is a secret, so it cannot have a saved value.`, undefined, 'parameters')
  }

  const loops = def.steps.filter((n): n is ForEachNode => n.kind === 'for-each')
  if (loops.length > 1) err('A workflow can have one For each. Put the steps for every item into it.')
  if (def.steps.length === 0) err('Add at least one step.')

  // Keys name folders in the run folder: Prepare and prepare are the same folder on Windows and macOS (audit L-63).
  const keys = new Map<string, number>()
  const count = (k: string) => keys.set(k.toLowerCase(), (keys.get(k.toLowerCase()) ?? 0) + 1)
  for (const n of def.steps) if (n.kind === 'for-each') count(n.key)
  const placed = placedSteps(def)
  for (const p of placed) count(p.step.key)
  const twice = (k: string) => (keys.get(k.toLowerCase()) ?? 0) > 1

  def.steps.forEach((n, nodeIndex) => {
    if (n.kind !== 'for-each') return
    validateLoop(def, n, nodeIndex, err, warn)
    if (!KEY.test(n.key)) err('The key of the For each must start with a letter and use letters, digits, - and _.', n.id, 'key')
    else if (twice(n.key)) err(`The key “${n.key}” is used more than once (letter case does not count). Keys have to be unique.`, n.id, 'key')
  })

  for (const p of placed) {
    const s = p.step
    if (!STEP_TYPES[s.kind]) {
      err(`This version of THOR UI does not know steps of the kind “${s.kind}”.`, s.id)
      continue
    }
    if (!s.title.trim()) err('Give the step a title.', s.id, 'title')
    if (!KEY.test(s.key)) err('The key must start with a letter and use letters, digits, - and _.', s.id, 'key')
    else if (RESERVED_KEYS.includes(s.key.toLowerCase())) err(`The key “${s.key}” is the name of each item's work folder. Choose another.`, s.id, 'key')
    else if (twice(s.key)) err(`The key “${s.key}” is used more than once (letter case does not count). Keys have to be unique.`, s.id, 'key')
    if ((p.section === 'cleanup' || p.section === 'loop-cleanup') && !STEP_TYPES[s.kind].cleanup) err(`A ${STEP_TYPES[s.kind].label} step cannot be a cleanup step.`, s.id)
    if (!isCleanup(s)) {
      if (s.onFailure === 'skip-item' && p.section !== 'loop') err('“Skip the item” is only possible for a step inside the For each.', s.id, 'onFailure')
    }
    if (!(Number.isInteger(s.retry.count) && s.retry.count >= 0 && s.retry.count <= 10)) err('Retries: use a whole number from 0 to 10.', s.id, 'retry')
    if (!(Number.isFinite(s.retry.delaySec) && s.retry.delaySec >= 0 && s.retry.delaySec <= 3600)) err('Delay between attempts: use 0 to 3600 seconds.', s.id, 'retry')
    validateConfig(def, p, err, warn, opts)
    validateRefs(def, p, err, warn)
    if (isCleanup(s)) validateCleanup(def, p, s, err, warn)
  }
  return issues
}

type Report = (message: string, stepId?: string, field?: string) => void

function validateLoop(def: WorkflowDefinition, loop: ForEachNode, nodeIndex: number, err: Report, warn: Report) {
  const ref = soleRef(loop.collection)
  if (!loop.collection.trim()) err('Choose what the For each goes through: a list parameter or the output of an earlier step.', loop.id, 'collection')
  else if (!ref) err('The For each needs one reference to a list, such as {{ steps.find.files }}.', loop.id, 'collection')
  else {
    const visible = scopeAtNode(def, nodeIndex)
    const v = visible.find((x) => x.path === refName(ref))
    if (!v) err(`${ref.raw} is not available here. ${collectionsFor(def, loop).length ? 'Choose one of the lists the steps before the For each produce.' : 'Add a step before the For each that produces a list.'}`, loop.id, 'collection')
    else if (v.kind === 'text') err(`${ref.raw} is a text, not a list.`, loop.id, 'collection')
    else if (loop.labelField && v.kind === 'records' && !(v.fields ?? []).includes(loop.labelField)) err(`The items have no field “${loop.labelField}”.`, loop.id, 'labelField')
  }
  if (!(Number.isInteger(loop.maxActive) && loop.maxActive >= 1 && loop.maxActive <= 16)) err('Items at the same time: use a whole number from 1 to 16.', loop.id, 'maxActive')
  if (!(Number.isInteger(loop.maxItems) && loop.maxItems >= 1 && loop.maxItems <= 100000)) err('Most items: use a whole number from 1 to 100,000.', loop.id, 'maxItems')
  if (loop.steps.length === 0) err('Add the steps to run for every item.', loop.id)
  if (loop.maxActive > 1 && loop.steps.some((s) => s.kind === 'thor-scan')) {
    // Not an error: the scan queue limits the scans; this is about preparing more targets than can be scanned.
    if (loop.maxActive > 4) warn(`Up to ${loop.maxActive} items are prepared at the same time, whatever the number of scans that may run together.`, loop.id, 'maxActive')
  }
}

function validateConfig(def: WorkflowDefinition, p: Placed, err: Report, warn: Report, opts: ValidateOptions) {
  const s = p.step as Step
  switch (s.kind) {
    case 'input-list': {
      const c = s.config
      if (c.parameter) {
        const param = def.parameters.find((x) => x.name === c.parameter)
        if (!param) err(`There is no parameter “${c.parameter}”.`, s.id, 'parameter')
        else if (param.type !== 'list' && param.type !== 'table') err(`Parameter “${c.parameter}” is not a list or a table.`, s.id, 'parameter')
      } else {
        if (!c.columns.length || !c.columns.every((x) => IDENT.test(x))) err('Name every column with letters, digits and _.', s.id, 'columns')
        if (new Set(c.columns).size !== c.columns.length) err('Two columns have the same name.', s.id, 'columns')
        if (!c.rows.length) err('Enter at least one row.', s.id, 'rows')
        if (c.rows.some((r) => r.length !== c.columns.length)) err('Every row needs a value for every column.', s.id, 'rows')
      }
      break
    }
    case 'find-files':
    case 'find-folders': {
      const c = s.config
      if (!c.directory.trim()) err('Enter the directory to look in.', s.id, 'directory')
      if (!c.include.length && !(s.kind === 'find-folders' && s.config.split)) err('Enter at least one name pattern, such as * for everything.', s.id, 'include')
      if (!(Number.isInteger(c.limit) && c.limit >= 1 && c.limit <= 100000)) err('Most matches: use a whole number from 1 to 100,000.', s.id, 'limit')
      // A pattern that cannot work is said here, not when the run is under way (audit L-37).
      for (const field of ['include', 'exclude'] as const) {
        for (const pattern of c[field]) {
          const problem = globProblem(pattern.trim())
          if (problem) err(`${field === 'include' ? 'Names to include' : 'Names to leave out'}: ${problem}`, s.id, field)
        }
      }
      if (s.kind === 'find-folders' && !(Number.isInteger(s.config.depth) && s.config.depth >= 1 && s.config.depth <= 32)) err('Depth: use a whole number from 1 to 32.', s.id, 'depth')
      break
    }
    case 'command': {
      const c = s.config
      const shell = SHELLS[c.shell]
      if (!shell) {
        err('Choose a shell.', s.id, 'shell')
        break
      }
      const info = opts.shells?.find((x) => x.kind === c.shell)
      if (info && !info.available) err(`${shell.label} is not available on this computer${info.note ? `: ${info.note}` : ''}.`, s.id, 'shell')
      if (!c.script.trim()) err('Enter the command or script.', s.id, 'script')
      if (c.script.includes(PLACEHOLDER) || c.checks.verifyScript?.includes(PLACEHOLDER)) err('This command is an example: replace it with your own before starting.', s.id, 'script')
      // Only a reference to a workflow value is refused: {{ in a script of its own (a Python f-string, a Go template) is the script's (audit L-63).
      for (const [field, text] of [['script', c.script], ['checks.verifyScript', c.checks.verifyScript ?? '']] as const) {
        if (WORKFLOW_REF.test(text)) err('Workflow values cannot be written into the script. Add the value as an input and use it as an environment variable.', s.id, field)
      }
      const names = new Set<string>()
      c.inputs.forEach((input, i) => {
        if (!ENV_NAME.test(input.name)) err(`Input ${i + 1}: use letters, digits and _ for its name, starting with a letter.`, s.id, `inputs.${i}`)
        else if (RESERVED_ENV.test(input.name)) err(`Input ${input.name}: this name is reserved. Choose another.`, s.id, `inputs.${i}`)
        else if (names.has(input.name.toUpperCase())) err(`There are two inputs named ${input.name}.`, s.id, `inputs.${i}`)
        names.add(input.name.toUpperCase())
        if (!input.value.includes('{{') && input.value.trim() && CREDENTIAL_NAME.test(input.name)) {
          warn(`Input ${input.name} looks like a credential typed into the workflow. Use a secret parameter instead: it is asked for at every start and never saved.`, s.id, `inputs.${i}`)
        }
        if (c.shell === 'cmd' && new RegExp(`%${input.name}%`, 'i').test(c.script)) {
          warn(`In cmd, write !${input.name}! instead of %${input.name}%: characters such as & and | in the value would otherwise be read as commands.`, s.id, 'script')
        }
        // An input the script does not mention is most likely one that was renamed in the list and not in the script (audit L-62).
        if (ENV_NAME.test(input.name) && !mentions(`${c.script}\n${c.checks.verifyScript ?? ''}`, input.name, c.shell)) {
          warn(`Input ${input.name}: the script does not use it. If it was renamed, change it in the script too (${SHELLS[c.shell].varSyntax(input.name)}).`, s.id, `inputs.${i}`)
        }
      })
      const outs = new Set<string>()
      c.outputs.forEach((o, i) => {
        if (!IDENT.test(o.name)) err(`Output ${i + 1}: use letters, digits and _ for its name, starting with a letter.`, s.id, `outputs.${i}`)
        else if (outs.has(o.name)) err(`There are two outputs named ${o.name}.`, s.id, `outputs.${i}`)
        outs.add(o.name)
      })
      if (!(Number.isFinite(c.timeoutMin) && c.timeoutMin >= 0 && c.timeoutMin <= 10080)) err('Time limit: use 0 (none) to 10,080 minutes.', s.id, 'timeoutMin')
      if (!c.checks.exitCodes.length || !c.checks.exitCodes.every((x) => Number.isInteger(x))) err('Enter at least one exit code that means success, such as 0.', s.id, 'checks.exitCodes')
      break
    }
    case 'thor-scan': {
      const f = s.config.scan
      if (!f.host.trim()) err('Enter the source host name, for example {{ item.name }}.', s.id, 'scan.host')
      if (!f.roots.some((r) => r.trim())) err('Enter at least one evidence directory.', s.id, 'scan.roots')
      if (f.threads.trim() && !(/^\d+$/.test(f.threads.trim()) && Number(f.threads) >= 1 && Number(f.threads) <= 256)) err('Threads: use a whole number from 1 to 256, or leave it empty to use the CPU budget.', s.id, 'scan.threads')
      break
    }
    case 'publish-reports': {
      const c = s.config
      const scanSteps = scopeFor(def, s.id).filter((v) => v.path.endsWith('.scanId') && v.stepKey).map((v) => v.stepKey!)
      if (!c.scanStep) err('Choose the THOR scan step whose reports are published.', s.id, 'scanStep')
      else if (!scanSteps.includes(c.scanStep)) err(`There is no THOR scan step “${c.scanStep}” before this step.`, s.id, 'scanStep')
      if (!c.reports.length) err('Choose at least one report.', s.id, 'reports')
      if (!c.destination.trim()) err('Enter the destination folder.', s.id, 'destination')
      // A full path of any system (the workflow may be written on another), or one that starts with a value. A relative path would be taken
      // from wherever THOR UI was started, and ~ is not expanded (audit L-12).
      else if (!/^\s*(\/|[\\/]{2}[^\\/]|[a-z]:[\\/]|\{\{)/i.test(c.destination)) err('Enter the destination as a full path, such as /Volumes/reports, D:\\Reports or \\\\server\\reports. A relative path or ~ would not be the folder you mean.', s.id, 'destination')
      else if (c.destination.split(/[\\/]/).includes('..')) err('The destination may not go up with “..”. Write the folder itself.', s.id, 'destination')
      if (!c.fileName.trim()) err('Enter the file name.', s.id, 'fileName')
      else if (c.reports.length > 1 && !/\{\{\s*file\.(name|ext)\s*\}\}/.test(c.fileName)) err('With more than one report, the file name needs {{ file.name }} or {{ file.ext }}, so that every report gets a name of its own.', s.id, 'fileName')
      break
    }
  }
}

function validateRefs(def: WorkflowDefinition, p: Placed, err: Report, warn: Report) {
  const s = p.step as Step
  const visible = scopeFor(def, s.id)
  const byPath = new Map<string, ScopeValue>(visible.map((v) => [v.path, v]))
  for (const f of templateFields(s)) {
    if (!f.value) continue
    const parsed = parseTemplate(f.value)
    for (const e of parsed.errors) err(`${f.label}: ${e.message}`, s.id, f.field)
    const sole = parsed.refs.length === 1 && soleRef(f.value)
    for (const r of parsed.refs) {
      const name = refName(r)
      if (f.locals?.includes(name)) continue
      const v = byPath.get(name)
      if (!v) {
        err(`${f.label}: ${r.raw} ${unknownReason(def, r.path, p)}`, s.id, f.field)
        continue
      }
      if (v.sensitive && !f.secretAllowed) err(`${f.label}: ${r.raw} is a secret. Secrets can only be given to a command as an input.`, s.id, f.field)
      if (v.kind !== 'text' && !(f.context === 'list' && sole)) err(`${f.label}: ${r.raw} is a list, so it cannot be part of a text. Give it alone to a command input (the command gets a file with one entry per line), or go through it with the For each and use {{ item }}.`, s.id, f.field)
      // A cleanup runs also after the step it needs failed; without a default its value is missing then, and the cleanup does not run at all.
      const from = r.path[0] === 'steps' ? placedSteps(def).find((x) => x.step.key === r.path[1]) : undefined
      if (isCleanup(s) && from && !isCleanup(from.step) && r.fallback === undefined) {
        warn(`${f.label}: if “${from.step.title}” fails or does not report it, ${r.raw} has no value and this cleanup step does not run. Write {{ ${name} ?? "" }} if the command copes with an empty value.`, s.id, f.field)
      }
    }
  }
}

/** Why a reference is not available where it is used, with what to do about it. */
function unknownReason(def: WorkflowDefinition, path: string[], here: Placed): string {
  const [root, key, output] = path
  const inLoop = here.section === 'loop' || here.section === 'loop-cleanup'
  if (root === 'params') {
    const p = def.parameters.find((x) => x.name === key)
    if (!p) return `refers to a parameter “${key}” that does not exist.`
    return p.type === 'table' ? `cannot be used like this: “${key}” is a table. Go through it with the For each and use {{ item.<column> }}.` : `cannot be used like this: a parameter has no fields. Use {{ params.${key} }}.`
  }
  if (root === 'item') {
    if (!inLoop) return 'is a value of the items: it exists only in the steps of the For each and its cleanup.'
    const fields = here.loop && itemShape(def, here.loop)?.fields
    return path.length > 1 ? `cannot be used: the items have no field “${key}”${fields?.length ? `. Their fields are ${fields.join(', ')}` : ''}.` : 'is only available inside the For each.'
  }
  if (root === 'steps') {
    const step = placedSteps(def).find((p) => p.step.key === key)
    const loop = def.steps.find((n) => n.kind === 'for-each' && n.key === key)
    if (!step && !loop) return `refers to a step “${key}” that does not exist.`
    if (step && output && !stepOutputs(step.step, def.parameters).some((o) => o.name === output)) return `refers to an output “${output}” that the step “${step.step.title}” does not have.`
    if (step?.section === 'loop' && !inLoop) return `cannot be used here: “${step.step.title}” runs once for every item, inside the For each. Use the totals of the For each from Insert value, or move this step into the For each.`
    if (step && !isCleanup(step.step)) return `cannot be used here: “${step.step.title}” runs after this step. Move this step below it, or choose a value from Insert value.`
    return 'is not available here. Choose a value from Insert value.'
  }
  if (root === 'run') return 'is not a value of the run (use run.id or run.started).'
  return 'is unknown: references start with params, item, steps or run.'
}

function validateCleanup(def: WorkflowDefinition, p: Placed, s: CleanupStep, err: Report, warn: Report) {
  if (!s.when.length) err('Choose when the cleanup step runs: tick at least one of After success, After a failure and After Stop.', s.id, 'when')
  const own = p.section === 'loop-cleanup' ? p.loop!.steps : def.steps.filter((n): n is Step => n.kind !== 'for-each')
  for (const k of s.undoes) if (!own.some((x) => x.key === k)) err(`“Undoes” names a step “${k}” that is not ${p.section === 'loop-cleanup' ? 'in the For each' : 'a step that runs once'}.`, s.id, 'undoes')
  // A cleanup command that uses what a command prepared (the folder a mount reports) most likely lets go of it. Saying so under Undoes makes
  // it run only when that command ran; either way a retry prepares it again first (audit M-38).
  if (s.kind === 'command') {
    const used = new Set(templateFields(s).flatMap((f) => parseTemplate(f.value).refs.filter((r) => r.path[0] === 'steps' && r.path[1]).map((r) => r.path[1])))
    for (const x of own) {
      if (x.kind === 'command' && used.has(x.key) && !s.undoes.includes(x.key)) {
        warn(`It uses values of “${x.title}” but does not say that it undoes it. If it lets go of what “${x.title}” prepared (a mount, a connection), tick it under Undoes: the cleanup then runs only when “${x.title}” ran.`, s.id, 'undoes')
      }
    }
  }
}

export const errorsOf = (issues: WorkflowIssue[]) => issues.filter((i) => i.severity === 'error')

/** Whether a script names an environment variable, as a whole word (case-insensitive on Windows' shells, whose variables are). */
function mentions(script: string, name: string, shell: string): boolean {
  const flags = shell === 'cmd' || shell === 'powershell' || shell === 'pwsh' ? 'i' : ''
  return new RegExp(`(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`, flags).test(script)
}
