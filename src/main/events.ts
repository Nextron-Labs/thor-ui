import { issueNotes } from '../shared/findingIssues'
import { ruleOf } from '../shared/rules'
import { foldText } from '../shared/triage'
import type { FindingRow, IssueRow, Severity } from '../shared/types'

export interface RunVersions {
  thor?: string
  build?: string
  signatures?: string
  sigma?: string
}

export type ClassifiedEvent =
  /** `unknownLevel`: the level THOR gave is not one this version knows; the finding is listed as an Alert so it is not overlooked. */
  | { kind: 'finding'; row: Omit<FindingRow, 'seq'>; searchText: string; hashText: string; unknownLevel?: string; rules: FindingRules }
  | { kind: 'issue'; row: Omit<IssueRow, 'seq'> }
  | { kind: 'infoAssessment' }
  | { kind: 'info'; message: string; module: string; fields?: Record<string, unknown>; versions?: RunVersions }
  | { kind: 'other' }

const SEVERITIES = new Set(['Alert', 'Warning', 'Notice'])
/** Modules that describe the scanner itself rather than scanning work. */
const NON_SCAN_MODULES = new Set(['Init', 'Startup', 'Report', 'SignalHandler', 'ProgressTracker', 'CPULimit', 'Yara'])

export const isScanModule = (m: string) => !!m && !NON_SCAN_MODULES.has(m)

