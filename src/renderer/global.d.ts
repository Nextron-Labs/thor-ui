import type {
  Capabilities,
  FindingDetail,
  FindingPage,
  FindingQuery,
  IssueRow,
  LicenseInfo,
  ProgressDetail,
  ReasonsPage,
  RunDiagnostics,
  RunSummary,
  ScanDraft,
  Settings,
  SkipResult,
  ThorInfo,
  UsageSeries,
  ValidationIssue,
  WorkersSnapshot
} from '../shared/types'

export interface LabApi {
  getSettings(): Promise<Settings>
  setSettings(s: Settings): Promise<Settings>
  thorInfo(withLicenses: boolean): Promise<ThorInfo>
  pickFolder(title: string): Promise<string | null>
  pickLicense(): Promise<string | null>
  importLicense(file: string): Promise<string>
  portalLicense(key: string, existingOnly: boolean, contracts?: string): Promise<{ licenses: LicenseInfo[]; messages: { level: string; message: string }[]; usable: boolean }>
  validate(d: ScanDraft): Promise<ValidationIssue[]>
  start(d: ScanDraft): Promise<{ summary?: RunSummary; issues: ValidationIssue[] }>
  runs(): Promise<RunSummary[]>
  cancel(id: string): Promise<void>
  findings(id: string, q: FindingQuery): Promise<FindingPage>
  finding(id: string, seq: number): Promise<FindingDetail>
  reasons(id: string, seq: number, q: { search?: string; offset: number; limit: number }): Promise<ReasonsPage>
  raw(id: string, seq: number): Promise<string>
  issues(id: string): Promise<IssueRow[]>
  diagnostics(id: string): Promise<RunDiagnostics | undefined>
  progress(id: string): Promise<ProgressDetail | undefined>
  usage(id: string): Promise<UsageSeries | undefined>
  workers(id: string): Promise<WorkersSnapshot | undefined>
  skip(id: string, taskId: string): Promise<SkipResult>
  command(id: string): Promise<string | undefined>
  open(id: string, what: 'folder' | 'report'): Promise<void>
  copy(text: string): Promise<void>
  capabilities(): Promise<Capabilities>
  /** Shows the settings file in the file manager. */
  reveal(what: 'settings'): Promise<void>
  /** Free space in bytes where a folder is (or would be created); undefined when it cannot be determined. */
  freeSpace(dir: string): Promise<number | undefined>
  onUpdate(cb: (s: RunSummary) => void): () => void
}

declare global {
  interface Window {
    lab: LabApi
  }
}
