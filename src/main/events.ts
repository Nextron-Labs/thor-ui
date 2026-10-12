import type { FindingRow, IssueRow, Severity } from '../shared/types'

export type ClassifiedEvent =
  | { kind: 'finding'; row: Omit<FindingRow, 'seq'> }
  | { kind: 'issue'; row: Omit<IssueRow, 'seq'> }
  | { kind: 'info'; message: string; module: string; fields?: Record<string, unknown> }
  | { kind: 'other' }

const SEVERITIES = new Set(['Alert', 'Warning', 'Notice'])

/**
 * Classify the event type before severity (THOR 11 JSON v3):
 *  - "THOR assessment": a finding, severity = meta.level (Alert/Warning/Notice)
 *  - "THOR message": a status message; Warning/Error levels are scan issues, never findings
 * Anything else (audit entries etc.) is ignored in the finding view.
 */
export function classify(obj: any): ClassifiedEvent {
  if (!obj || typeof obj !== 'object') return { kind: 'other' }
  const meta = obj.meta ?? {}
  const level: string = meta.level ?? ''
  const time: string = meta.time ?? ''
  const module: string = meta.module ?? ''
  if (obj.type === 'THOR assessment') {
    if (!SEVERITIES.has(level)) {
      return {
        kind: 'issue',
        row: { origin: 'parser', level: 'Warning', module, message: `Assessment with unexpected level "${level}"`, time }
      }
    }
    const reasons: any[] = Array.isArray(obj.reasons) ? obj.reasons : []
    return {
      kind: 'finding',
      row: {
        severity: level as Severity,
        score: typeof obj.score === 'number' ? obj.score : undefined,
        path: obj.subject?.path ?? obj.subject?.name ?? undefined,
        module,
        message: String(obj.message ?? ''),
        time,
        reasonCount: typeof obj.reason_count === 'number' ? obj.reason_count : reasons.length,
        ruleNames: reasons.map((r) => r?.signature?.rule_name).filter((n): n is string => typeof n === 'string'),
        raw: obj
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
          detail: obj.fields ? JSON.stringify(obj.fields) : undefined,
          time
        }
      }
    }
    return { kind: 'info', message: String(obj.message ?? ''), module, fields: obj.fields }
  }
  return { kind: 'other' }
}
