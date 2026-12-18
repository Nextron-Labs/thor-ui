import { checkRule, MAX_RULES_OFF, ruleKey } from './rules'
import { filterKey, filterPieces, foldText, MAX_FILTER_CHARS, MAX_FILTER_PARTS, MAX_FILTERS, MIN_PART_CHARS, parseFilterText } from './triage'
import type { DeactivatedRule, ExclusionFilter } from './types'

/**
 * A filter set: the text filters and the deactivated rules of one scan written to a file of their own, `<name>.thor-filters.json`, to be
 * read into the scans of other cases. Only the texts and the rule names go into it. Relevant marks and analyst notes belong to one case
 * and name findings by the hash of their record, so they mean nothing in another scan and stay out.
 *
 * The file is meant to be read and kept by people (by e-mail, in a Git repository): JSON with two spaces, one filter per entry, a
 * filter of several parts (a finding must contain all of them) as a list of its parts, a rule by its name and THOR's kind of rule.
 * "rules" is left out when there are none, and "filters" may be empty when there are rules.
 *
 *   {
 *     "format": "thor-ui-filters",
 *     "version": 1,
 *     "name": "Windows image noise",
 *     "description": "Admin tools and WinSxS files of our standard client image",
 *     "appVersion": "0.8.0",
 *     "exportedAt": "2026-12-18T09:12:00.000Z",
 *     "filters": [
 *       { "text": "WinSxS Executable File Creation By Non-System Process", "createdAt": "2026-10-16T08:31:02.000Z" },
 *       { "text": ["\\Windows\\WinSxS\\", "WerFault.exe"], "createdAt": "2026-10-16T08:35:40.000Z" }
 *     ],
 *     "rules": [
 *       { "name": "WinSCP - Potential Exfiltration Tool IOC", "kind": "Filename IOC", "createdAt": "2026-10-16T08:40:11.000Z" }
 *     ]
 *   }
 *
 * Everything in a file that is read is untrusted text: it is checked whole before anything is applied, by the rules a typed filter
 * meets, and shown as plain text.
 */
export const FILTER_SET_FORMAT = 'thor-ui-filters'
export const FILTER_SET_VERSION = 1
export const FILTER_SET_SUFFIX = '.thor-filters.json'
/** 200 filters of 1,000 characters are about 250 KB: a larger file is not one this application wrote. */
export const MAX_FILTER_SET_BYTES = 1024 * 1024
export const MAX_SET_NAME = 100
export const MAX_SET_DESCRIPTION = 1000

/** One filter of a set: its text as THOR UI keeps it (parts one per line), and when it was first set, if the file says. */
export interface FilterSetEntry {
  text: string
  createdAt?: string
}

/** One deactivated rule of a set: its name and kind, and when it was first deactivated, if the file says. */
export interface FilterSetRule {
  name: string
  kind: string
  createdAt?: string
}

export interface FilterSet {
  name?: string
  description?: string
  /** The version of THOR UI that wrote the file. */
  appVersion?: string
  exportedAt?: string
  /** Each filter once, in the order of the file. */
  filters: FilterSetEntry[]
  /** Each deactivated rule once, in the order of the file. */
  rules: FilterSetRule[]
  /** Filters (the same parts, whatever their case or order) and rules that the file holds more than once: read once. */
  repeated: number
}

export type FilterSetRead = { ok: true; set: FilterSet } | { ok: false; error: string }

/** Line breaks: a part of a filter is one line. */
const LINE_BREAK = new RegExp(`[\\r\\n${String.fromCharCode(0x85, 0x2028, 0x2029)}]`)
const isTime = (v: unknown): v is string => typeof v === 'string' && v.length <= 64 && !Number.isNaN(Date.parse(v))

/** A name or a description as it is shown: hidden characters made visible (see foldText), lines kept, white space at the ends dropped. */
const cleanText = (s: string): string =>
  s
    .split(/\r\n|\r|\n/)
    .map((line) => foldText(line).trimEnd())
    .join('\n')
    .trim()

/** A text of a file in a message: on one line, in quotes, and not longer than a line. */
const shown = (s: string): string => {
  const one = foldText(s.replace(/\s+/g, ' ').trim())
  return `“${one.length > 60 ? `${one.slice(0, 59)}…` : one}”`
}

/** The parts of a filter as the file writes them: one text, or a list when a finding must contain several. */
export const fileText = (text: string): string | string[] => {
  const parts = text.split('\n').filter(Boolean)
  return parts.length === 1 ? parts[0] : parts
}

