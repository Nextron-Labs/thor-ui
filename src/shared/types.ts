export type TargetOs = 'Windows' | 'Linux' | 'auto'

/** A directory whose contents are scanned (-p). */
export interface ScanRoot {
  path: string
  /** Only the files directly in the directory, not its subdirectories (THOR's path suffix :NOWALK). */
  withoutSubfolders?: boolean
}

/**
 * Relates an accessible location to an original source-system location
 * (--path-remap current:original). Never adds a scan root by itself.
 */
export interface PathMapping {
  /** Accessible path on the forensic workstation, e.g. F:\ or /mnt/image1 */
  current: string
  /** Original location, e.g. C:\ or / */
  original: string
}

/**
 * How THOR scans the evidence directories.
 *  - 'lab': THOR's forensic lab mode (--lab), which needs a Forensic Lab license.
 *  - 'filescan': the file scan module with the lab mode's settings applied one by one (the "Filescan" fallback of the THOR manual).
 *    It works with every license, THOR Lite included, but THOR then runs one scan at a time and offers no host name rewrite and no
 *    original locations.
 */
export type ScanMode = 'lab' | 'filescan'

export interface SourceHealth {
  path: string
  status: 'available' | 'empty' | 'unavailable' | 'changed' | 'timeout'
  checkedAt: string
  identity?: { realPath: string; device: string; inode: string }
  detail?: string
}

/** A scan started by a workflow: the run, item and step it belongs to. Shown on the scan, with links back to the run. */
export interface ScanOrigin {
  kind: 'workflow'
  workflowId: string
  workflowName: string
  workflowRunId: string
  /** The item of the For each it was started for, when it was. */
  itemIndex?: number
  itemLabel?: string
  stepKey: string
  stepTitle: string
  /** Scans of the same workflow expected to run at the same time (the items it runs at once), so each takes its share of the CPU budget. */
  together?: number
}

export interface RunConfig {
  /** Set for scans a workflow started. */
  origin?: ScanOrigin
  /** Read-only source identity captured when the scan was created. */
  sourceBaseline?: SourceHealth[]
  id: string
  /** Absent in runs saved before file scan mode existed: those are lab scans. */
  mode?: ScanMode
  /**
   * Whether the source host name is passed to THOR (--overwrite-hostname) so it appears in the results. Absent means "as the mode
   * does it": lab scans do, file scans do not. When it is not passed, the host name is only this application's name for the scan.
   */
  rewriteHostname?: boolean
  evidenceLabel: string
  sourceHostname: string
  roots: ScanRoot[]
  mappings: PathMapping[]
  targetOs: TargetOs
  /** Worker threads THOR was started with (--threads). Always explicit, and fixed for the lifetime of the scan. */
  threads: number
  /** The thread count was not chosen for this scan: it is the scan's share of the CPU budget, set when THOR starts. */
  threadsAuto?: boolean
  /** With automatic threads: the scans the budget was shared by when THOR started (this one included), when more than one. */
  threadsShared?: number
  /** e.g. "200MB"; undefined keeps the THOR Lab default. */
  fileSizeLimit?: string
  excludePaths: string[]
  /**
   * The custom flags of Settings → Advanced, as THOR received them: split into arguments when the scan was created, so that the scan
   * keeps what it was started with when the setting changes later. Added to the end of THOR's command line. Absent: none.
   */
  customFlags?: string[]
  auditTrail: boolean
  outputDir: string
  createdAt: string
}

export type RunState =
  | 'Queued'
  | 'Starting'
  | 'Running'
  | 'Finalizing'
  | 'Completed'
  | 'Completed with issues'
  | 'Failed'
  | 'Cancelling'
  | 'Cancelled'
  | 'Interrupted'

export type Severity = 'Alert' | 'Warning' | 'Notice'

/** Lightweight finding row for lists. The full record stays in the THOR log and is read on demand. */
export interface FindingRow {
  /** Stable arrival index within the run (log order). */
  seq: number
  severity: Severity
  score?: number
  module: string
  /** THOR's original message, e.g. "Malicious file found". */
  message: string
  time: string
  /** Subject type reported by THOR, e.g. "file" or "log line". */
  kind: string
  /** Object identity: file name, or e.g. "Log line 190". */
  name: string
  /** Location of the object: its directory, or the file a log line belongs to. */
  dir?: string
  /** Location for display. For objects inside an archive it starts at the archive file, keeping that context visible. */
  location?: string
  /** Full original path of the object, when it has one. */
  path?: string
  reasonCount: number
  /** Rule name of the highest-scoring reason. */
  topRule?: string
  topSummary?: string
  /** Archive/container chain reported by THOR (unpack_source), e.g. ["GZIP", "TAR"]. */
  archive?: string[]
  /** The finding carries issues reported by THOR (for example truncated content). */
  hasIssues?: boolean
  /** What THOR reported, in words (see shared/issues.ts): the tooltip of the icon in the list says it. */
  issueNotes?: string[]
  /**
   * Marked relevant by the person reading the results. That is their own information, kept apart from THOR's: the score and the
   * severity above are never changed by it.
   */
  relevant?: RelevantMark
  /** The reader wrote an analyst note on this finding (notes.ts). */
  hasNote?: boolean
  /**
   * Identity of the finding (see recordKey in main/findings.ts), as the list read it. A decision about the row is sent with it, so it
   * cannot land on another finding.
   */
  key?: string
}

