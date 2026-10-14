import type { ValidationIssue } from './types'

/**
 * How THOR applies --exclude-path (measured with 11.0.0-dev.261013, see docs/integration-note.md). Each pattern is matched, ignoring case,
 * against the path of every file and directory as it is on this computer, in two forms: as it is, and with every "/" written as "\", so
 * \\Windows\\ finds /Windows/ too. The original location of a mapping plays no part. The path is the one THOR resolved (/var is
 * /private/var), and the evidence directory itself is matched like everything else, without a closing separator. Hence a pattern such as
 * \\Users, meant for C:\Users inside a Windows image, also matches /Users/analyst/images/case1 and THOR skips the whole scan.
 */
export const exclusionForms = (p: string): string[] => [...new Set([p, p.replace(/\//g, '\\')])]

/** A pattern as JavaScript reads it. THOR's are Go regular expressions, which differ a little: when JavaScript cannot read one, nothing can be said. */
function compile(pattern: string): RegExp | undefined {
  try {
    return new RegExp(pattern, 'i')
  } catch {
    return undefined
  }
}

/** The name of an entry inside the evidence directory, which no pattern is aimed at: it stands for "everything in there". */
const STAND_IN = 'thor-ui-entry'

/** The evidence directory, and an entry inside it, in the way THOR sees them. */
function candidates(dir: string): string[] {
  const base = dir.replace(/[\\/]+$/, '')
  const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/'
  return [...(base ? [base] : []), `${base}${sep}${STAND_IN}`]
}

/**
 * Whether the pattern matches an evidence directory, or everything inside it, so that THOR would skip it whole. `dirs` holds the
 * directory as it was entered and as it resolves (a link, /tmp for /private/tmp).
 */
export function excludesEvidence(pattern: string, dirs: string[]): boolean {
  const re = compile(pattern)
  if (!re) return false
  return dirs.some((dir) => candidates(dir).some((c) => exclusionForms(c).some((form) => re.test(form))))
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The pattern limited to what is inside the evidence directory: its name in front of a pattern that begins with a separator (\\Users or
 * /Users). Undefined when that is not how the pattern begins, or the directory has no name.
 */
function limitedTo(pattern: string, dir: string): string | undefined {
  const name = dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
  if (!name || !/^(\\\\|\/)/.test(pattern)) return undefined
  const limited = escapeRegex(name) + pattern
  return excludesEvidence(limited, [dir]) ? undefined : limited
}

/** One issue for every pattern that would make THOR skip an evidence directory altogether. */
export function excludeIssues(patterns: string[], roots: { path: string; real: string }[]): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  patterns.forEach((pattern, index) => {
    if (!pattern.trim()) return
    const root = roots.find((r) => excludesEvidence(pattern, [r.path, r.real]))
    if (!root) return
    const limited = limitedTo(pattern, root.path)
    issues.push({
      field: 'excludes',
      index,
      message: `${pattern} matches the evidence directory ${root.path}, so THOR would skip everything in it. THOR matches these patterns against the whole path on this computer, not against the original location. Put the name of the evidence directory into the pattern to limit it to what is inside${limited ? `, for example ${limited}` : ''}.`
    })
  })
  return issues
}