export function splitPath(p: string): { name: string; dir?: string } {
  const trimmed = p.length > 1 ? p.replace(/[\\/]+$/, '') : p
  const i = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (i < 0) return { name: trimmed }
  const name = trimmed.slice(i + 1)
  const dir = trimmed.slice(0, i) || trimmed.slice(0, i + 1)
  return { name: name || trimmed, dir }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

const ARCHIVE_EXT = /\.(zip|gz|tgz|tar|bz2|xz|zst|lz4|7z|rar|iso|dmg|cab|jar|war|ear|apk|ipa|pkg|msi|vhd|vhdx|vmdk)$/i

/** For an object inside an archive, the directory path starting at the archive file (e.g. "a.gz/inner"). */
export function archiveLocation(path: string, hasArchive: boolean): string | undefined {
  if (!hasArchive) return undefined
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/'
  const parts = path.split(/[\\/]/)
  const i = parts.findIndex((seg, k) => k < parts.length - 1 && ARCHIVE_EXT.test(seg))
  return i >= 0 ? parts.slice(i, -1).join(sep) : undefined
}

/** Who the finding is about: file name and location, or a log line and the file it came from. */
export function describeSubject(subject: any, context: any): Pick<FindingRow, 'kind' | 'name' | 'dir' | 'location' | 'path' | 'archive'> {
  const kind = str(subject?.type) ?? 'object'
  const archive = Array.isArray(subject?.unpack_source) ? subject.unpack_source.filter((s: unknown) => typeof s === 'string') : undefined
  const path = str(subject?.path)
  if (path) {
    const { name, dir } = splitPath(path)
    return { kind, name, dir, path, location: archiveLocation(path, !!archive?.length) ?? dir, archive: archive?.length ? archive : undefined }
  }
  const container = Array.isArray(context) ? str(context.find((c: any) => str(c?.object?.path))?.object?.path) : undefined
  if (kind === 'log line') {
    const idx = subject?.line_index
    return { kind, name: typeof idx === 'number' ? `Log line ${idx}` : 'Log line', dir: container, location: container }
  }
  const label = str(subject?.name) ?? str(subject?.key) ?? str(subject?.command) ?? str(subject?.id)
  return { kind, name: label ?? kind, dir: container, location: container }
}

/**
 * The search text of a finding is what the search box looks in and what an exclusion filter is matched against, so it has to hold what a
 * person can see and select in the list and in the details: besides the path, name, message, module and the rules and their summaries,
 * the line of a log finding and the text THOR matched. The matched text is limited (a few strings of the first reasons, and a budget for
 * the whole finding), so a finding with a thousand reasons does not make the index grow without bound.
 * The hashes of the file are kept apart (`hashText`): only a long part is looked for in them (shared/triage.ts), because a short one
 * ("85") is found in half of all hashes by chance.
 */
const MATCHED_REASONS = 12
const MATCHED_PER_REASON = 3
const MATCHED_CHARS = 120
const MATCHED_TOTAL = 1500
const LINE_CHARS = 300

const hashesOf = (subject: any): string[] => [subject?.hashes?.md5, subject?.hashes?.sha1, subject?.hashes?.sha256].filter((h): h is string => typeof h === 'string')
const lineOf = (subject: any): string => (typeof subject?.line === 'string' ? subject.line.slice(0, LINE_CHARS) : '')
/** A few of the strings THOR matched in a reason, on lines of their own, at most `budget` characters. */
function matchedOf(reason: any, budget: number): string {
  const matched: any[] = Array.isArray(reason?.matched) ? reason.matched : []
  const found: string[] = []
  for (const m of matched) {
    const data = m?.data?.data
    if (typeof data === 'string' && data) found.push(foldText(data.slice(0, MATCHED_CHARS)))
    if (found.length >= MATCHED_PER_REASON) break
  }
  return found.length > 0 ? `\n${found.join('\n')}`.slice(0, Math.max(0, budget)) : ''
}

/** A rule that matched a finding, as one of its reasons names it (see shared/rules.ts). `reason` is read only for a rule the scan has not had yet. */
export interface RuleHit {
  name: string
  kind: string
  score?: number
  reason: unknown
}

/**
 * The rules of a finding. `whole` says that THOR logged every reason it counted and that each names a rule: only then can the rules decide
 * that a finding is hidden (a reason that is not known may be one of a rule that is on).
 */
export interface FindingRules {
  hits: RuleHit[]
  whole: boolean
}

function rulesOf(reasons: any[], count: number): FindingRules {
  const hits: RuleHit[] = []
  let whole = reasons.length >= count
  for (const r of reasons) {
    const id = ruleOf(r)
    if (!id) {
      whole = false
      continue
    }
    const score = r?.signature?.score
    hits.push({ ...id, ...(typeof score === 'number' && Number.isFinite(score) ? { score } : {}), reason: r })
  }
  return { hits, whole }
}

/** The reason with the highest score is the most useful single hint; THOR's order is otherwise kept. */
function topReason(reasons: any[]): { rule?: string; summary?: string } {
  let best: any
  let bestScore = -Infinity
  for (const r of reasons) {
    const s = typeof r?.signature?.score === 'number' ? r.signature.score : -1
    if (s > bestScore) {
      best = r
      bestScore = s
    }
  }
  return { rule: str(best?.signature?.rule_name), summary: str(best?.summary) }
}

/**
 * Classify the event type before severity (THOR 11 JSON v3):
 *  - "THOR assessment" at Alert/Warning/Notice: a finding, severity = meta.level
 *  - "THOR assessment" at Info: scored below Notice; recorded in the log but not a finding and not an issue
 *  - "THOR message" at Warning/Error/Alert: a scan issue, never a finding
 *  - other "THOR message" levels are status lines
 */
export function classify(obj: any): ClassifiedEvent {
  if (!obj || typeof obj !== 'object') return { kind: 'other' }
  const meta = obj.meta && typeof obj.meta === 'object' ? obj.meta : {}
  // Hand-edited or damaged records can carry other types here; sorting and searching need text.
  const text = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v))
  const level = text(meta.level)
  const time = text(meta.time)
  const module = text(meta.module)
  if (obj.type === 'THOR assessment') {
    if (level === 'Info') return { kind: 'infoAssessment' }
    // A level of a newer THOR is not dropped: the finding is listed (as an Alert, the level that gets looked at) and the runner says why.
    const unknownLevel = SEVERITIES.has(level) ? undefined : level || '(none)'
    const reasons: any[] = Array.isArray(obj.reasons) ? obj.reasons : []
    const subject = describeSubject(obj.subject, obj.context)
    const top = topReason(reasons)
    const message = String(obj.message ?? '')
    let budget = MATCHED_TOTAL
    // Each value is folded on its own (hidden characters become the marks the page shows); the line breaks between them stay.
    const searchText = [
      ...[message, subject.path ?? '', subject.name, subject.dir ?? '', module, lineOf(obj.subject)].map(foldText),
      ...reasons.map((r, i) => {
        const matched = i < MATCHED_REASONS && budget > 0 ? matchedOf(r, budget) : ''
        budget -= matched.length
        return `${foldText(String(r?.signature?.rule_name ?? ''))} ${foldText(String(r?.summary ?? '').slice(0, 240))}${matched}`
      })
    ]
      .join('\n')
      .toLowerCase()
    const hashText = hashesOf(obj.subject).map(foldText).join('\n').toLowerCase()
    const reasonCount = typeof obj.reason_count === 'number' ? obj.reason_count : reasons.length
    return {
      kind: 'finding',
      searchText,
      hashText,
      rules: rulesOf(reasons, reasonCount),
      ...(unknownLevel ? { unknownLevel } : {}),
      row: {
        severity: (unknownLevel ? 'Alert' : level) as Severity,
        score: typeof obj.score === 'number' ? obj.score : undefined,
        module,
        message,
        time,
        ...subject,
        reasonCount,
        topRule: top.rule,
        topSummary: top.summary,
        hasIssues: Array.isArray(obj.issues) && obj.issues.length > 0,
        issueNotes: issueNotes(obj.issues)
      }
    }
  }
  if (obj.type === 'THOR message') {
    if (level === 'Warning' || level === 'Error' || level === 'Alert') {
      return {
        kind: 'issue',
        row: {
          origin: 'thor',
          level,
          module,
          message: String(obj.message ?? ''),
          detail: obj.fields && Object.keys(obj.fields).length ? JSON.stringify(obj.fields) : undefined,
          time
        }
      }
    }
    const v = obj.fields?.object?.versions
    const versions: RunVersions | undefined = v && typeof v === 'object' ? { thor: str(v.thor), build: str(v.build), signatures: str(v.signatures), sigma: str(v.sigma_rules) } : undefined
    return { kind: 'info', message: String(obj.message ?? ''), module, fields: obj.fields, versions }
  }
  return { kind: 'other' }
}