/** The mark of a finding the reader called relevant. Relevant findings are listed first, whatever the sort, and no filter hides them. */
export interface RelevantMark {
  /** When it was marked (ISO time). */
  at: string
  /** The finding contains the text of this many exclusion filters. It stays visible because it is relevant. */
  excludedBy?: number
  /** Every rule that matched it is deactivated. It stays visible because it is relevant. */
  rulesOff?: boolean
}

export type FindingSort = 'level' | 'score' | 'object' | 'reasons' | 'module'

export interface FindingQuery {
  search?: string
  severity?: Severity | 'all'
  module?: string
  /** Only the findings marked relevant. */
  relevantOnly?: boolean
  /** Only the findings with an analyst note. */
  withNotes?: boolean
  /**
   * List first the findings that were relevant at this revision of the decisions (the one the list was opened at), not the ones marked
   * since: a mark does not move its row (nor does taking it off) until the list is sorted, filtered or refreshed. The row shows the mark
   * at once. Without it, the marks as they are now.
   */
  firstAsOf?: number
  /** Also say where this finding (by its number) is in the list: `located` in the answer, -1 when it is not in it. */
  locate?: number
  /** Only the findings that contain the text of this exclusion filter, which are the ones it hides (and the relevant ones it leaves). */
  hiddenBy?: string
  /** Only the findings this rule matched (its key, see shared/rules.ts): a lens like the module. */
  rule?: string
  /**
   * Only the findings of this deactivated rule that the deactivated rules hide (every rule that matched them is deactivated), relevant
   * ones included: what Review shows for a rule.
   */
  hiddenByRule?: string
  sort?: FindingSort
  dir?: 'asc' | 'desc'
  /** Snapshot: only findings with seq < upTo take part. Keeps the list stable while new ones arrive. */
  upTo?: number
  offset: number
  limit: number
}

export interface FindingPage {
  rows: FindingRow[]
  /** Where the finding asked for with `locate` is in the list (-1: not in it). */
  located?: number
  /** Rows matching the filters within the snapshot. */
  filtered: number
  /** Findings in the snapshot, ignoring filters. */
  snapshotTotal: number
  /** Findings in the run right now (grows while the scan runs). */
  latest: number
  modules: string[]
  /** How many rows at the start of the list are relevant findings: they come first, whatever the sort. */
  relevant: number
  /** Findings that match the search, severity and module but are hidden by exclusion filters (within the snapshot). */
  hidden: number
  /** Revision of the triage decisions (exclusion filters and relevant marks) this list was built with. */
  rev: number
}

/**
 * A text that hides findings ("Filter out"). It is plain text, not a pattern. A finding is hidden when it contains every line of the
 * text, ignoring case: a selection over several lines of a row, or either side of the "…" in a shortened path, becomes several lines.
 */
export interface ExclusionFilter {
  id: string
  text: string
  /** ISO time. */
  createdAt: string
}

export interface ExclusionFilterInfo extends ExclusionFilter {
  /** Findings that contain it right now, relevant ones included (they stay visible). */
  hides: number
  /** The same findings by level, so that a filter that also catches Warnings or Alerts can be seen to. */
  bySeverity: Record<Severity, number>
}

/**
 * A rule the reader deactivated in a scan. A finding is hidden when every rule that matched it is deactivated: one that another rule
 * matched too stays in the list. Saved with the scan, like the filters.
 */
export interface DeactivatedRule {
  name: string
  /** THOR's kind of rule ("YARA Rule", "Sigma Rule", "Filename IOC", ...). */
  kind: string
  /** ISO time. */
  createdAt: string
}

export interface DeactivatedRuleInfo extends DeactivatedRule {
  /** The rule's key (see shared/rules.ts). */
  key: string
  /** Findings of this scan it matched. */
  findings: number
  /** Of those, the ones that are hidden because every rule that matched them is deactivated, relevant ones included (they stay visible). */
  hides: number
  bySeverity: Record<Severity, number>
}

