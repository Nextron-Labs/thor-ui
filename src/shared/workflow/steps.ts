import { emptyScanForm } from '../scanForm'
import type {
  CleanupStep,
  ForEachNode,
  ShellKind,
  Step,
  StepConfigs,
  StepKind,
  Template,
  ValueKind,
  WorkflowDefinition,
  WorkflowParameter
} from './types'

/**
 * The step catalog: what every kind of step is called, what it starts with, which values it produces and which of its fields take
 * references. A new kind of step is added here (and given an executor in main); the definition and run model stay as they are.
 */

export interface OutputInfo {
  name: string
  kind: ValueKind
  /** Fields of the records in a list of records. */
  fields?: string[]
  label: string
}

export interface StepTypeInfo {
  label: string
  /** One sentence for the Add step menu. */
  summary: string
  /** Allowed among the cleanup steps. */
  cleanup: boolean
}

export const STEP_TYPES: Record<StepKind, StepTypeInfo> = {
  'input-list': { label: 'Input list', summary: 'A list of values or records you enter, such as host names with their shares.', cleanup: false },
  'find-files': { label: 'Find files', summary: 'Files in a directory that match name patterns, for example disk images.', cleanup: false },
  'find-folders': { label: 'Find folders', summary: 'Subdirectories of a directory, by default only the immediate ones.', cleanup: false },
  command: { label: 'Command', summary: 'A command or script of your own, run with the shell you choose.', cleanup: true },
  'thor-scan': { label: 'THOR scan', summary: 'A THOR scan, configured like a new scan, that waits until its results are complete.', cleanup: false },
  'publish-reports': { label: 'Publish reports', summary: 'Copies the reports of a scan to a folder, without ever overwriting a file.', cleanup: true }
}

export const STEP_KINDS = Object.keys(STEP_TYPES) as StepKind[]

export const SHELLS: Record<ShellKind, { label: string; ext: string; windowsOnly?: boolean; varSyntax: (name: string) => string }> = {
  bash: { label: 'Bash', ext: 'sh', varSyntax: (n) => `"$${n}"` },
  sh: { label: 'POSIX sh', ext: 'sh', varSyntax: (n) => `"$${n}"` },
  pwsh: { label: 'PowerShell 7 (pwsh)', ext: 'ps1', varSyntax: (n) => `$env:${n}` },
  powershell: { label: 'Windows PowerShell', ext: 'ps1', windowsOnly: true, varSyntax: (n) => `$env:${n}` },
  cmd: { label: 'Command Prompt (cmd)', ext: 'cmd', windowsOnly: true, varSyntax: (n) => `"!${n}!"` },
  python: { label: 'Python 3', ext: 'py', varSyntax: (n) => `os.environ["${n}"]` }
}

export const SHELL_KINDS = Object.keys(SHELLS) as ShellKind[]

/** Shell for new Command steps: PowerShell on Windows, Bash elsewhere. */
export const defaultShell = (platform: string): ShellKind => (platform === 'win32' ? 'powershell' : 'bash')

/** Marks the commands of an example that the person has to replace. Validation refuses to start a workflow that still holds one. */
export const PLACEHOLDER = 'THOR-UI-PLACEHOLDER'

export const FIND_FILE_FIELDS = ['path', 'name', 'stem', 'ext', 'dir', 'size']
export const FIND_FOLDER_FIELDS = ['path', 'name', 'label', 'evidence']
export const SCAN_OUTPUTS: OutputInfo[] = [
  { name: 'scanId', kind: 'text', label: 'Scan ID' },
  { name: 'hostname', kind: 'text', label: 'Host name of the scan' },
  { name: 'resultsFolder', kind: 'text', label: 'Results folder' },
  { name: 'htmlReport', kind: 'text', label: 'HTML report' },
  { name: 'jsonLog', kind: 'text', label: 'JSON log' },
  { name: 'textLog', kind: 'text', label: 'Text log' },
  { name: 'csv', kind: 'text', label: 'CSV file' },
  { name: 'state', kind: 'text', label: 'Final state' },
  { name: 'coverage', kind: 'text', label: 'Coverage (complete or incomplete)' },
  { name: 'alerts', kind: 'text', label: 'Number of alerts' },
  { name: 'warnings', kind: 'text', label: 'Number of warnings' },
  { name: 'notices', kind: 'text', label: 'Number of notices' }
]
export const LOOP_OUTPUTS: OutputInfo[] = [
  { name: 'total', kind: 'text', label: 'Items' },
  { name: 'completed', kind: 'text', label: 'Items completed' },
  { name: 'failed', kind: 'text', label: 'Items failed or skipped' }
]

