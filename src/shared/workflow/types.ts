import type { ScanForm } from '../scanForm'

/**
 * Workflows chain steps (find the targets, prepare them with the user's own commands, scan them with THOR, copy the reports) and can
 * repeat part of the chain for every item of a collection. A definition is what the person edits and saves; a run is one execution of
 * it and keeps its own copy of the definition, so editing a saved workflow never changes what a run did or will do.
 */

/** Text that may hold references to workflow values, e.g. "{{ item.path }}" (see refs.ts). */
export type Template = string

/** A value a step produces or a reference stands for: a text, a record (one item of a table), or a list of either. */
export type WfValue = string | WfRecord | WfValue[]
export type WfRecord = { [field: string]: string }

/**
 * Where a secret was concealed in a value that is kept (an output, an item): the text there, with each secret named by its parameter and
 * the form it had (as typed, base64, URL-encoded, …). The secret itself is never kept; with it entered again the value can be put together.
 */
export type SecretPart = string | { secret: string; form: string }
export interface SecretSpot {
  /** The way to the text inside the value: field names and list positions, empty for a text value. */
  at: (string | number)[]
  parts: SecretPart[]
}

/**
 * What a reference holds, for checking a definition before it runs: a text, a list of texts, or a list of records with these fields.
 * A list can be iterated over; only a text can be written into a field.
 */
export type ValueKind = 'text' | 'list' | 'records'

/** The interpreters a Command step can run its script with. Nothing is translated between them: the script is the person's own. */
export type ShellKind = 'bash' | 'sh' | 'pwsh' | 'powershell' | 'cmd' | 'python'

export type ParamType = 'text' | 'path' | 'list' | 'table' | 'secret'

/** text, path and secret: a text; list: one value per entry; table: rows, in the order of the parameter's columns. */
export type ParamValue = string | string[] | string[][]

export interface WorkflowParameter {
  /** Referenced as params.<name>. */
  name: string
  label: string
  type: ParamType
  description?: string
  required: boolean
  /** Not for secrets: they are asked for at every start and never saved. */
  default?: ParamValue
  /** Columns of a table, e.g. ["host", "share"]: each row becomes a record with these fields. */
  columns?: string[]
}

export type StepKind = 'input-list' | 'find-files' | 'find-folders' | 'command' | 'thor-scan' | 'publish-reports'

/** What happens when a step has failed and its retries are used up. Skipping an item is only possible inside a For each. */
export type FailureAction = 'stop' | 'skip-item' | 'pause'

export interface InputListConfig {
  /** One column: the items are plain values ({{ item }}); several: records ({{ item.host }}). */
  columns: string[]
  rows: Template[][]
  /** Take the rows from a list or table parameter instead of the rows above. */
  parameter?: string
}

export interface FindFilesConfig {
  directory: Template
  /** Name patterns (*, ?, [...]; ** with recursion), e.g. "*.E01". A file must match one of them. */
  include: string[]
  exclude: string[]
  /** Also look in subdirectories (off: only the directory itself). */
  recursive: boolean
  /** Names that start with a dot. */
  hidden: boolean
  /** More matches than this fail the step instead of starting work on all of them. */
  limit: number
}

export interface FindFoldersConfig {
  directory: Template
  include: string[]
  exclude: string[]
  /** 1: the immediate subdirectories only. */
  depth: number
  /**
   * Divide the directory at the depth so that every file below it is in exactly one result (the patterns to include do not apply): the
   * folders at the depth, shallower folders without subdirectories, and the folders above the depth with only their own files.
   */
  split?: boolean
  hidden: boolean
  limit: number
}

/** A workflow value handed to a command, as an environment variable. Values never become part of the script text. */
export interface CommandInput {
  name: string
  value: Template
}

export interface OutputDecl {
  name: string
  kind: 'text' | 'path' | 'list'
  /** A required output the command did not report fails the step, so nothing that needs it runs. */
  required: boolean
}