/** What the reader of a scan decided about its findings: what to hide and what is relevant. Saved with the scan, next to its results. */
export interface TriageState {
  /** Changes with every decision. A list read at another revision has to be read again. */
  rev: number
  filters: ExclusionFilterInfo[]
  /** Deactivated rules, also those that matched nothing in this scan (yet). */
  rules: DeactivatedRuleInfo[]
  /** Findings marked relevant that are in this scan's log. */
  relevant: number
  /** Findings hidden by the filters and the deactivated rules right now (a relevant finding is never hidden). */
  hidden: number
  /** Relevant findings that a filter or the deactivated rules would hide, and that stay visible because they are relevant. */
  keptVisible: number
  /** Marks whose findings are not in the scan's log (the log was replaced after they were set). They stay in the saved file. */
  unmatched: number
  /** Findings in the log that have an analyst note. */
  noted: number
  /** Of those, the ones that are not marked relevant: a handover leaves them out unless they are asked for. */
  notedOnly: number
  /** The file the decisions are saved in. */
  file: string
  /** The saved decisions could not be used (damaged, or written by a newer version); the file was set aside and nothing was lost silently. */
  problem?: string
  /** The decisions could not be saved (no permission, disk full): they hold until the application is closed. */
  saveError?: string
  /** The analyst notes file could not be used as a whole (notes cannot be saved), or some of its entries could not (they are left as they are). */
  notesProblem?: string
  /** Notes cannot be saved: the file could not be read, and saving would replace it. */
  notesLocked?: boolean
  /** The request this answers was refused, and why (the finding is not the one the page saw, or a scan holds no more marks). */
  refused?: string
}

export interface AddFilterResult {
  ok: boolean
  error?: string
  state?: TriageState
  filter?: ExclusionFilterInfo
  /** A filter with this text existed already; nothing was added. */
  duplicate?: boolean
  /** Findings that disappear from the view because of this filter (the others that contain the text were hidden already or are relevant). */
  newlyHidden?: number
  /** Those findings by level. */
  newlyHiddenBySeverity?: Record<Severity, number>
  /** Relevant findings that contain the text and stay visible. */
  kept?: number
}

/** What the filters of a set would do in a scan if they were added now (see FindingStore.previewFilters). */
export interface FilterSetPreview {
  /** The filters that are not set in this scan yet, with the findings that contain each, relevant ones included. */
  fresh: { text: string; hides: number; bySeverity: Record<Severity, number> }[]
  /** Texts of the set that are filters of this scan already: skipped. */
  existing: string[]
  /**
   * The rules of the set that are not deactivated in this scan yet: the findings of this scan each matched, and of those the ones that
   * would be hidden (every rule that matched them deactivated, with the others of the set), relevant ones included.
   */
  freshRules: { name: string; kind: string; findings: number; hides: number; bySeverity: Record<Severity, number> }[]
  /** Rules of the set that are deactivated in this scan already: skipped. */
  existingRules: { name: string; kind: string }[]
  /** Findings in the list now that the new filters would take out of it, each counted once. */
  wouldHide: number
  wouldHideBySeverity: Record<Severity, number>
  /** Relevant findings that contain the text of a new filter: they stay in the list. */
  kept: number
  /** How many more filters the scan can hold. */
  room: number
  /** How many more deactivated rules the scan can hold. */
  ruleRoom: number
  /** The findings of the scan so far. */
  findings: number
}

/** A filter set that was read and checked, and what it would do in the scan: shown before anything is applied. */
export interface FilterImportPreview extends FilterSetPreview {
  /** Names this read of the file in the main process: Import applies exactly what was previewed. */
  token: string
  /** The file name, without its folder. */
  file: string
  name?: string
  description?: string
  appVersion?: string
  exportedAt?: string
  /** Filters in the file, each counted once. */
  total: number
  /** Deactivated rules in the file, each counted once. */
  totalRules: number
  /** Filters and rules the file holds more than once. */
  repeated: number
}

export type FilterImportOpen = { cancelled: true } | { error: string; file?: string } | { preview: FilterImportPreview }

export interface FilterImportResult {
  ok: boolean
  error?: string
  /** The ids of the filters the import added: Undo removes these. */
  added?: string[]
  /** The keys of the rules the import deactivated: Undo activates these again. */
  addedRules?: string[]
  /** Texts and rules of the set that were filters or deactivated rules already. */
  skipped?: number
  newlyHidden?: number
  newlyHiddenBySeverity?: Record<Severity, number>
  kept?: number
  file?: string
  state?: TriageState
}

