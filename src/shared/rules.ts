/**
 * The rules (signatures) that matched the findings of a scan: what a reason of THOR's log says about the rule behind it, and how THOR UI
 * names a rule. Used by the main process (which counts the rules of a scan and hides the findings of deactivated ones) and by the page.
 *
 * A rule is named by its kind and its name as THOR logs them in a reason's signature ("Sigma Rule", "WinSxS Executable File Creation By
 * Non-System Process"). A reason without a rule name (THOR's own heuristics) is named by its summary. The same rule in the scan of another
 * case has the same name, so a deactivated rule can be taken to another scan in a filter set.
 */

export const MAX_RULE_NAME = 300
export const MAX_RULE_KIND = 60
/** A scan holds at most this many deactivated rules: far more than one scan matches. */
export const MAX_RULES_OFF = 1000

/** What separates the kind from the name in a key. A kind never holds it (see ruleOf), a name may. */
const SEP = '|'

/** The identity of a rule in THOR UI: its kind and its name. */
export const ruleKey = (kind: string, name: string): string => `${kind}${SEP}${name}`

/** The kind and the name of a key. Undefined for a text that is not one. */
export function parseRuleKey(key: string): { kind: string; name: string } | undefined {
  const i = typeof key === 'string' ? key.indexOf(SEP) : -1
  if (i <= 0 || i === key.length - 1) return undefined
  return { kind: key.slice(0, i), name: key.slice(i + 1) }
}

/** Line breaks and other line separators: a rule name is one line, in the list and in a filter set file. */
const BREAK_CHARS = `[${String.fromCharCode(10, 13, 0x85, 0x2028, 0x2029)}]`
const BREAKS = new RegExp(`${BREAK_CHARS}+`, 'g')
const HAS_BREAK = new RegExp(BREAK_CHARS)
const oneLine = (s: string, max: number): string => s.replace(BREAKS, ' ').trim().slice(0, max)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)

/** The rule behind one reason of a finding, as THOR logged it. Undefined when the reason names no rule and has no summary either. */
export function ruleOf(reason: any): { name: string; kind: string } | undefined {
  const sig = reason?.signature
  const name = str(sig?.rule_name) ?? str(reason?.summary)
  if (!name) return undefined
  const kind = oneLine(str(sig?.kind) ?? 'Rule', MAX_RULE_KIND).split(SEP).join('/') || 'Rule'
  return { name: oneLine(name, MAX_RULE_NAME), kind }
}

/** What a rule says about itself (from the first reason of it in the scan). Plain text from THOR's log: shown as text, never as markup. */
export interface RuleMeta {
  description?: string
  author?: string
  date?: string
  /** The rule's own id (Sigma rules have one). */
  id?: string
  tags: string[]
  references: string[]
  /** What the rule says it is known to match by mistake (Sigma's "falsepositives"). */
  falsePositives: string[]
}

const list = (v: unknown, n: number, max: number): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? [v] : [])
    .filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    .slice(0, n)
    .map((x) => x.slice(0, max))

export function ruleMeta(reason: any): RuleMeta {
  const sig = reason?.signature ?? {}
  const cut = (v: unknown, max: number) => {
    const s = str(v)
    return s === undefined ? undefined : s.slice(0, max)
  }
  return {
    description: cut(sig.description, 2000),
    author: cut(sig.author, 300),
    date: cut(sig.date, 40),
    id: cut(sig.id, 100),
    tags: list(sig.tags, 30, 100),
    references: list(sig.reference, 10, 500),
    falsePositives: list(sig.false_positives, 10, 300)
  }
}

/** A rule named in a file or by the page, checked: one line, not too long, a kind without the separator. */
export function checkRule(name: unknown, kind: unknown): { ok: true; name: string; kind: string } | { ok: false; error: string } {
  if (typeof name !== 'string' || !name.trim()) return { ok: false, error: 'it has no rule name' }
  if (typeof kind !== 'string' || !kind.trim()) return { ok: false, error: 'it has no rule type ("kind")' }
  if (HAS_BREAK.test(name) || HAS_BREAK.test(kind)) return { ok: false, error: 'its name or type has a line break' }
  if (name.trim().length > MAX_RULE_NAME) return { ok: false, error: `its name is longer than ${MAX_RULE_NAME} characters` }
  if (kind.trim().length > MAX_RULE_KIND || kind.includes(SEP)) return { ok: false, error: 'its type is not one THOR logs' }
  return { ok: true, name: name.trim(), kind: kind.trim() }
}