export interface CommandChecks {
  /** Exit codes that count as success. */
  exitCodes: number[]
  /** The output (stdout and stderr) must contain this text. */
  outputContains?: string
  /** This path must exist afterwards. */
  pathExists?: Template
  /** A second script in the same shell, with the same inputs and the outputs of the first: it must exit with 0. */
  verifyScript?: string
}

export interface CommandConfig {
  shell: ShellKind
  script: string
  workingDir?: Template
  inputs: CommandInput[]
  outputs: OutputDecl[]
  /** Minutes per attempt; 0 has no limit. */
  timeoutMin: number
  checks: CommandChecks
}

export interface ThorScanConfig {
  /** The New scan form, with references allowed in the host name, the evidence directories, the original locations and the exclusions. */
  scan: ScanForm
  /** A scan whose coverage is incomplete (sources lost, issues): a warning, or a failed step. */
  incompleteCoverage: 'warn' | 'fail'
}

export type ReportKind = 'html' | 'jsonl' | 'log' | 'csv' | 'audit'

export interface PublishConfig {
  /** Key of the THOR scan step whose scan is published. */
  scanStep: string
  reports: ReportKind[]
  destination: Template
  /** Name of each copy. Besides workflow values it can use {{ file.name }}, {{ file.stem }}, {{ file.ext }}, {{ scan.hostname }}, {{ scan.id }} and {{ scan.date }}. */
  fileName: Template
  /** When a file of that name exists: fail, or add -2, -3, … Existing files are never overwritten. */
  onCollision: 'fail' | 'number'
}

export interface StepConfigs {
  'input-list': InputListConfig
  'find-files': FindFilesConfig
  'find-folders': FindFoldersConfig
  command: CommandConfig
  'thor-scan': ThorScanConfig
  'publish-reports': PublishConfig
}

interface StepOf<K extends StepKind> {
  /** Internal and stable. */
  id: string
  /** Referenced as steps.<key>; the person can change it, and references follow. */
  key: string
  kind: K
  /** The person's name for what the step does, e.g. "Mount image read-only". THOR UI knows nothing about the operation itself. */
  title: string
  description?: string
  config: StepConfigs[K]
  retry: { count: number; delaySec: number }
  onFailure: FailureAction
}

export type Step = { [K in StepKind]: StepOf<K> }[StepKind]

/** When a cleanup step applies, by the outcome of its scope (the item, or the whole run). */
export type Outcome = 'success' | 'failure' | 'cancelled'

export type CleanupStep = Step & {
  when: Outcome[]
  /** Keys of the steps whose effect this step undoes (e.g. the mount it unmounts). It is only needed when one of them was started. */
  undoes: string[]
}

export interface ForEachNode {
  kind: 'for-each'
  id: string
  key: string
  title: string
  /** A reference to a list: a parameter or the output of an earlier step. */
  collection: Template
  /** Field of a record that names an item in the run view (default: name, path, or the first field). */
  labelField?: string
  /** Items in progress at the same time. Bounds preparation, commands and work folders as well as scans. */
  maxActive: number
  /** A collection with more items fails the step instead of starting work on all of them. */
  maxItems: number
  /** Stop once the items are known and let the person choose which to process. */
  confirmItems: boolean
  steps: Step[]
  /** Runs for every item, after its steps, as configured. */
  cleanup: CleanupStep[]
}

export type WorkflowNode = Step | ForEachNode

export const isForEach = (n: WorkflowNode): n is ForEachNode => n.kind === 'for-each'

export interface WorkflowDefinition {
  format: 'thor-ui-workflow'
  schema: 1
  id: string
  name: string
  description: string
  parameters: WorkflowParameter[]
  /** In order: steps that run once, at most one For each, and more steps that run once. */
  steps: WorkflowNode[]
  /** Runs once at the end, as configured. */
  cleanup: CleanupStep[]
  createdAt: string
  updatedAt: string
  /**
   * It came from a file: it does not start until the person has looked at what it runs (its commands, where it publishes), audit M-47.
   * Kept by the application: saving in the editor does not change it, and an export leaves it out.
   */
  imported?: { at: string; file?: string; reviewedAt?: string }
}

// ---- Runs ----