/** The name of a set, checked: one line, not too long. Undefined when there is none. Throws what is wrong. */
export function checkSetName(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string') throw new Error('The name of the filter set is not a text.')
  if (LINE_BREAK.test(v.trim())) throw new Error('The name of the filter set has a line break. Give it a name on one line.')
  const name = cleanText(v)
  if (name.length > MAX_SET_NAME) throw new Error(`The name of the filter set is longer than ${MAX_SET_NAME} characters.`)
  return name || undefined
}

/** The description of a set, checked: a few lines at most. Undefined when there is none. Throws what is wrong. */
export function checkSetDescription(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string') throw new Error('The description of the filter set is not a text.')
  const text = cleanText(v)
  if (text.length > MAX_SET_DESCRIPTION) throw new Error(`The description of the filter set is longer than ${MAX_SET_DESCRIPTION.toLocaleString('en-US')} characters.`)
  return text || undefined
}

/** The file an export writes, for the filters and the deactivated rules of a scan. */
export function filterSetJson(
  filters: ExclusionFilter[],
  meta: { appVersion: string; exportedAt: string; name?: string; description?: string },
  rules: DeactivatedRule[] = []
): string {
  const data = {
    format: FILTER_SET_FORMAT,
    version: FILTER_SET_VERSION,
    ...(meta.name ? { name: meta.name } : {}),
    ...(meta.description ? { description: meta.description } : {}),
    appVersion: meta.appVersion,
    exportedAt: meta.exportedAt,
    filters: filters.map((f) => ({ text: fileText(f.text), createdAt: f.createdAt })),
    ...(rules.length > 0 ? { rules: rules.map((r) => ({ name: r.name, kind: r.kind, createdAt: r.createdAt })) } : {})
  }
  return JSON.stringify(data, null, 2) + '\n'
}

/** What is wrong with one filter of a file, or its text as THOR UI keeps it. */
function readEntry(v: unknown): { text: string; createdAt?: string } | { error: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'is not an entry with a "text"' }
  const o = v as Record<string, unknown>
  const raw = o.text
  let given: string[]
  if (typeof raw === 'string') given = [raw]
  else if (Array.isArray(raw) && raw.length > 0 && raw.every((p) => typeof p === 'string')) given = raw as string[]
  else return { error: 'has no "text" (a text, or a list of texts that a finding must all contain)' }
  if (given.length > MAX_FILTER_PARTS) return { error: `has more than ${MAX_FILTER_PARTS} parts` }
  for (const p of given) {
    if (LINE_BREAK.test(p)) return { error: `has a line break in ${shown(p)}. A filter of several parts lists them: "text": ["first part", "second part"]` }
  }
  // The parts as a typed or selected text is read (hidden characters made visible, a "…" or a tab splits): every one has to be long enough.
  // A short one is not left out, as it is from a selection: a filter that loses a part hides more than the file says.
  const pieces = given.flatMap(filterPieces)
  if (pieces.length === 0) return { error: 'has an empty text' }
  const short = pieces.find((p) => p.length < MIN_PART_CHARS)
  if (short !== undefined) return { error: `has a text shorter than ${MIN_PART_CHARS} characters: ${shown(short)}` }
  const parsed = parseFilterText(pieces.join('\n'))
  if (!parsed.ok) return { error: parsed.error.startsWith('That is too much') ? `is too long (at most ${MAX_FILTER_PARTS} parts and ${MAX_FILTER_CHARS.toLocaleString('en-US')} characters)` : parsed.error.replace(/\.$/, '').toLowerCase() }
  if (o.createdAt !== undefined && !isTime(o.createdAt)) return { error: 'has a "createdAt" that is not a date and time' }
  return { text: parsed.text, ...(isTime(o.createdAt) ? { createdAt: new Date(o.createdAt).toISOString() } : {}) }
}

/** What is wrong with one rule of a file, or the rule. */
function readRule(v: unknown): FilterSetRule | { error: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'is not an entry with a "name" and a "kind"' }
  const o = v as Record<string, unknown>
  const checked = checkRule(o.name, o.kind)
  if (!checked.ok) return { error: checked.error }
  if (o.createdAt !== undefined && !isTime(o.createdAt)) return { error: 'has a "createdAt" that is not a date and time' }
  return { name: checked.name, kind: checked.kind, ...(isTime(o.createdAt) ? { createdAt: new Date(o.createdAt).toISOString() } : {}) }
}

/** What a file that is not a filter set looks like, for a message that says what it is instead. */
function notASet(data: Record<string, unknown>): string {
  if (Array.isArray(data.filters) && Array.isArray(data.relevant) && typeof data.scan === 'string') {
    return 'This is the triage.json of a scan, not an exported filter set. Open that scan in THOR UI and export its filters (Hidden, then Export).'
  }
  if (Array.isArray(data.steps)) return 'This is a THOR UI workflow, not a filter set.'
  return `This file is not a THOR UI filter set (it has no "format": "${FILTER_SET_FORMAT}").`
}

