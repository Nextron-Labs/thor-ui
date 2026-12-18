import type {
  AddFilterResult,
  FilterExportResult,
  FilterImportOpen,
  FilterImportResult,
  RuleChangeResult,
  RuleDetail,
  RuleList,
  CrossScanQuery,
  CrossScanResult,
  NoteState,
  HandoverResult,
  Capabilities,
  FindingDetail,
  FindingPage,
  FindingQuery,
  FlagCheck,
  IssueRow,
  PortalLookup,
  ProgressDetail,
  ReasonsPage,
  RunActionResult,
  RunDiagnostics,
  RunSummary,
  UnreadableScan,
  ScanDraft,
  Settings,
  SetupPick,
  SetupProgress,
  SetupResult,
  SkipResult,
  ThorInfo,
  TriageState,
  UtilAction,
  UtilResult,
  UsageSeries,
  ValidationIssue,
  WorkersSnapshot
} from '../shared/types'
import type { IssueGroup } from '../shared/issues'
import type { ExampleInfo } from '../shared/workflow/examples'
import type { RunView } from '../shared/workflow/status'
import type { ExecTarget, ParamValue, RetryPlan, RunListEntry, ShellInfo, WorkflowActionResult, WorkflowDefinition, WorkflowIssue, WorkflowListEntry } from '../shared/workflow/types'