export type RunStatus =
  | 'running'
  | 'pausing'
  | 'paused'
  | 'needs-attention'
  | 'stopping'
  | 'completed'
  | 'completed-with-failures'
  | 'failed'
  | 'stopped'
  | 'interrupted'

export type ItemStatus =
  | 'pending'
  | 'active'
  | 'attention'
  | 'cleaning-up'
  | 'completed'
  /** A step failed here and its policy stopped the run. */
  | 'failed'
  /** A step failed here and the item was skipped (by its policy or by the person); the failure is kept. */
  | 'skipped'
  | 'cancelled'
  /** Never started: the run stopped first, or the item was not selected. */
  | 'not-run'

export type ExecStatus =
  | 'pending'
  /** Its scan waits in the queue, or THOR cannot be asked yet (license check busy, thor-util at work). */
  | 'waiting'
  | 'running'
  | 'retry-wait'
  | 'succeeded'
  | 'failed'
  /** A value it needs is missing: it was not started. */
  | 'blocked'
  | 'skipped'
  | 'cancelled'
  /** It was running when THOR UI ended, or it could not be confirmed that it stopped: what it did is not known. */
  | 'uncertain'
  /** A cleanup step that did not apply. */
  | 'not-needed'

export interface CheckResult {
  label: string
  ok: boolean
  detail?: string
}

/** What a command was given, as shown in the run view: secrets are concealed, here and everywhere else. */
export interface CommandPreview {
  shell: ShellKind
  interpreter?: string
  script: string
  workingDir?: string
  inputs: { name: string; value: string; sensitive?: boolean }[]
}

export interface ScanRef {
  id: string
  hostname: string
  state: string
  partial: boolean
  counts: { Alert: number; Warning: number; Notice: number }
  resultsFolder: string
}

export interface PublishedFile {
  report: ReportKind
  source: string
  path: string
  bytes: number
  sha256: string
  /** The same file was published by an earlier attempt of this step. */
  already?: boolean
}

export interface Attempt {
  n: number
  /** Saved before anything is started, so that after a crash it is known whether it may have started. */
  phase: 'prepared' | 'launching' | 'running' | 'ended'
  startedAt: string
  launchedAt?: string
  endedAt?: string
  durationMs?: number
  preview?: CommandPreview
  pid?: number
  exitCode?: number | null
  signal?: string | null
  timedOut?: boolean
  /** Relative to the run folder. */
  logFile?: string
  outputTail?: string
  outputBytes?: number
  checks: CheckResult[]
  outputs?: Record<string, WfValue>
  /** Where secrets were concealed in the outputs (a cleanup gets the real values of a step that failed). */
  outputSpots?: SecretSpot[]
  warnings?: string[]
  scan?: ScanRef
  published?: PublishedFile[]
  /** Why it waits (a queued scan, a license check that is busy). */
  waiting?: string
  outcome?: 'succeeded' | 'failed' | 'timed-out' | 'not-launched' | 'cancelled' | 'interrupted' | 'uncertain'
  terminationUnconfirmed?: boolean
  error?: string
}

export interface StepExec {
  stepId: string
  status: ExecStatus
  attempts: Attempt[]
  /** The outputs of the successful attempt. */
  outputs?: Record<string, WfValue>
  /** Where secrets were concealed in the outputs: the steps after it get the real values (audit L-10). */
  outputSpots?: SecretSpot[]
  /** Why it was skipped, blocked or not needed, or what it waits for from the person. */
  reason?: string
  /** It waits for a decision of the person (retry, skip the item, stop). */
  attention?: boolean
  /** A cleanup step ran for it: its effect was undone, or that cleanup failed and nobody knows. */
  effect?: { state: 'undone' | 'unknown'; by: string; at: string; /** The person decided it (marked as handled, treated as done or failed), the step did not run. */ handled?: boolean }
  /** What the person decided about an uncertain step. */
  resolution?: 'run-again' | 'treated-as-failed' | 'treated-as-done'
  /** A cleanup step the person told to run although a command of its scope could not be confirmed to have ended. */
  force?: boolean
}