export interface FilterExportResult {
  ok?: boolean
  cancelled?: boolean
  error?: string
  path?: string
  count?: number
  /** Deactivated rules written. */
  rules?: number
}

/** What the saved metadata remembers about a relevant finding, so that the file can be read without the log. */
export interface MarkRef {
  time: string
  severity: Severity
  score?: number
  module: string
  message: string
  name: string
  path?: string
}

export interface FindingIssue {
  affected?: string
  category?: string
  description?: string
}

export interface RelatedObject {
  type?: string
  path?: string
  exists?: string
  relations: string[]
}

export interface AnalystNote { text: string; updatedAt: string }
export interface NoteState {
  key: string
  note?: AnalystNote
  /** Notes of this scan cannot be saved (the file could not be read, and saving would replace it). */
  problem?: string
  /** Something about the notes file to know that does not stop notes being saved (an entry that could not be read, a file set aside). */
  notice?: string
}
export interface HandoverResult { ok: boolean; cancelled?: boolean; path?: string; error?: string }

export interface FindingDetail {
  recordKey?: string
  row: FindingRow
  /** Where the object lives on this workstation, derived from the run's path mappings (undefined without a matching mapping). */
  localPath?: string
  /** The finding is not in the list: this many exclusion filters hide it (it is open because it was opened before they were set). */
  hiddenBy?: number
  /** The finding is not in the list: every rule that matched it is deactivated. */
  hiddenByRules?: boolean
  subject: Record<string, unknown>
  meta: Record<string, unknown>
  related: RelatedObject[]
  issues: FindingIssue[]
  /** Remaining top-level fields (log_version etc.), kept so nothing is hidden. */
  extra: Record<string, unknown>
  rawBytes: number
}

export interface ReasonMatch {
  field?: string
  offset?: number
  data: string
  encoding?: string
}

export interface ReasonItem {
  index: number
  summary: string
  kind?: string
  score?: number
  ruleName?: string
  description?: string
  author?: string
  date?: string
  tags: string[]
  references: string[]
  matched: ReasonMatch[]
  matchedTotal: number
  /** The rule behind the reason (see shared/rules.ts), and whether it is deactivated in this scan. */
  ruleKey?: string
  ruleOff?: boolean
}

export interface ReasonsPage {
  items: ReasonItem[]
  filtered: number
  total: number
}

export interface IssueRow {
  seq: number
  /** 'user': something the person running the scan did that limits what was scanned (an element they skipped). */
  origin: 'thor' | 'process' | 'parser' | 'launcher' | 'user'
  level: string
  module?: string
  message: string
  detail?: string
  time: string
}

/** Application-level progress model; fields are not THOR field names. */
export interface ProgressInfo {
  /** The file that has been in progress longest (full path), when THOR reports workers. It explains a counter that does not move. */
  activity?: string
  /** Current module as THOR names it, e.g. "Initializing" or "Filescan". */
  phase?: string
  lastUpdate?: string
  completed?: number
  total?: number
  /** 0-100, only when THOR reports a total. */
  percent?: number
  scope?: 'scan' | 'module' | 'root' | 'item'
  /** What completed/total count. THOR counts files, not bytes, so large archives hold the counter for a while. */
  unit?: 'files'
  moduleIndex?: number
  moduleCount?: number
  /** THOR sent at least one progress record for this run. */
  reporting?: boolean
  /** The element that has been in progress longest on any worker, with when THOR started on it. */
  longest?: { element: string; startedAt: string }
  stale: boolean
}

/**
 * One element a worker thread is working on, or the container it is inside of. THOR reports a worker as a stack of these: an archive,
 * then the entry inside it, and so on.
 */
export interface WorkerLevel {
  /** Path of the element. For something inside an archive it is the archive's path followed by the entry. */
  element: string
  /** What THOR calls it, e.g. "file". */
  kind?: string
  size?: number
  /** The containers it was unpacked from, e.g. ["GZIP"]. */
  unpackedFrom?: string[]
  /** When THOR started on it. */
  startedAt: string
  /** What THOR is doing with it right now, e.g. "parse GZIP archive". */
  action?: string
  /** Skips this element and everything inside it. Only known when it comes from THOR's command channel. Never set on THOR's own work. */
  taskId?: string
  /** A skip was requested; THOR stops as soon as it can. */
  skipping?: boolean
  /**
   * THOR's own work for the scan, with no element attached: reading the directory tree, collecting information on a file, checking a
   * batch of files. Cancelling it does not skip a file: cancelling the walk ends the walk, so the files not yet reached are never scanned.
   * `element` then holds what THOR calls the task, or a generic name when that is not known.
   */
  internal?: boolean
}

