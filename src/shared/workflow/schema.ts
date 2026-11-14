import type { ExecStatus, ItemStatus, ParamType, ReportKind, ShellKind, StepKind, WorkflowDefinition, WorkflowRun } from './types'

/**
 * The full shape of a workflow definition and of a run record, checked wherever one comes in: import, save, the files of the store and the
 * engine (audit M-48, M-49). A file that only looked like a workflow (a step without a title, a step of a kind this version does not know,
 * a report kind that does not exist) used to be saved, and then broke the Workflows page on every visit or left a run that could never end.
 *
 * This is about the shape: every field there, of the right type, with a value this version knows. Whether the workflow makes sense (a key
 * used twice, a reference to a step that does not exist) is validate.ts: a definition with such problems can be saved, not started.
 */

export class ShapeError extends Error {}

const STEP_KINDS: StepKind[] = ['input-list', 'find-files', 'find-folders', 'command', 'thor-scan', 'publish-reports']
const SHELL_KINDS: ShellKind[] = ['bash', 'sh', 'pwsh', 'powershell', 'cmd', 'python']
const PARAM_TYPES: ParamType[] = ['text', 'path', 'list', 'table', 'secret']
const REPORT_KINDS: ReportKind[] = ['html', 'jsonl', 'log', 'csv', 'audit']
const EXEC_STATUSES: ExecStatus[] = ['pending', 'waiting', 'running', 'retry-wait', 'succeeded', 'failed', 'blocked', 'skipped', 'cancelled', 'uncertain', 'not-needed']
const ITEM_STATUSES: ItemStatus[] = ['pending', 'active', 'attention', 'cleaning-up', 'completed', 'failed', 'skipped', 'cancelled', 'not-run']

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const quote = (v: unknown) => (typeof v === 'string' ? `“${v}”` : JSON.stringify(v))

/** Checks of one object, with where it is for the message ("the step “Mount”", "parameter 2"). */
class At {
  constructor(
    readonly o: Obj,
    readonly where: string
  ) {}
  fail(what: string): never {
    throw new ShapeError(`${this.where}: ${what}.`)
  }
  str(k: string, optional = false): string | undefined {
    const v = this.o[k]
    if (v === undefined && optional) return undefined
    if (typeof v !== 'string') this.fail(v === undefined ? `“${k}” is missing` : `“${k}” is not a text`)
    return v as string
  }
  num(k: string): number {
    const v = this.o[k]
    if (typeof v !== 'number' || !Number.isFinite(v)) this.fail(v === undefined ? `“${k}” is missing` : `“${k}” is not a number`)
    return v as number
  }
  bool(k: string, optional = false) {
    const v = this.o[k]
    if (v === undefined && optional) return
    if (typeof v !== 'boolean') this.fail(v === undefined ? `“${k}” is missing` : `“${k}” is not true or false`)
  }
  oneOf<T extends string>(k: string, values: readonly T[], optional = false): T | undefined {
    const v = this.o[k]
    if (v === undefined && optional) return undefined
    if (typeof v !== 'string' || !values.includes(v as T)) this.fail(v === undefined ? `“${k}” is missing` : `“${k}” is ${quote(v)}, which this version of THOR UI does not know`)
    return v as T
  }
  arr(k: string, optional = false): unknown[] {
    const v = this.o[k]
    if (v === undefined && optional) return []
    if (!Array.isArray(v)) this.fail(v === undefined ? `“${k}” is missing` : `“${k}” is not a list`)
    return v as unknown[]
  }
  strs(k: string, optional = false): string[] {
    const a = this.arr(k, optional)
    if (a.some((x) => typeof x !== 'string')) this.fail(`“${k}” has an entry that is not a text`)
    return a as string[]
  }
  enums<T extends string>(k: string, values: readonly T[]): T[] {
    const a = this.strs(k)
    const bad = a.find((x) => !values.includes(x as T))
    if (bad !== undefined) this.fail(`“${k}” has ${quote(bad)}, which this version of THOR UI does not know`)
    return a as T[]
  }
  obj(k: string, where = `${this.where}, ${k}`): At {
    const v = this.o[k]
    if (!isObj(v)) this.fail(v === undefined ? `“${k}” is missing` : `“${k}” is not an object`)
    return new At(v as Obj, where)
  }
  each(k: string, check: (x: At, i: number) => void, name: (i: number, x: Obj) => string, optional = false) {
    this.arr(k, optional).forEach((x, i) => {
      if (!isObj(x)) this.fail(`entry ${i + 1} of “${k}” is not an object`)
      check(new At(x as Obj, name(i, x as Obj)), i)
    })
  }
}