export interface ItemRun {
  index: number
  label: string
  value: WfValue
  /** Where secrets were concealed in the value (from the output of a step): its steps get the real value. */
  valueSpots?: SecretSpot[]
  status: ItemStatus
  outcome?: Outcome
  /** Goes up when a retry reopens the item; the earlier steps are kept in history. */
  round: number
  steps: StepExec[]
  cleanup: StepExec[]
  history: { round: number; steps: StepExec[]; cleanup: StepExec[] }[]
  startedAt?: string
  endedAt?: string
  /** What the item becomes once its cleanup has run. */
  closing?: 'completed' | 'failed' | 'skipped' | 'cancelled'
  /** A work folder that was not empty after cleanup and was left where it is (it may hold a mount point). */
  workDirLeft?: string
}

export interface LoopExec {
  nodeId: string
  status: 'pending' | 'choosing' | 'running' | 'done' | 'skipped' | 'failed'
  /** When the items were taken from the collection. They do not change afterwards. */
  collectedAt?: string
  items: ItemRun[]
  reason?: string
}

export type NodeExec = StepExec | LoopExec
export const isLoopExec = (n: NodeExec): n is LoopExec => 'items' in n

export interface RunControl {
  pause?: { at: string; reason: 'user' | 'attention' }
  stop?: { at: string; reason: 'user' | 'policy' | 'app-quit' }
}

export interface WorkflowRun {
  format: 'thor-ui-workflow-run'
  schema: 1
  id: string
  definition: WorkflowDefinition
  /** Secrets appear as { secret: true }: their values are never saved. */
  params: Record<string, ParamValue | { secret: true }>
  status: RunStatus
  createdAt: string
  endedAt?: string
  /** THOR UI ended while this run had work in progress. */
  interruptedAt?: string
  control: RunControl
  /** One per node of the definition, in the same order. */
  nodes: NodeExec[]
  cleanup: StepExec[]
  /** What the person did after the start: retries, skips, decisions. */
  actions: { at: string; action: string; target?: string }[]
  /** The workflow cleanup has been evaluated; it runs once per run. */
  cleanupDone?: boolean
}

/** Where a step execution is: at the top level of the run, or in an item. */
export interface ExecTarget {
  item?: number
  stepId: string
}

/** Shell availability on this computer, as main found it. */
export interface ShellInfo {
  kind: ShellKind
  available: boolean
  /** Resolved executable. */
  path?: string
  /** Why it is unavailable, or something to know about it (bash on Windows that is WSL's). */
  note?: string
}

export interface WorkflowIssue {
  stepId?: string
  field?: string
  message: string
  severity: 'error' | 'warning'
}

/** A saved definition with what the list shows about it. */
export interface WorkflowListEntry {
  definition: WorkflowDefinition
  lastRun?: { id: string; status: RunStatus; createdAt: string; choosing?: boolean }
  /** The file could not be read: it was set aside with this name. */
  problem?: string
}

export interface RunListEntry {
  id: string
  workflowId: string
  name: string
  status: RunStatus
  createdAt: string
  endedAt?: string
  items?: { total: number; completed: number; failed: number; skipped: number; cancelled: number; active: number; pending: number }
  /** Items, and steps that run once, with a warning (a scan with incomplete coverage or scan issues, places a search could not read). */
  warnings?: number
  scanIds: string[]
  outstanding: number
  /** Open actions about cleanup (failed, could not run, end not known, a work folder left): an ended run says so beside its status (audit L-57). */
  cleanupOutstanding?: number
  /** It waits for the person to choose the items of its loop: a planned stop, not a failure. */
  choosing?: boolean
}

/** What a retry of a failed step would run. */
export interface RetryPlan {
  ok: boolean
  /** 'direct': only the step (and what follows it); 'from': earlier steps run again first. */
  mode?: 'direct' | 'from'
  steps: { stepId: string; title: string; reason: string }[]
  /** Why it cannot be retried. */
  reason?: string
  /** What else the retry sets going, in words (the rest of the item, items a stop left out, the workflow cleanup of a reopened run). */
  notes?: string[]
}

export type WorkflowActionResult = { ok: true } | { ok: false; error?: string; needSecrets?: string[] }