/** What one worker thread is doing: the outermost container first, the element it is on now last. */
export interface WorkerSnapshot {
  levels: WorkerLevel[]
  /**
   * This thread walks the directory tree (or counts the files first): it queues the files for the others and is not one of the scan
   * threads. THOR does not say so; it is a stack of tasks of THOR's own that goes down the directories, or says "Walking files under".
   */
  walk?: boolean
}

/** What all busy worker threads are doing right now. */
export interface WorkersSnapshot {
  updatedAt: string
  /** THOR's command channel (elements can be skipped) or its progress file (read only). */
  source: 'command' | 'progress'
  workers: WorkerSnapshot[]
  canSkip: boolean
  /** Why elements cannot be skipped, when they cannot. */
  reason?: string
}

export interface SkipResult {
  ok: boolean
  error?: string
}

/** One file THOR is working on right now (from the progress file). */
export interface WorkerTask {
  element: string
  startedAt: string
  /** What is being done to it, e.g. "parse GZIP archive". */
  action?: string
  /** Archive chain from the outermost container to the current object. */
  stack: string[]
  /** The same as levels of work, from the outermost container to the element being worked on. */
  levels: WorkerLevel[]
  /**
   * The lines of the stack as THOR wrote them, one per task, with when each started. The command channel lists the same tasks in the
   * same order, so a task with no element there can be named by the line at its place whose start is the same.
   */
  lines?: { text: string; startedAt: string }[]
}

/** The latest complete progress record, for the Diagnostics view. */
export interface ProgressDetail {
  updatedAt: string
  moduleName: string
  moduleIndex: number
  moduleCount: number
  moduleStartedAt?: string
  completed: number
  total: number
  workers: WorkerTask[]
  cpuWaitPercent?: number
}

/** One resource sample of a scan: THOR and the helper processes it started. */
export interface UsagePoint {
  /** Sample time, ms since the epoch. */
  t: number
  /** Resident memory, MiB. */
  mem: number
  /** CPU use since the previous sample, in cores (1 = one core fully busy). Missing for the first sample. */
  cpu?: number
  /** CPU limit in force at that time, percent of the machine. */
  limit?: number
}

export interface UsageSeries {
  /** At most a few hundred points: long scans are thinned, keeping the peak memory of every interval. */
  points: UsagePoint[]
  /** Highest memory sampled, MiB. */
  peakMem: number
  /** Logical CPU cores of this computer. */
  cores: number
  /** Number of samples before thinning. */
  samples: number
}

/** How the live command channel to THOR (ThorCommand) is doing for a scan. */
export type ControlState = 'none' | 'connecting' | 'connected'

/** What a scan costs the computer, and what can still be changed while it runs. */
export interface RunResources {
  control: ControlState
  /** CPU limit last applied to this scan, percent of the whole computer. */
  cpuLimit?: number
  /** CPU use over the last sampling interval, in cores. */
  cpuCores?: number
  /** Resident memory now and at its highest, MiB. */
  memoryMiB?: number
  peakMemoryMiB?: number
  /** Time of the latest sample. */
  sampledAt?: string
  /** Memory over the whole scan so far, thinned to a few dozen values for small charts. Not persisted. */
  trail?: number[]
  /** Sampling gave up because the operating system calls it relies on failed repeatedly. */
  samplingFailed?: boolean
  /** Why the CPU limit of this scan cannot be changed while it runs (no command channel). */
  controlNote?: string
}

/** Launch options that are not part of the scan configuration. */
export interface LaunchInfo {
  /** Exact executable, arguments and working directory used at launch. Absent in older manifests. */
  binary?: string
  args?: string[]
  cwd?: string
  /** Socket or pipe THOR was told to connect back to (--command-pipe). */
  commandPipe?: string
  /** CPU limit THOR was started with (--cpu-limit), percent of the whole computer. */
  cpuLimit?: number
  /** Variables added to THOR's environment so that a $ in a path or name reaches it as it is (Recycle=$Recycle; see main/thorEnv.ts). */
  env?: Record<string, string>
}

/** A scan folder whose run.json could not be used when the app started: listed with the reason, never written to. */
export interface UnreadableScan {
  dir: string
  reason: string
}

