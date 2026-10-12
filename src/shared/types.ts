export type TargetOs = 'Windows' | 'Linux' | 'auto'

/** A directory whose contents are scanned (-p). */
export interface ScanRoot {
  path: string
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

export interface RunConfig {
  id: string
  evidenceLabel: string
  sourceHostname: string
  roots: ScanRoot[]
  mappings: PathMapping[]
  targetOs: TargetOs
  /** Explicit thread count, always set so lab mode never defaults to all cores. */
  threads: number
  /** e.g. "200MB"; undefined keeps the THOR Lab default. */
  fileSizeLimit?: string
  excludePaths: string[]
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

export interface FindingRow {
  /** Stable arrival index within the run (log order). */
  seq: number
  severity: Severity
  score?: number
  path?: string
  module: string
  message: string
  time: string
  reasonCount: number
  ruleNames: string[]
  raw: unknown
}

export interface IssueRow {
  seq: number
  origin: 'thor' | 'process' | 'parser' | 'launcher'
  level: string
  module?: string
  message: string
  detail?: string
  time: string
}

export interface RunSummary {
  config: RunConfig
  state: RunState
  startedAt?: string
  endedAt?: string
  exitCode?: number | null
  counts: Record<Severity, number>
  issueCount: number
  partial: boolean
  progress: ProgressInfo
  reportPath?: string
  jsonPath: string
  thorVersion?: string
}

/** Application-level progress model; fields are not THOR field names. */
export interface ProgressInfo {
  activity?: string
  phase?: string
  lastUpdate?: string
  completed?: number
  total?: number
  percent?: number
  scope?: 'scan' | 'module' | 'root' | 'item'
  stale: boolean
}

export interface Settings {
  thorDir: string
  resultsDir: string
  maxConcurrent: number
  /** Total thread budget across all running scans. */
  threadBudget: number
}

export interface LicenseInfo {
  path: string
  type?: string
  owner?: string
  expires?: string
  valid: boolean
  reason?: string
}

export interface ThorInfo {
  ok: boolean
  version?: string
  binary?: string
  error?: string
  licenses: LicenseInfo[]
  licenseUsable?: boolean
  workstationHostname: string
}