export const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`).replace(/-/g, '').slice(0, 12)

/** A key from a title: "Mount image read-only" → "mount-image-read-only", unique among `taken`. */
export function keyFor(title: string, taken: Iterable<string>): string {
  // “work” is the work folder of each item (validate.ts RESERVED_KEYS).
  const used = new Set([...taken, 'work'])
  const base = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '') || 'step'
  const start = /^[a-z_]/.test(base) ? base : `step-${base}`
  let key = start
  for (let n = 2; used.has(key); n++) key = `${start}-${n}`
  return key
}

export function defaultConfig<K extends StepKind>(kind: K, platform: string): StepConfigs[K] {
  const configs: StepConfigs = {
    'input-list': { columns: ['value'], rows: [] },
    'find-files': { directory: '', include: ['*'], exclude: [], recursive: false, hidden: false, limit: 1000 },
    'find-folders': { directory: '', include: ['*'], exclude: [], depth: 1, hidden: false, limit: 1000 },
    command: { shell: defaultShell(platform), script: '', inputs: [], outputs: [], timeoutMin: 60, checks: { exitCodes: [0] } },
    'thor-scan': { scan: emptyScanForm(), incompleteCoverage: 'warn' },
    'publish-reports': { scanStep: '', reports: ['html'], destination: '', fileName: '{{ scan.hostname }}_{{ scan.date }}_{{ scan.id }}_{{ file.name }}', onCollision: 'fail' }
  }
  return configs[kind] as StepConfigs[K]
}

/**
 * A new step. Inside the For each it is set to skip the item when it fails, so that one item that cannot be processed (a damaged image at
 * position 3 of 40) does not hold back the others (audit M-50); a step that runs once stops the workflow.
 */
export function newStep<K extends StepKind>(kind: K, def: WorkflowDefinition, platform: string, title = STEP_TYPES[kind].label, where: 'main' | 'loop' = 'main'): Step {
  return { id: newId(), key: keyFor(title, allKeys(def)), kind, title, config: defaultConfig(kind, platform), retry: { count: 0, delaySec: 10 }, onFailure: where === 'loop' ? 'skip-item' : 'stop' } as Step
}

export function newCleanupStep(kind: 'command' | 'publish-reports', def: WorkflowDefinition, platform: string, title?: string): CleanupStep {
  return { ...newStep(kind, def, platform, title), when: ['success', 'failure', 'cancelled'], undoes: [] } as CleanupStep
}

export function newForEach(def: WorkflowDefinition, collection = ''): ForEachNode {
  return { kind: 'for-each', id: newId(), key: keyFor('each item', allKeys(def)), title: 'For each item', collection, maxActive: 1, maxItems: 1000, confirmItems: false, steps: [], cleanup: [] }
}

export function newDefinition(name = 'New workflow'): WorkflowDefinition {
  const now = new Date().toISOString()
  return { format: 'thor-ui-workflow', schema: 1, id: newId(), name, description: '', parameters: [], steps: [], cleanup: [], createdAt: now, updatedAt: now }
}

/** Every step of a definition with where it is: top level, inside the For each, or among the cleanup steps of either. */
export interface Placed {
  step: Step | CleanupStep
  section: 'main' | 'loop' | 'loop-cleanup' | 'cleanup'
  /** Index within its section. */
  index: number
  loop?: ForEachNode
  /** Index of the top-level node (the step itself, or its For each). */
  nodeIndex?: number
}

export function placedSteps(def: WorkflowDefinition): Placed[] {
  const out: Placed[] = []
  def.steps.forEach((n, nodeIndex) => {
    if (n.kind === 'for-each') {
      n.steps.forEach((step, index) => out.push({ step, section: 'loop', index, loop: n, nodeIndex }))
      n.cleanup.forEach((step, index) => out.push({ step, section: 'loop-cleanup', index, loop: n, nodeIndex }))
    } else out.push({ step: n, section: 'main', index: nodeIndex, nodeIndex })
  })
  def.cleanup.forEach((step, index) => out.push({ step, section: 'cleanup', index }))
  return out
}

export const findStep = (def: WorkflowDefinition, id: string) => placedSteps(def).find((p) => p.step.id === id)

export function allKeys(def: WorkflowDefinition): string[] {
  const keys = placedSteps(def).map((p) => p.step.key)
  for (const n of def.steps) if (n.kind === 'for-each') keys.push(n.key)
  return keys
}

export const isCleanup = (s: Step | CleanupStep): s is CleanupStep => 'when' in s

/** The values a step produces, as later steps can reference them (steps.<key>.<name>). */
export function stepOutputs(step: Step, params: WorkflowParameter[]): OutputInfo[] {
  switch (step.kind) {
    case 'input-list': {
      const p = step.config.parameter ? params.find((x) => x.name === step.config.parameter) : undefined
      const columns = p ? (p.type === 'table' ? p.columns ?? [] : []) : step.config.columns
      const items: OutputInfo = columns.length > 1 ? { name: 'items', kind: 'records', fields: columns, label: 'The rows' } : { name: 'items', kind: 'list', label: 'The values' }
      return [items, { name: 'count', kind: 'text', label: 'Number of items' }]
    }
    case 'find-files':
      return [{ name: 'files', kind: 'records', fields: FIND_FILE_FIELDS, label: 'Files found' }, { name: 'count', kind: 'text', label: 'Number of files' }]
    case 'find-folders':
      return [{ name: 'folders', kind: 'records', fields: FIND_FOLDER_FIELDS, label: 'Folders found' }, { name: 'count', kind: 'text', label: 'Number of folders' }]
    case 'command':
      return step.config.outputs.map((o) => ({ name: o.name, kind: o.kind === 'list' ? 'list' : 'text', label: o.kind === 'path' ? 'Path' : o.kind === 'list' ? 'List' : 'Text' }))
    case 'thor-scan':
      return SCAN_OUTPUTS
    case 'publish-reports':
      return [{ name: 'published', kind: 'list', label: 'Published files' }, { name: 'destination', kind: 'text', label: 'Destination folder' }]
  }
}

/** A field of a step that takes references: where it is, and what may stand in it. */
export interface TemplateField {
  field: string
  label: string
  value: Template
  /** 'list': a sole reference to a list is allowed (a list input, a collection). */
  context: 'text' | 'list'
  /** Secrets may only reach a command as an input (environment variable). */
  secretAllowed: boolean
  /** Extra names valid only in this field (the publish file name's file.* and scan.*). */
  locals?: string[]
  set: (step: Step, value: Template) => void
}

export const PUBLISH_LOCALS = ['file.name', 'file.stem', 'file.ext', 'scan.hostname', 'scan.id', 'scan.date']

export function templateFields(step: Step): TemplateField[] {
  const fields: TemplateField[] = []
  const add = (field: string, label: string, value: Template | undefined, set: TemplateField['set'], extra: Partial<TemplateField> = {}) =>
    fields.push({ field, label, value: value ?? '', context: 'text', secretAllowed: false, set, ...extra })
  switch (step.kind) {
    case 'input-list':
      step.config.rows.forEach((row, r) =>
        row.forEach((cell, c) => add(`rows.${r}.${c}`, `Row ${r + 1}, ${step.config.columns[c] ?? `column ${c + 1}`}`, cell, (s, v) => { (s.config as StepConfigs['input-list']).rows[r][c] = v }))
      )
      break
    case 'find-files':
    case 'find-folders':
      add('directory', 'Directory', step.config.directory, (s, v) => { (s.config as StepConfigs['find-files']).directory = v })
      break
    case 'command': {
      const c = step.config
      add('workingDir', 'Working directory', c.workingDir, (s, v) => { (s.config as StepConfigs['command']).workingDir = v })
      c.inputs.forEach((input, i) => add(`inputs.${i}`, `Input ${input.name || i + 1}`, input.value, (s, v) => { (s.config as StepConfigs['command']).inputs[i].value = v }, { context: 'list', secretAllowed: true }))
      add('checks.pathExists', 'Path that must exist', c.checks.pathExists, (s, v) => { (s.config as StepConfigs['command']).checks.pathExists = v })
      break
    }
    case 'thor-scan': {
      const f = step.config.scan
      add('scan.host', 'Source host name', f.host, (s, v) => { (s.config as StepConfigs['thor-scan']).scan.host = v })
      f.roots.forEach((root, i) => add(`scan.roots.${i}`, `Evidence directory ${i + 1}`, root, (s, v) => { (s.config as StepConfigs['thor-scan']).scan.roots[i] = v }))
      f.mappings.forEach((m, i) => {
        add(`scan.mappings.${i}.current`, `Original location ${i + 1}: path here`, m.current, (s, v) => { (s.config as StepConfigs['thor-scan']).scan.mappings[i].current = v })
        add(`scan.mappings.${i}.original`, `Original location ${i + 1}: original path`, m.original, (s, v) => { (s.config as StepConfigs['thor-scan']).scan.mappings[i].original = v })
      })
      add('scan.excludes', 'Exclusions', f.excludes, (s, v) => { (s.config as StepConfigs['thor-scan']).scan.excludes = v })
      break
    }
    case 'publish-reports':
      add('destination', 'Destination folder', step.config.destination, (s, v) => { (s.config as StepConfigs['publish-reports']).destination = v })
      add('fileName', 'File name', step.config.fileName, (s, v) => { (s.config as StepConfigs['publish-reports']).fileName = v }, { locals: PUBLISH_LOCALS })
      break
  }
  return fields
}

/** Deep copy (definitions are plain JSON). */
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