export interface RunSummary {
  /** Last checks, retained after the scan; not a guarantee of file readability or evidence integrity. */
  sourceHealth?: SourceHealth[]
  sourceCoverageUncertain?: boolean
  config: RunConfig
  state: RunState
  startedAt?: string
  endedAt?: string
  exitCode?: number | null
  signal?: string | null
  counts: Record<Severity, number>
  issueCount: number
  /** Issues at Error level (subset of issueCount). */
  issueErrors: number
  /** THOR assessments below Notice that are written to the log but not listed as findings. */
  infoAssessments: number
  partial: boolean
  progress: ProgressInfo
  reportPath?: string
  jsonPath: string
  /** Set when THOR was started with --progress-output (the progress file of this run). */
  progressFile?: string
  launch?: LaunchInfo
  resources?: RunResources
  thorVersion?: string
  thorBuild?: string
  signatureVersion?: string
  sigmaVersion?: string
  /** When the scan was archived: it is listed under Archived instead of with the other scans. Kept in its run.json. */
  archivedAt?: string
  /** Bytes in the results folder, everything in it; measured at start-up, every few seconds while the scan runs, and when it ends. Not saved. */
  diskBytes?: number
  /** THOR's process id while the scan runs, saved so that THOR UI finds it again after it was closed or crashed (THOR keeps scanning). */
  thorPid?: number
  /**
   * THOR kept running when THOR UI closed and this window follows its log: live controls (CPU limit, skipping an element) are not
   * available, Cancel stops THOR by its process id. Not saved.
   */
  detached?: boolean
  /**
   * Bytes of THOR's log that had been read when this record was last written. A log that is shorter at a later start was cut (an
   * incomplete copy of a moved results folder); one that is missing although this is above 0 was removed or quarantined.
   */
  logBytes?: number
}

/** The outcome of archiving or deleting a scan. */
export interface RunActionResult {
  ok: boolean
  error?: string
}

export interface RunDiagnostics {
  command: string
  stdoutTail: string
  stdoutBytes: number
  files: { label: string; path: string; exists: boolean; size?: number }[]
  logBytesRead: number
  logResets: number
}

export interface NotificationSettings {
  enabled: boolean
  completed: boolean
  failed: boolean
  sources: boolean
  lowDisk: boolean
  lowDiskGiB: number
  findingLevel: 'off' | Severity
  findingCount: number
  showHostnames: boolean
  /** A workflow run needs a decision, fails or ends. */
  workflows: boolean
}

export interface Settings {
  notifications?: NotificationSettings
  thorDir: string
  resultsDir: string
  maxConcurrent: number
  /**
   * CPU budget in threads (1 to the number of CPU cores; the default is all cores). A new scan starts with this many threads, and
   * the budget caps the CPU all running scans use together, through THOR's CPU limit. Changing it applies to running scans at once.
   */
  threadBudget: number
  /** New scans write an audit trail (every assessment, including clean files; 400 MB to 8 GB per scanned system). */
  auditTrail: boolean
  /**
   * Flags added to the command line of every new scan (Settings → Advanced), as typed: see shared/customFlags.ts for how the text is split
   * into arguments. Plain text in the settings file, so it holds no secrets (THOR UI refuses the flags that carry them). Absent: none.
   */
  customFlags?: string
}

/**
 * What THOR said about custom flags when it was asked to read them (`thor --version <flags>` parses all flags before it prints the
 * version, and refuses what it does not understand), so that a flag it refuses is found before it fails a scan.
 */
export interface FlagCheck {
  /** THOR read the flags; THOR refused them; or it could not be asked (no THOR folder, thor-util at work). */
  status: 'ok' | 'rejected' | 'unchecked'
  /** `rejected`: THOR's words for what it did not accept. `unchecked`: why it was not asked. */
  message?: string
  /** `rejected`: advice of this application for the usual cause of that message, when there is one. */
  hint?: string
}

export interface LicenseInfo {
  path: string
  type?: string
  owner?: string
  expires?: string
  valid: boolean
  reason?: string
}

/**
 * What the license allows, found by asking THOR itself: THOR refuses to start with a flag its license does not cover ("The current
 * license type doesn't allow lab mode scans"), so each restricted flag is tried in a small probe scan of an empty folder.
 */
export interface LicenseCapabilities {
  /** Lab mode (--lab). */
  lab: boolean
  /** Writing the source system's host name into the results (--overwrite-hostname). */
  hostname: boolean
  /** Showing the original locations of a mounted image (--path-remap, formerly --virtual-map). */
  pathRemap: boolean
  /** The audit trail (--audit-trail) is part of this edition. */
  auditTrail: boolean
  /** A scan in file scan mode works. */
  fileScan: boolean
  /** THOR's own explanation for what is missing, as it logged it. */
  reasons: { lab?: string; hostname?: string; pathRemap?: string }
}

/** What thor-util can do for the THOR folder: fetch the signatures only, or the program and the signatures. */
export type UtilAction = 'update' | 'upgrade'

export interface UtilResult {
  ok: boolean
  /** The tail of what thor-util printed, without its log prefixes. */
  output: string
  /** Why it failed: thor-util's own last error, and what to do about it when that is known. */
  error?: string
}