export interface LabApi {
  testNotification(): Promise<{ ok: boolean; error?: string }>
  notificationStatus(): Promise<{ supported: boolean; error?: string }>
  /** What the page has not saved (undefined: nothing): closing, quitting and reloading ask first. */
  setUnsaved(what: string | undefined): Promise<void>
  onOpenRun(cb: (id: string) => void): () => void
  /** A notification about a workflow run was clicked. */
  onOpenWorkflowRun(cb: (id: string) => void): () => void
  getSettings(): Promise<Settings>
  setSettings(s: Settings): Promise<Settings>
  thorInfo(withLicenses: boolean, force?: boolean): Promise<ThorInfo>
  /** Shows the THOR folder in the file manager. */
  /** Opens the THOR folder; a message when it cannot (audit L-68). */
  openThorFolder(): Promise<string | undefined>
  pickFolder(title: string): Promise<string | null>
  pickFile(title: string): Promise<string | null>
  pickLicense(): Promise<string | null>
  importLicense(file: string): Promise<string>
  /** Customer Portal: the license for this workstation, or the contracts one could be issued on. */
  setupLookup(key: string): Promise<PortalLookup>
  /** Gets the license and, when there is no working THOR folder, the THOR program (to the default folder). `development` picks the development release of the tech preview. */
  setupInstall(key: string, pick: SetupPick, development: boolean): Promise<SetupResult>
  /** Downloads THOR for a license file the user already has (no THOR folder yet). */
  setupLicenseFile(file: string, development: boolean): Promise<SetupResult>
  setupCancel(): Promise<void>
  /** thor-util update (signatures) or upgrade (program and signatures) in the THOR folder. */
  utilRun(action: UtilAction, development: boolean): Promise<UtilResult>
  utilCancel(): Promise<void>
  onUtilProgress(cb: (line: string) => void): () => void
  onSetupProgress(cb: (p: SetupProgress) => void): () => void
  /** Asks THOR whether it accepts these custom flags (the text of Settings → Advanced). Uses the saved THOR folder. */
  checkFlags(text: string): Promise<FlagCheck>
  validate(d: ScanDraft): Promise<ValidationIssue[]>
  start(d: ScanDraft): Promise<{ summary?: RunSummary; issues: ValidationIssue[] }>
  searchRuns(query: CrossScanQuery): Promise<CrossScanResult>
  runs(): Promise<RunSummary[]>
  /** Scan folders whose run.json could not be used at the start, with the reason. */
  unreadableRuns(): Promise<UnreadableScan[]>
  /** Opens one of those folders; resolves to an error text when it could not be opened. */
  openUnreadableRun(dir: string): Promise<string>
  cancel(id: string): Promise<void>
  findings(id: string, q: FindingQuery): Promise<FindingPage>
  finding(id: string, seq: number): Promise<FindingDetail>
  /** What the reader decided about the findings of a scan: the exclusion filters and the relevant marks. Undefined for a scan that is not known. */
  triage(id: string): Promise<TriageState | undefined>
  /** Hides every finding that contains the text (a plain text, not case sensitive), the ones there are and the ones that arrive. */
  addFilter(id: string, text: string): Promise<AddFilterResult>
  removeFilter(id: string, filterId: string): Promise<TriageState | undefined>
  clearFilters(id: string): Promise<TriageState | undefined>
  /** Marks the finding with this number (and key, when known) relevant, or takes the mark off. */
  setRelevant(id: string, seq: number, on: boolean, key?: string): Promise<TriageState | undefined>
  /** Tries again to save the decisions about a scan that could not be saved. */
  retryTriage(id: string): Promise<TriageState | undefined>
  /** Removes several filters in one step (the Undo of an import). */
  removeFilters(id: string, ids: string[]): Promise<TriageState | undefined>
  /** Writes the text filters of a scan to a filter set file chosen in a save dialog. */
  exportFilters(id: string, meta?: { name?: string; description?: string }): Promise<FilterExportResult>
  /** Reads a filter set chosen in an open dialog and checks it whole; answers what it would do in this scan. Nothing is applied yet. */
  importFilters(id: string): Promise<FilterImportOpen>
  /** Adds the filters of a previewed set to the scan (merged, each text once, all or none). */
  applyFilterImport(id: string, token: string): Promise<FilterImportResult>
  /** Forgets a previewed set that will not be imported. */
  cancelFilterImport(token: string): Promise<void>
  /** The Undo of an import: removes the filters it added and activates the rules it deactivated, in one step. */
  undoFilterImport(id: string, ids: string[], keys: string[]): Promise<TriageState | undefined>
  /** The rules that matched the findings of a scan, with their numbers (the Matching rules tab). Undefined for a scan that is not known. */
  rules(id: string): Promise<RuleList | undefined>
  /** One rule of a scan: what it says about itself, where its findings are, what deactivating it does. */
  rule(id: string, key: string): Promise<RuleDetail | undefined>
  /** Deactivates rules: a finding is hidden when every rule that matched it is deactivated. */
  deactivateRules(id: string, list: { key: string; createdAt?: string }[]): Promise<RuleChangeResult>
  /** Activates deactivated rules again. */
  activateRules(id: string, keys: string[]): Promise<RuleChangeResult>
  /** Saves notes while the page waits (from beforeunload). One answer per note. */
  flushNotes(items: { id: string; seq: number; key: string; text: string; at?: string }[]): ({ ok: true } | { error: string })[] | { error: string }
  note(id: string, seq: number): Promise<NoteState>
  setNote(id: string, seq: number, key: string, text: string, at?: string): Promise<NoteState>
  exportHandover(id: string, format: 'html' | 'json', opts?: { includeNoted?: boolean }): Promise<HandoverResult>
  reasons(id: string, seq: number, q: { search?: string; offset: number; limit: number }): Promise<ReasonsPage>
  raw(id: string, seq: number): Promise<string>
  issues(id: string): Promise<IssueRow[]>
  /** The issues grouped as the Scan issues tab shows them, at most 50 occurrences per group (counts complete). */
  issueGroups(id: string): Promise<IssueGroup[]>
  /** Every distinct path the issues of one group name. */
  issuePaths(id: string, key: string): Promise<string[]>
  diagnostics(id: string): Promise<RunDiagnostics | undefined>
  progress(id: string): Promise<ProgressDetail | undefined>
  usage(id: string): Promise<UsageSeries | undefined>
  workers(id: string): Promise<WorkersSnapshot | undefined>
  skip(id: string, taskId: string): Promise<SkipResult>
  /** `powershell`: written for PowerShell, every argument a literal string. */
  command(id: string, form?: 'shell' | 'powershell'): Promise<string | undefined>
  /** Opens the scan's folder or report; a message when it cannot (the drive is gone, audit L-68). */
  open(id: string, what: 'folder' | 'report'): Promise<string | undefined>
  /** Archives a scan that has ended (on) or takes it out of the archive (off). */
  archive(id: string, on: boolean): Promise<RunActionResult>
  /** Bytes in the results folder of a scan; undefined when it cannot be read. */
  folderBytes(id: string): Promise<number | undefined>
  /** Deletes the results folder of a scan that has ended, for good, and drops the scan from the list. */
  remove(id: string): Promise<RunActionResult>
  copy(text: string): Promise<void>
  capabilities(): Promise<Capabilities>
  /** Shows the settings file in the file manager. */
  reveal(what: 'settings' | 'log'): Promise<void>
  /** Shows a handover file this session exported in its folder. */
  revealHandover(file: string): Promise<void>
  /** Versions, folders, what was found, and the end of the application's log: for support. */
  appDiagnostics(): Promise<string>
  /** How far the reading of the results folder after the start has got; and that it has finished (see Capabilities.restoring). */
  onRestoreProgress(cb: (p: { done: number; total: number }) => void): () => void
  lowDisk(): Promise<{ folder: string; free: number; limit: number } | null>
  onLowDisk(cb: (low: { folder: string; free: number; limit: number } | null) => void): () => void
  onRestored(cb: () => void): () => void
  /** Free space in bytes where a folder is (or would be created); undefined when it cannot be determined. */
  freeSpace(dir: string): Promise<number | undefined>
  onUpdate(cb: (s: RunSummary) => void): () => void
  // ---- Workflows ----
  /** Saved workflows with their last run, and files that could not be read. */
  workflows(): Promise<{ entries: WorkflowListEntry[]; problems: string[] }>
  workflow(id: string): Promise<WorkflowDefinition | undefined>
  saveWorkflow(def: WorkflowDefinition): Promise<{ definition?: WorkflowDefinition; issues?: WorkflowIssue[]; error?: string }>
  deleteWorkflow(id: string): Promise<void>
  duplicateWorkflow(id: string): Promise<WorkflowDefinition | undefined>
  validateWorkflow(def: WorkflowDefinition): Promise<WorkflowIssue[]>
  /** The shells of this computer; `refresh` looks again (after one was installed). */
  shells(refresh?: boolean): Promise<ShellInfo[]>
  workflowExamples(): Promise<ExampleInfo[]>
  /** A new, unsaved definition from an example, for this platform. */
  workflowFromExample(key: string): Promise<WorkflowDefinition | undefined>
  importWorkflow(): Promise<{ definition?: WorkflowDefinition; error?: string; cancelled?: boolean }>
  /** An imported workflow has been reviewed: it can start. */
  markWorkflowReviewed(id: string): Promise<WorkflowDefinition | undefined>
  exportWorkflow(id: string): Promise<{ ok?: boolean; path?: string; error?: string; cancelled?: boolean }>
  startWorkflow(id: string, params: Record<string, ParamValue>, secrets: Record<string, string>): Promise<{ runId?: string; issues?: WorkflowIssue[] }>
  workflowRuns(): Promise<RunListEntry[]>
  workflowRun(id: string): Promise<RunView | undefined>
  pauseWorkflowRun(id: string): Promise<WorkflowActionResult>
  resumeWorkflowRun(id: string, secrets?: Record<string, string>): Promise<WorkflowActionResult>
  stopWorkflowRun(id: string): Promise<WorkflowActionResult>
  retryPlan(id: string, target: ExecTarget): Promise<RetryPlan>
  retryStep(id: string, target: ExecTarget, secrets?: Record<string, string>): Promise<WorkflowActionResult>
  /** Decisions that let a run go on take the secrets it needs (needSecrets says which), as Continue and Retry do. */
  skipItem(id: string, index: number, secrets?: Record<string, string>): Promise<WorkflowActionResult>
  /** A failed item stopped the run: skip it and go on with the other items. */
  skipAndContinue(id: string, index: number, secrets?: Record<string, string>): Promise<WorkflowActionResult>
  /** Retries every item that failed, each from its failed step. */
  retryFailedItems(id: string, secrets?: Record<string, string>): Promise<WorkflowActionResult & { retried?: number; notes?: string[] }>
  chooseItems(id: string, indexes: number[], secrets?: Record<string, string>): Promise<WorkflowActionResult>
  resolveStep(id: string, target: ExecTarget, decision: 'run-again' | 'treated-as-failed' | 'treated-as-done', secrets?: Record<string, string>): Promise<WorkflowActionResult>
  runCleanupAnyway(id: string, target: ExecTarget, secrets?: Record<string, string>): Promise<WorkflowActionResult>
  markCleanupHandled(id: string, target: ExecTarget, secrets?: Record<string, string>): Promise<WorkflowActionResult>
  /** Ends a cleanup command that runs (one that hangs); the step then counts as failed. */
  endWorkflowCommand(id: string, target: ExecTarget): Promise<WorkflowActionResult>
  /** Opens a file of the run (an attempt's output) by its path inside the run folder. Resolves with an error text when it cannot. */
  openRunLog(id: string, rel: string): Promise<string | undefined>
  /** Opens the run folder, or the work folder an item left in place. */
  openRunFolder(id: string, item?: number): Promise<void>
  /** Shows a file the run published in its folder. */
  revealPublished(id: string, file: string): Promise<void>
  onWorkflowUpdate(cb: (e: RunListEntry) => void): () => void
}

declare global {
  interface Window {
    lab: LabApi
  }
}
