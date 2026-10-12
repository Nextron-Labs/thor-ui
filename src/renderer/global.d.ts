import type { FindingRow, IssueRow, RunSummary, Settings, ThorInfo, LicenseInfo } from '../shared/types'
import type { ScanDraft } from '../main/index'

declare global {
  interface Window {
    lab: {
      getSettings(): Promise<Settings>
      setSettings(s: Settings): Promise<Settings>
      thorInfo(withLicenses: boolean): Promise<ThorInfo>
      pickFolder(title: string): Promise<string | null>
      pickLicense(): Promise<string | null>
      importLicense(f: string): Promise<string>
      portalLicense(key: string, existingOnly: boolean, contracts?: string): Promise<{ licenses: LicenseInfo[]; messages: { level: string; message: string }[]; usable: boolean }>
      validate(d: ScanDraft): Promise<{ field: string; message: string }[]>
      start(d: ScanDraft): Promise<{ summary?: RunSummary; issues: { field: string; message: string }[] }>
      runs(): Promise<RunSummary[]>
      cancel(id: string): Promise<void>
      findings(id: string, q: { search?: string; severity?: string; offset: number; limit: number }): Promise<{ rows: FindingRow[]; filtered: number }>
      issues(id: string): Promise<IssueRow[]>
      command(id: string): Promise<string | undefined>
      open(id: string, what: 'folder' | 'report'): Promise<void>
      onUpdate(cb: (s: RunSummary) => void): () => void
    }
  }
}