export interface ThorInfo {
  ok: boolean
  /** e.g. "11.0.0-dev.260609154301" */
  version?: string
  /** e.g. "darwin, arm64" */
  platform?: string
  /** Complete output of --version, for the details view. */
  versionLines?: string[]
  binary?: string
  error?: string
  /** This is THOR Lite (the package says so, or the executable is named thor-lite-...). */
  lite?: boolean
  /** Name of the THOR package, from its manifest, e.g. "thor-lite-macos". */
  packageName?: string
  licenses: LicenseInfo[]
  /** A scan can be started: the license covers lab mode or at least file scan mode. */
  licenseUsable?: boolean
  /** THOR is not usable and the license is not what it complained about (a broken installation, a crash): what it reported, in its words. */
  checkProblems?: string[]
  /** What the license covers. Known once THOR has been asked (it takes a few seconds the first time). */
  capabilities?: LicenseCapabilities
  /** The mode new scans use: lab when the license covers it, otherwise file scan. */
  scanMode?: ScanMode
  /** Names of the .lic files in the THOR folder (found without running THOR). */
  licenseFiles?: string[]
  /** Set when this folder was filled by the app's own download. */
  download?: DownloadRecord
  /** The folder holds thor-util, which updates the signatures and upgrades THOR. */
  utilAvailable?: boolean
  workstationHostname: string
}

/** A contract that a Forensic Lab license can still be issued on. */
export interface ContractChoice {
  id: string
  number?: number
  name: string
  description?: string
  /** Licenses that can still be issued on the contract. */
  remaining: number
  expires?: string
}

/** What the Customer Portal knows about this workstation, found with an API key. */
export interface PortalLookup {
  hostname: string
  /** A usable Forensic Lab license that was already issued for this host name: downloading it uses no contract capacity. */
  license?: {
    id: string
    /** When it was issued (ISO time). */ issued?: string
    /** When it ends (ISO time). */ expires?: string
    contract?: string
    /** It was issued on a contract in this session (a download that failed is being tried again). */
    issuedHere?: boolean
  }
  /** Where a new license could be issued (empty when `license` exists, or when no contract qualifies). */
  contracts: ContractChoice[]
  /** Why no existing license was used, when licenses were found that cannot be (expired, disabled, not a Forensic Lab license, …). */
  notes?: string[]
}

/** Which license to fetch: an existing one, or a new one issued on a contract (uses one license of the contract). */
export type SetupPick = { licenseId: string } | { contractId: string }

export interface SetupProgress {
  /** check: whether the update server can be reached, before a license is issued; issue: a license is being issued (not cancellable). */
  phase: 'check' | 'issue' | 'license' | 'download' | 'extract'
  done?: number
  total?: number
}

/** What the update server handed out when THOR was downloaded into a folder. It is kept in that folder, so it outlives the session. */
export interface DownloadRecord {
  /** The update server's product name, e.g. thor-macos or thor-lite-macos. */
  product: string
  /** Its display name, e.g. "THOR for MacOS". */
  name?: string
  version?: string
  /** The channel it came from: techpreview or development. */
  channel: string
  /** When it was downloaded (ISO time). */
  at: string
}

/** Where a license from the Customer Portal came from. */
export interface PortalLicenseInfo {
  id: string
  /** It had been issued before: nothing was used up on the contract. */
  reused: boolean
  /** Issued on the contract in this session (by this setup, or by an earlier one whose download failed). */
  issuedHere?: boolean
  issued?: string
  expires?: string
}

export interface SetupResult {
  thorDir: string
  licenseFile: string
  /** Set by the Customer Portal flow. */
  license?: PortalLicenseInfo
  /** Set when the THOR program was downloaded too: which download the update server accepted the license for. */
  program?: DownloadRecord
}

export interface Capabilities {
  notifications?: boolean
  /** Where "Get THOR and a license" puts the program when no THOR folder is set. */
  defaultThorDir: string
  /** Set in strict portable mode: the folder (beside the application) that holds settings and results. */
  portableDataDir?: string
  /** The file the settings are saved in, shown in Settings so it can be found. */
  settingsFile: string
  /** Logical CPU cores of this computer: the upper limit of the CPU budget. */
  cpuCores: number
  /** This application's version, the Electron it runs on and the platform: shown under About in Settings. */
  appVersion: string
  electron: string
  platform: string
  /** What was wrong with settings.json when the app started and what was done about it (a damaged file set aside, fields replaced). */
  settingsProblem?: string
  /** The application's own log (main/appLog.ts), when it could be created. */
  logFile?: string
  /** The scans and workflow runs of the results folder are still being read after the start, and how many scan folders of how many. */
  restoring?: boolean
  restoreProgress?: { done: number; total: number }
}

