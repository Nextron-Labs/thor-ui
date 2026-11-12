import type { FindingIssue } from './types'

/**
 * THOR attaches "issues" to a finding when the record it wrote is not complete or not as it should be. Each one names the part of the
 * record it is about (`affected`, a JSON pointer into the record), a category and a description. The reader gets THOR's own words, with
 * the part named in plain words ("the log line" for /subject/line) and, for the categories that are known, what it means for what is
 * shown. The only category seen so far is `truncated`: THOR cut a value that was too long.
 */

/** Plain names for the parts of a record an issue can be about (the key after /subject/). */
const PARTS: Record<string, string> = {
  line: 'log line',
  content: 'file content',
  entry: 'event log entry',
  first_bytes: 'first bytes of the file'
}

const MAX_TEXT = 200
const MAX_NOTES = 4

const clean = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** The part of the record an issue is about, in words: "log line" for /subject/line. Empty when THOR does not say. */
export function issuePart(affected: unknown): string {
  const pointer = clean(affected)
  if (!pointer) return ''
  const m = /^\/subject\/([^/]+)/.exec(pointer)
  // Own keys only: a pointer such as /subject/constructor must not find what every object has.
  if (m) return Object.prototype.hasOwnProperty.call(PARTS, m[1]) ? PARTS[m[1]] : m[1].replace(/_/g, ' ')
  return `field ${clip(pointer, 80)}`
}

export interface IssueText {
  /** What is the matter with which part, without a full stop: "The log line was cut off". */
  summary: string
  /** THOR's own words for it (its description, without the final full stop). */
  thor: string
  /** What it means for what is shown, when the category is known. */
  effect?: string
}

export function describeIssue(issue: FindingIssue): IssueText {
  const category = clip(clean(issue.category), 60)
  const thor = clip(clean(issue.description), MAX_TEXT).replace(/[.\s]+$/, '')
  const part = issuePart(issue.affected)
  if (category.toLowerCase() === 'truncated') {
    return {
      summary: part ? `The ${part} was cut off` : 'A value in this finding was cut off',
      thor: thor || 'truncated',
      effect: "The rest is not in THOR's log, so what is shown is incomplete."
    }
  }
  const summary = part ? `${capital(part)}: ${category || 'issue'}` : category ? `THOR noted: ${category}` : 'THOR noted an issue'
  return { summary, thor }
}

/** One issue as a sentence, for a tooltip: "The log line was cut off (THOR: Truncated due to length). The rest is not in THOR's log, ...". */
export function issueSentence(issue: FindingIssue): string {
  const t = describeIssue(issue)
  return [`${t.summary}${t.thor ? ` (THOR: ${t.thor})` : ''}.`, t.effect].filter(Boolean).join(' ')
}

/**
 * What THOR reported for a finding, as sentences (the list shows them in the tooltip of its icon). The same issue is said once, and a
 * finding with many different ones gets the first few and a count. Undefined when THOR reported nothing that can be told.
 */
export function issueNotes(issues: unknown): string[] | undefined {
  if (!Array.isArray(issues) || issues.length === 0) return undefined
  const notes: string[] = []
  for (const raw of issues.slice(0, 100)) {
    const issue: FindingIssue | undefined = typeof raw === 'string' ? { description: raw } : raw && typeof raw === 'object' ? (raw as FindingIssue) : undefined
    if (!issue) continue
    const note = issueSentence(issue)
    if (!notes.includes(note)) notes.push(note)
  }
  if (notes.length === 0) return undefined
  return notes.length > MAX_NOTES ? [...notes.slice(0, MAX_NOTES), `And ${notes.length - MAX_NOTES} more.`] : notes
}