const stepName = (s: Obj, i: number) => (typeof s.title === 'string' && s.title.trim() ? `The step “${s.title}”` : typeof s.key === 'string' ? `The step “${s.key}”` : `Step ${i + 1}`)

function checkParameter(p: At) {
  const type = p.oneOf('type', PARAM_TYPES)!
  p.str('name')
  p.str('label')
  p.str('description', true)
  p.bool('required')
  if (p.o.columns !== undefined) p.strs('columns')
  const d = p.o.default
  if (d === undefined) return
  const ok =
    type === 'list' ? Array.isArray(d) && d.every((x) => typeof x === 'string') : type === 'table' ? Array.isArray(d) && d.every((r) => Array.isArray(r) && r.every((x) => typeof x === 'string')) : typeof d === 'string'
  if (!ok) p.fail(`its default value does not fit a parameter of the kind “${type}”`)
}

function checkConfig(kind: StepKind, c: At) {
  switch (kind) {
    case 'input-list':
      c.strs('columns')
      c.arr('rows').forEach((r, i) => {
        if (!Array.isArray(r) || r.some((x) => typeof x !== 'string')) c.fail(`row ${i + 1} is not a list of texts`)
      })
      c.str('parameter', true)
      return
    case 'find-files':
    case 'find-folders':
      c.str('directory')
      c.strs('include')
      c.strs('exclude')
      c.bool('hidden')
      c.num('limit')
      if (kind === 'find-files') c.bool('recursive')
      else {
        c.num('depth')
        c.bool('split', true)
      }
      return
    case 'command': {
      c.oneOf('shell', SHELL_KINDS)
      c.str('script')
      c.str('workingDir', true)
      c.each('inputs', (x) => (x.str('name'), x.str('value')), (i) => `${c.where}, input ${i + 1}`)
      c.each('outputs', (x) => (x.str('name'), x.oneOf('kind', ['text', 'path', 'list'] as const), x.bool('required')), (i) => `${c.where}, output ${i + 1}`)
      c.num('timeoutMin')
      const checks = c.obj('checks', `${c.where}, its success checks`)
      if (checks.arr('exitCodes').some((x) => typeof x !== 'number' || !Number.isFinite(x))) checks.fail('“exitCodes” has an entry that is not a number')
      checks.str('outputContains', true)
      checks.str('pathExists', true)
      checks.str('verifyScript', true)
      return
    }
    case 'thor-scan': {
      c.oneOf('incompleteCoverage', ['warn', 'fail'] as const)
      const f = c.obj('scan', `${c.where}, its scan settings`)
      f.str('host')
      f.strs('roots')
      f.each('mappings', (m) => (m.str('current'), m.str('original')), (i) => `${f.where}, original location ${i + 1}`)
      f.oneOf('targetOs', ['Windows', 'Linux', 'auto'] as const)
      f.str('threads')
      f.str('sizeLimit')
      f.str('excludes')
      if (f.o.audit !== null) f.bool('audit')
      return
    }
    case 'publish-reports':
      c.str('scanStep')
      c.enums('reports', REPORT_KINDS)
      c.str('destination')
      c.str('fileName')
      c.oneOf('onCollision', ['fail', 'number'] as const)
      return
  }
}

function checkStep(s: At, cleanup: boolean) {
  s.str('id')
  s.str('key')
  s.str('title')
  s.str('description', true)
  const kind = s.oneOf('kind', STEP_KINDS)!
  checkConfig(kind, s.obj('config', s.where))
  const r = s.obj('retry', `${s.where}, its retries`)
  r.num('count')
  r.num('delaySec')
  s.oneOf('onFailure', ['stop', 'skip-item', 'pause'] as const)
  if (cleanup) {
    s.enums('when', ['success', 'failure', 'cancelled'] as const)
    s.strs('undoes')
  }
}

function checkNode(n: At) {
  if (n.o.kind !== 'for-each') return checkStep(n, false)
  n.str('id')
  n.str('key')
  n.str('title')
  n.str('collection')
  n.str('labelField', true)
  n.num('maxActive')
  n.num('maxItems')
  n.bool('confirmItems')
  n.each('steps', (s) => {
    if (s.o.kind === 'for-each') s.fail('a For each cannot be inside another For each')
    checkStep(s, false)
  }, (i, s) => stepName(s, i))
  n.each('cleanup', (s) => checkStep(s, true), (i, s) => stepName(s, i))
}

/**
 * Throws a ShapeError that says what is wrong and where, when this is not a definition this version of THOR UI can open in full. The
 * format and the schema version are checked first, so that a file of a newer version says so.
 */