/**
 * Reads a filter set and checks all of it. Nothing of a file with a problem is used: the first problems are named, with the number of
 * the filter, so the file can be put right.
 */
export function parseFilterSet(text: string): FilterSetRead {
  let data: unknown
  try {
    data = JSON.parse(String(text ?? '').replace(/^\uFEFF/, ''))
  } catch {
    return { ok: false, error: 'This file is not a THOR UI filter set: it is not valid JSON. It may be damaged or cut off.' }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: 'This file is not a THOR UI filter set: it does not hold a JSON object.' }
  const o = data as Record<string, unknown>
  if (o.format !== FILTER_SET_FORMAT) return { ok: false, error: notASet(o) }
  const version = o.version
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return { ok: false, error: 'This filter set has no known format version. It may be damaged.' }
  if (version > FILTER_SET_VERSION) {
    return { ok: false, error: `This filter set was written by a newer version of THOR UI (format version ${version}). This version reads format version ${FILTER_SET_VERSION}. Update THOR UI to import it.` }
  }
  let name: string | undefined
  let description: string | undefined
  try {
    name = checkSetName(o.name)
    description = checkSetDescription(o.description)
  } catch (e: any) {
    return { ok: false, error: e.message }
  }
  if (o.appVersion !== undefined && (typeof o.appVersion !== 'string' || o.appVersion.length > 40)) return { ok: false, error: 'This filter set has an "appVersion" that is not a version. It may be damaged.' }
  if (o.exportedAt !== undefined && !isTime(o.exportedAt)) return { ok: false, error: 'This filter set has an "exportedAt" that is not a date and time. It may be damaged.' }
  const appVersion = typeof o.appVersion === 'string' ? foldText(o.appVersion).trim() || undefined : undefined
  const exportedAt = isTime(o.exportedAt) ? new Date(o.exportedAt).toISOString() : undefined
  if (!Array.isArray(o.filters)) return { ok: false, error: 'This filter set has no list of "filters". It may be damaged.' }
  if (o.rules !== undefined && !Array.isArray(o.rules)) return { ok: false, error: 'This filter set has "rules" that are not a list. It may be damaged.' }
  const ruleList: unknown[] = Array.isArray(o.rules) ? o.rules : []
  if (o.filters.length === 0 && ruleList.length === 0) return { ok: false, error: 'This filter set holds no filters and no rules.' }
  if (o.filters.length > MAX_FILTERS) return { ok: false, error: `This filter set holds ${o.filters.length.toLocaleString('en-US')} filters. A scan holds at most ${MAX_FILTERS}.` }
  if (ruleList.length > MAX_RULES_OFF) return { ok: false, error: `This filter set holds ${ruleList.length.toLocaleString('en-US')} rules. A scan hides the matches of at most ${MAX_RULES_OFF.toLocaleString('en-US')} rules.` }
  const problems: string[] = []
  const filters: FilterSetEntry[] = []
  const seen = new Set<string>()
  let repeated = 0
  o.filters.forEach((v, i) => {
    const r = readEntry(v)
    if ('error' in r) return void problems.push(`Filter ${i + 1} ${r.error}.`)
    const key = filterKey(r.text)
    if (seen.has(key)) return void repeated++
    seen.add(key)
    filters.push(r)
  })
  const rules: FilterSetRule[] = []
  const seenRules = new Set<string>()
  ruleList.forEach((v, i) => {
    const r = readRule(v)
    if ('error' in r) return void problems.push(`Rule ${i + 1} ${r.error}.`)
    const key = ruleKey(r.kind, r.name)
    if (seenRules.has(key)) return void repeated++
    seenRules.add(key)
    rules.push(r)
  })
  if (problems.length > 0) {
    const more = problems.length > 3 ? ` ${problems.length - 3} more entries have problems too.` : ''
    return { ok: false, error: `This filter set was not imported. ${problems.slice(0, 3).join(' ')}${more}` }
  }
  return {
    ok: true,
    set: { ...(name ? { name } : {}), ...(description ? { description } : {}), ...(appVersion ? { appVersion } : {}), ...(exportedAt ? { exportedAt } : {}), filters, rules, repeated }
  }
}

/** The name an export suggests for its file: the set's name, or the host's, made safe for any file system. */
export function filterSetFileName(name: string | undefined, hostname: string | undefined): string {
  const base = (name || (hostname ? `${hostname}-filters` : 'filters'))
    .normalize('NFKC')
    .replace(/[^\w.-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80)
  return `${base || 'filters'}${FILTER_SET_SUFFIX}`
}