/** What the New scan form submits. */
export interface ScanDraft {
  sourceHostname: string
  roots: string[]
  mappings: PathMapping[]
  targetOs: TargetOs
  /** Threads for this scan; undefined follows the CPU budget. */
  threads?: number
  fileSizeLimit?: string
  excludePaths: string[]
  /** Undefined follows the setting. */
  auditTrail?: boolean
}

export interface ValidationIssue {
  field: 'roots' | 'mappings' | 'outputDir' | 'sourceHostname' | 'threads' | 'license' | 'excludes' | 'customFlags' | 'fileSizeLimit'
  message: string
  /** Index of the affected evidence directory, mapping or exclusion pattern, when the issue concerns one entry. */
  index?: number
}


export interface CrossScanQuery {
  text: string
  runIds?: string[]
  severity?: Severity | 'all'
  includeArchived?: boolean
  includeHidden?: boolean
}
export interface CrossScanMatch {
  runId: string
  hostname: string
  state: RunState
  archived: boolean
  key: string
  hidden: boolean
  finding: FindingRow
  /** The hash of the file that the search text was found in, when it was found nowhere else in the row. */
  matchedHash?: string
}
export interface CrossScanResult {
  rows: CrossScanMatch[]
  matched: number
  scansSearched: number
  truncated: boolean
  searchedAt: string
  query: CrossScanQuery
}

/** A rule that matched findings of a scan, as the Matching rules tab lists it (see FindingStore.ruleList). */
export interface RuleRow {
  /** Its identity in THOR UI: the kind and the name (see shared/rules.ts). */
  key: string
  name: string
  /** THOR's kind of rule: "YARA Rule", "Sigma Rule", "Filename IOC", ... */
  kind: string
  /** The rule's own score (THOR's signature score). The highest seen, when its findings differ (an IOC list has one per entry). */
  score?: number
  /** The lowest score seen, when it differs from the highest. */
  scoreMin?: number
  /** Findings it matched, relevant and hidden ones included. */
  findings: number
  bySeverity: Record<Severity, number>
  /** Of those, the findings no other rule matched: what deactivating it hides on its own. */
  alone: number
  /** When it was deactivated (ISO time); absent for a rule that is on. */
  off?: string
  /** Its findings that are hidden now because every rule that matched them is deactivated, relevant ones included. */
  hides: number
}

export interface RuleList {
  rev: number
  /** The findings of the scan so far. */
  findings: number
  rules: RuleRow[]
}

/** What deactivating a rule does to the list of findings now (for a rule that is on), or does (for one that is off). */
export interface RuleEffect {
  /** Findings that leave the list (or have left it): no other rule that is on matched them. */
  hides: number
  bySeverity: Record<Severity, number>
  /** Findings another rule that is on matched too: they stay in the list. */
  shared: number
  /** Relevant findings that it would hide: they stay. */
  kept: number
  /** Findings a text filter hides already. */
  filtered: number
  /** Findings THOR logged only some of the reasons of (it counted more): never hidden by rules, as the others are not known. */
  partial: number
}

/** One rule of a scan, with what it says about itself and where its findings are (see FindingStore.ruleDetail). */
export interface RuleDetail {
  row: RuleRow
  description?: string
  author?: string
  date?: string
  id?: string
  tags: string[]
  references: string[]
  falsePositives: string[]
  effect: RuleEffect
  /** The folders (or containers) with the most of its findings. */
  places: { place: string; n: number }[]
  /** How many different folders its findings are in. */
  placeCount: number
  /** Its findings THOR logged no path for: log lines whose file it did not log, event log entries, registry values and the like. */
  noPlace: number
  /** The rules that matched the same findings, most first. */
  also: { key: string; name: string; kind: string; n: number; off?: boolean }[]
  /** The modules that reported its findings. */
  modules: { name: string; n: number }[]
}

/** The answer to deactivating rules or activating them again. */
export interface RuleChangeResult {
  ok: boolean
  error?: string
  /** The keys of the rules that changed (ones that were so already are left out): Undo changes these back. */
  changed?: string[]
  /** Findings that left the list (deactivated) or came back to it (activated). */
  findings?: number
  bySeverity?: Record<Severity, number>
  /** Of the rules' findings: the ones another rule that is on matched too, which stay in the list. */
  shared?: number
  /** Of the rules' findings: the ones whose reasons THOR did not all log, which the rules never hide. */
  partial?: number
  /** Relevant findings that the rules would hide: they stay. */
  kept?: number
  state?: TriageState
}