export function checkDefinitionShape(raw: unknown): asserts raw is WorkflowDefinition {
  if (!isObj(raw) || raw.format !== 'thor-ui-workflow') throw new ShapeError('This is not a THOR UI workflow.')
  if (raw.schema !== 1) throw new ShapeError(`This workflow was saved by a newer version of THOR UI (format ${raw.schema}). Update THOR UI to open it.`)
  try {
    checkDefinitionBody(raw)
  } catch (e: any) {
    throw new ShapeError(`This workflow is incomplete or damaged. ${e?.message ?? e}`)
  }
}

function checkDefinitionBody(raw: Obj) {
  const d = new At(raw, 'The workflow')
  d.str('id')
  d.str('name')
  d.str('description')
  d.str('createdAt')
  d.str('updatedAt')
  d.each('parameters', checkParameter, (i, p) => (typeof p.name === 'string' ? `The parameter “${p.name}”` : `Parameter ${i + 1}`))
  d.each('steps', checkNode, (i, s) => (s.kind === 'for-each' ? 'The For each' : stepName(s, i)))
  d.each('cleanup', (s) => checkStep(s, true), (i, s) => stepName(s, i))
  if (raw.imported !== undefined) {
    const m = d.obj('imported', 'The workflow, its import record')
    m.str('at')
    m.str('file', true)
    m.str('reviewedAt', true)
  }
}

function checkExec(e: At, history = false) {
  e.str('stepId')
  e.oneOf('status', EXEC_STATUSES)
  e.each('attempts', (a) => {
    a.num('n')
    a.str('startedAt')
    a.arr('checks')
  }, (i) => `${e.where}, attempt ${i + 1}`)
  if (!history && e.o.attention !== undefined) e.bool('attention')
}

/**
 * The same for a run record: its definition, and the record of every step, item and attempt the run view and the engine read. A run file
 * that does not pass is set aside and reported, instead of breaking the list of runs.
 */
export function checkRunShape(raw: unknown): asserts raw is WorkflowRun {
  if (!isObj(raw) || raw.format !== 'thor-ui-workflow-run' || typeof raw.id !== 'string' || raw.schema !== 1) throw new ShapeError('This is not a workflow run of this version of THOR UI.')
  const r = new At(raw, 'The run')
  r.str('createdAt')
  r.str('endedAt', true)
  r.str('interruptedAt', true)
  try {
    checkDefinitionShape(raw.definition)
  } catch (e: any) {
    throw new ShapeError(`Its copy of the workflow is damaged. ${e?.message ?? e}`)
  }
  const def = raw.definition as WorkflowDefinition
  r.obj('control')
  r.obj('params')
  r.each('actions', (a) => (a.str('at'), a.str('action')), (i) => `The run, action ${i + 1}`)
  const nodes = r.arr('nodes')
  const cleanup = r.arr('cleanup')
  if (nodes.length !== def.steps.length || cleanup.length !== def.cleanup.length) r.fail('its steps do not match its workflow')
  nodes.forEach((n, i) => {
    const node = def.steps[i]
    if (!isObj(n)) r.fail(`the record of step ${i + 1} is not an object`)
    const at = new At(n as Obj, node.kind === 'for-each' ? 'The run, its For each' : `The run, the step “${node.title}”`)
    if (node.kind !== 'for-each') {
      if ('items' in (n as Obj)) at.fail('it is recorded as a For each')
      checkExec(at)
      if (at.o.stepId !== node.id) at.fail('it belongs to another step')
      return
    }
    at.str('nodeId')
    at.oneOf('status', ['pending', 'choosing', 'running', 'done', 'skipped', 'failed'] as const)
    at.each('items', (item) => {
      item.num('index')
      item.str('label')
      item.oneOf('status', ITEM_STATUSES)
      item.num('round')
      const steps = item.arr('steps')
      const clean = item.arr('cleanup')
      if (steps.length !== node.steps.length || clean.length !== node.cleanup.length) item.fail('its steps do not match the For each')
      item.each('steps', (e) => checkExec(e), (j) => `${item.where}, step ${j + 1}`)
      item.each('cleanup', (e) => checkExec(e), (j) => `${item.where}, cleanup step ${j + 1}`)
      item.each('history', (h) => {
        h.num('round')
        h.each('steps', (e) => checkExec(e, true), (j) => `${h.where}, step ${j + 1}`)
        h.each('cleanup', (e) => checkExec(e, true), (j) => `${h.where}, cleanup step ${j + 1}`)
      }, (j) => `${item.where}, earlier round ${j + 1}`)
    }, (j, item) => `The run, item ${typeof item.label === 'string' ? `“${item.label}”` : j + 1}`)
  })
  cleanup.forEach((e, i) => {
    if (!isObj(e)) r.fail(`the record of cleanup step ${i + 1} is not an object`)
    checkExec(new At(e as Obj, `The run, the cleanup step “${def.cleanup[i].title}”`))
  })
}
