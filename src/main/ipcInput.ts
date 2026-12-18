import { MAX_RULE_KIND, MAX_RULE_NAME } from '../shared/rules'
import type { CrossScanQuery, FindingQuery, FindingSort, ScanDraft, Severity, TargetOs } from '../shared/types'

/**
 * What the page sends to the main process, checked before it is used: the right types, sizes that make sense, paging within bounds. The
 * page is the application's own, but whatever reaches the main process must not be able to stall it or have it act on something odd.
 * A value of the wrong kind is refused with a short message; one that is only too long or too large is cut to size.
 */
export class InvalidInput extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export const PATH_MAX = 4096
const SEARCH_MAX = 2000

export function text(v: unknown, max: number, what = 'a value'): string {
  if (typeof v !== 'string') throw new InvalidInput(`That is not ${what}.`)
  return v.length > max ? v.slice(0, max) : v
}
const optionalText = (v: unknown, max: number, what: string) => (v === undefined || v === null ? undefined : text(v, max, what))
export function int(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.floor(v))) : fallback
}
function list(v: unknown, max: number, what: string): unknown[] {
  if (!Array.isArray(v)) throw new InvalidInput(`That is not a list of ${what}.`)
  if (v.length > max) throw new InvalidInput(`At most ${max} ${what}.`)
  return v
}
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback)

export function scanDraft(v: unknown): ScanDraft {
  if (!isObject(v)) throw new InvalidInput('That is not a scan.')
  return {
    sourceHostname: text(v.sourceHostname, 200, 'a host name or label'),
    roots: list(v.roots, 100, 'evidence directories').map((r) => text(r, PATH_MAX, 'a folder')),
    mappings: list(v.mappings ?? [], 100, 'original locations').map((m) => {
      if (!isObject(m)) throw new InvalidInput('That is not an original location.')
      return { current: text(m.current, PATH_MAX, 'a folder'), original: text(m.original, PATH_MAX, 'an original location') }
    }),
    targetOs: oneOf<TargetOs>(v.targetOs, ['Windows', 'Linux', 'auto'], 'auto'),
    ...(v.threads === undefined || v.threads === null ? {} : { threads: int(v.threads, 1, 4096, 1) }),
    ...(v.fileSizeLimit === undefined || v.fileSizeLimit === null ? {} : { fileSizeLimit: text(v.fileSizeLimit, 40, 'a size') }),
    excludePaths: list(v.excludePaths ?? [], 500, 'exclusions').map((p) => text(p, PATH_MAX, 'an exclusion')),
    ...(typeof v.auditTrail === 'boolean' ? { auditTrail: v.auditTrail } : {})
  }
}

/** The longest key of a rule: its kind, the separator and its name. */
export const RULE_KEY_MAX = MAX_RULE_KIND + 1 + MAX_RULE_NAME

const SEVERITIES: readonly (Severity | 'all')[] = ['all', 'Alert', 'Warning', 'Notice']
const SORTS: readonly FindingSort[] = ['level', 'score', 'object', 'reasons', 'module']

export function findingQuery(v: unknown): FindingQuery {
  if (!isObject(v)) throw new InvalidInput('That is not a query.')
  return {
    ...(v.search === undefined ? {} : { search: optionalText(v.search, SEARCH_MAX, 'a search') }),
    ...(v.severity === undefined ? {} : { severity: oneOf(v.severity, SEVERITIES, 'all') }),
    ...(v.module === undefined ? {} : { module: optionalText(v.module, 200, 'a module') }),
    ...(v.relevantOnly === undefined ? {} : { relevantOnly: v.relevantOnly === true }),
    ...(v.withNotes === undefined ? {} : { withNotes: v.withNotes === true }),
    ...(v.firstAsOf === undefined || v.firstAsOf === null ? {} : { firstAsOf: int(v.firstAsOf, 0, Number.MAX_SAFE_INTEGER, 0) }),
    ...(v.locate === undefined || v.locate === null ? {} : { locate: int(v.locate, 0, Number.MAX_SAFE_INTEGER, 0) }),
    ...(v.hiddenBy === undefined ? {} : { hiddenBy: optionalText(v.hiddenBy, 80, 'a filter') }),
    // A rule key is its kind and its name (see shared/rules.ts).
    ...(v.rule === undefined ? {} : { rule: optionalText(v.rule, RULE_KEY_MAX, 'a rule') }),
    ...(v.hiddenByRule === undefined ? {} : { hiddenByRule: optionalText(v.hiddenByRule, RULE_KEY_MAX, 'a rule') }),
    ...(v.sort === undefined ? {} : { sort: oneOf(v.sort, SORTS, 'level') }),
    ...(v.dir === undefined ? {} : { dir: v.dir === 'desc' ? 'desc' : 'asc' }),
    ...(v.upTo === undefined || v.upTo === null ? {} : { upTo: int(v.upTo, 0, Number.MAX_SAFE_INTEGER, 0) }),
    // A page of the list: the grid asks for a few hundred rows at a time.
    offset: int(v.offset, 0, Number.MAX_SAFE_INTEGER, 0),
    limit: int(v.limit, 0, 2000, 100)
  }
}

/** The texts of a list (ids, keys) that the page sends: at most `n`, each cut to `max`; what is not a text is left out. */
export const textList = (v: unknown[], n: number, max: number): string[] =>
  v
    .slice(0, n)
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.slice(0, max))

export function reasonsQuery(v: unknown): { search?: string; offset: number; limit: number } {
  const o = isObject(v) ? v : {}
  return { ...(o.search === undefined ? {} : { search: optionalText(o.search, SEARCH_MAX, 'a search') }), offset: int(o.offset, 0, 1_000_000, 0), limit: int(o.limit, 1, 500, 50) }
}

export function crossScanQuery(v: unknown): CrossScanQuery {
  if (!isObject(v)) throw new InvalidInput('That is not a search.')
  return {
    text: text(v.text, SEARCH_MAX, 'a search'),
    ...(v.runIds === undefined || v.runIds === null ? {} : { runIds: list(v.runIds, 5000, 'scans').map((id) => text(id, 64, 'a scan')) }),
    ...(v.severity === undefined ? {} : { severity: oneOf(v.severity, SEVERITIES, 'all') }),
    ...(v.includeArchived === undefined ? {} : { includeArchived: v.includeArchived === true }),
    ...(v.includeHidden === undefined ? {} : { includeHidden: v.includeHidden === true })
  }
}

/**
 * Folders and files the person chose in one of the application's own dialogs. A new THOR folder (whose program the application then runs)
 * and a license file to copy or to read are accepted only from there, not as any path the page names.
 */
export class Grants {
  private chosen = new Set<string>()
  add(p: string | undefined | null) {
    if (p) this.chosen.add(p)
    return p
  }
  has(p: string) {
    return this.chosen.has(p)
  }
}
