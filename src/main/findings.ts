import { createHash } from 'node:crypto'
import { plural } from '../shared/format'
import { MAX_RULES_OFF, ruleKey, ruleMeta, type RuleMeta } from '../shared/rules'
import { containsAll, containsPart, filterKey, filterLabel, lowerParts, MAX_FILTERS, parseFilterText, searchTerms } from '../shared/triage'
import type { FindingRules } from './events'
import { MAX_MARKS } from './triage'
import type {
  DeactivatedRule,
  DeactivatedRuleInfo,
  ExclusionFilter,
  ExclusionFilterInfo,
  FilterSetPreview,
  FindingPage,
  FindingQuery,
  FindingRow,
  FindingSort,
  MarkRef,
  RuleDetail,
  RuleEffect,
  RuleList,
  RuleRow,
  Severity
} from '../shared/types'

interface Entry {
  row: FindingRow
  search: string
  /** The hashes of the file, lower case. Only a long text is looked for in them (see containsPart). */
  hashes: string
  /** Position of the record in the THOR JSON log, so details can be read on demand. */
  offset: number
  length: number
  /** Identity of the finding that survives a restart (see recordKey). */
  key: string
  /** How many exclusion filters this finding contains. Above 0 it is hidden, unless it is relevant. */
  hid: number
  /** The rules that matched it (their numbers in FindingStore.rules), each once. */
  rules: number[]
  /** How many of them are deactivated. When all are, it is hidden (see ruleHidden), unless it is relevant. */
  off: number
  /** THOR logged every reason it counted and each names a rule: only then can the rules hide it (see FindingRules). */
  whole: boolean
}

/** A rule that matched findings of the run (see shared/rules.ts). */
interface Rule {
  key: string
  name: string
  kind: string
  scoreMin?: number
  scoreMax?: number
  /** Every finding it matched (seq), relevant and hidden ones included. */
  hits: number[]
  sev: Record<Severity, number>
  /** Findings no other rule matched (and whose reasons THOR logged all of). */
  alone: number
  meta: RuleMeta
  /** When it was deactivated; undefined while it is on. */
  off?: string
}

const NO_RULES: number[] = []
/** Every rule that matched the finding is deactivated: it is hidden, unless it is relevant. One that another rule matched too stays. */
const ruleHidden = (e: Entry): boolean => e.whole && e.off > 0 && e.off === e.rules.length
/** Hidden by a filter or by the deactivated rules (unless it is relevant, which the caller looks at). */
const hiddenNow = (e: Entry): boolean => e.hid > 0 || ruleHidden(e)

/** A finding the reader called relevant. */
export interface Mark {
  at: string
  /** What the saved file remembers about the finding, so it can be read without the log. */
  ref?: MarkRef
}

interface Filter {
  id: string
  text: string
  /** The lower case parts a finding has to contain. */
  parts: string[]
  createdAt: string
  /** Every finding that contains it (seq), relevant ones included. Kept so that removing the filter does not have to look again. */
  hits: number[]
  /** The same by level. */
  sev: Record<Severity, number>
}

const noSeverity = (): Record<Severity, number> => ({ Alert: 0, Warning: 0, Notice: 0 })

/** A sorted list of findings with the triage decisions applied: hidden ones left out, relevant ones first. */
interface View {
  list: number[]
  hidden: number
  relevant: number
}

const SEV_RANK: Record<Severity, number> = { Alert: 0, Warning: 1, Notice: 2 }

/**
 * Identity of a finding that survives a restart: a hash of the record as THOR wrote it (its line in the log). It does not depend on where
 * the record sits in the log, on how the list is sorted or filtered, or on what has been loaded yet, so a decision about a finding finds it
 * again after the app is restarted, and never lands on another finding if the log is read again from a different position.
 * THOR does not write two byte-identical records (every one carries its own time to the microsecond), but a log put together by hand can:
 * the store gives the second one the key `<hash>.2`, the third `<hash>.3` (see FindingStore.add), so each is a finding of its own.
 */
export function recordKey(raw: string): string {
  return createHash('sha256').update(raw).digest('base64url').slice(0, 22)
}

/** The hash part of a key: what recordKey gives for the record's text, without the number of a repeat. */
export const keyHash = (key: string): string => key.split('.')[0]

/** What the saved file keeps of a finding next to its key. */
export const markRef = (row: FindingRow): MarkRef => ({ time: row.time, severity: row.severity, score: row.score, module: row.module, message: row.message, name: row.name, path: row.path })

const MAX_VIEWS = 4
/** How many changes of marks are remembered to list a page as it was opened (see marksAt). */
const MAX_MARK_LOG = 10_000

/**
 * In-memory index of the findings of one run. Holds only lightweight rows and search text;
 * the full record is re-read from the log by offset when a finding is opened.
 * Append-only while a run is active, so `seq < upTo` is an exact historical snapshot.
 *
 * The reader's triage decisions are applied here, over the whole run, not to the rows a page happens to hold:
 *  - Exclusion filters hide every finding whose search text contains their text. A filter is evaluated once against everything that is
 *    in the run when it is added, and once against each finding that arrives later.
 *  - Relevant findings come first, whatever the sort, and no exclusion filter hides them. The search, severity and module filters
 *    still apply to them: those are the lens the reader is looking through right now.
 * The expensive part (sorting) does not depend on either decision, so deciding something again never sorts a large run again.
 */
/**
 * One collator for every comparison: localeCompare with options builds one per call, which made sorting 200,000 findings by Object take
 * several seconds of the main process (and with it every window and every scan's log reading).
 */
const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
const byText = new Intl.Collator()

export class FindingStore {
  private entries: Entry[] = []
  private moduleSet = new Set<string>()
  /** Sorted lists of the seq numbers that pass the search, severity and module filters. Independent of the triage decisions. */
  private cache = new Map<string, number[]>()
  /** The latest sorted list per filter and sort, whatever its snapshot: a later snapshot only has to merge the findings added since. */
  private latest = new Map<string, { upTo: number; list: number[] }>()
  /** The same lists with the decisions applied. */
  private views = new Map<string, View>()
  private filters: Filter[] = []
  /** The rules that matched findings of the run, in the order they first did; `ruleIndex` finds one by its key. */
  private rules: Rule[] = []
  private ruleIndex = new Map<string, number>()
  /** The deactivated rules, by key, in the order they were deactivated. Kept when the log is read again, like the filters. */
  private rulesOff = new Map<string, DeactivatedRule>()
  private marks = new Map<string, Mark>()
  /** Keys of marks that have a finding in the log. */
  private present = new Set<string>()
  /** How often each record text was seen, so that a repeat gets a key of its own (see recordKey). */
  private seen = new Map<string, number>()
  /** Keys of the findings that have an analyst note (kept in notes.ts; the runner tells the store). */
  private noted = new Set<string>()
  /** Every mark set or taken off since the decisions were loaded, with the revision it made: what was relevant at an earlier revision. */
  private markLog: { key: string; on: boolean; rev: number }[] = []
  private revision = 0
  private statsKey = ''
  private statsValue = { hidden: 0, kept: 0, noted: 0, notedOnly: 0 }

  get size() {
    return this.entries.length
  }

  /** Changes with every decision about a finding or a filter. */
  get rev() {
    return this.revision
  }

  /** Forgets the findings (the log is read again from its start). The decisions stay and are applied again as the findings come in. */
  clear() {
    this.entries = []
    this.moduleSet.clear()
    this.cache.clear()
    this.latest.clear()
    this.present.clear()
    this.seen.clear()
    this.rules = []
    this.ruleIndex.clear()
    for (const f of this.filters) {
      f.hits = []
      f.sev = noSeverity()
    }
    this.touch()
  }

  /** The number of a rule, made when the run has not had it yet. */
  private ruleOf(kind: string, name: string, reason: unknown): number {
    const key = ruleKey(kind, name)
    let i = this.ruleIndex.get(key)
    if (i === undefined) {
      i = this.rules.length
      this.ruleIndex.set(key, i)
      const off = this.rulesOff.get(key)
      this.rules.push({ key, name, kind, hits: [], sev: noSeverity(), alone: 0, meta: ruleMeta(reason), ...(off ? { off: off.createdAt } : {}) })
    }
    return i
  }

  add(row: Omit<FindingRow, 'seq'>, search: string, offset: number, length: number, key = `o${offset}`, hashes = '', rules?: FindingRules): FindingRow {
    const seq = this.entries.length
    const times = (this.seen.get(key) ?? 0) + 1
    this.seen.set(key, times)
    if (times > 1) key = `${key}.${times}`
    const full: FindingRow = { ...row, seq }
    // The rules that matched it, each once (THOR can name a rule in several reasons of one finding).
    let ids = NO_RULES
    let off = 0
    if (rules && rules.hits.length > 0) {
      ids = []
      for (const h of rules.hits) {
        const i = this.ruleOf(h.kind, h.name, h.reason)
        const r = this.rules[i]
        if (h.score !== undefined) {
          r.scoreMin = Math.min(r.scoreMin ?? h.score, h.score)
          r.scoreMax = Math.max(r.scoreMax ?? h.score, h.score)
        }
        if (ids.includes(i)) continue
        ids.push(i)
        r.hits.push(seq)
        r.sev[row.severity]++
        if (r.off !== undefined) off++
      }
      if (ids.length === 1 && rules.whole) this.rules[ids[0]].alone++
    }
    const entry: Entry = { row: full, search, hashes, offset, length, key, hid: 0, rules: ids, off, whole: rules?.whole ?? false }
    this.entries.push(entry)
    if (row.module) this.moduleSet.add(row.module)
    // A finding that arrives while the scan runs meets the filters that are set already.
    for (const f of this.filters) {
      if (containsAll(search, hashes, f.parts)) {
        f.hits.push(seq)
        f.sev[row.severity]++
        entry.hid++
      }
    }
    if (this.marks.size > 0 && this.marks.has(key)) this.present.add(key)
    return full
  }

  /** The row as the list shows it: with its key, the mark and whether it has a note. */
  row(seq: number): FindingRow | undefined {
    const e = this.entries[seq]
    if (!e) return undefined
    const mark = this.marks.size > 0 ? this.marks.get(e.key) : undefined
    const note = this.noted.size > 0 && this.noted.has(e.key)
    return {
      ...e.row,
      key: e.key,
      ...(mark ? { relevant: { at: mark.at, ...(e.hid > 0 ? { excludedBy: e.hid } : {}), ...(ruleHidden(e) ? { rulesOff: true } : {}) } } : {}),
      ...(note ? { hasNote: true } : {})
    }
  }

  key(seq: number): string | undefined { return this.entries[seq]?.key }

  location(seq: number): { offset: number; length: number } | undefined {
    const e = this.entries[seq]
    return e && { offset: e.offset, length: e.length }
  }

  modules(): string[] {
    return [...this.moduleSet].sort()
  }

  private compare(sort: FindingSort): (a: Entry, b: Entry) => number {
    // Comparators give the natural ascending order of the displayed value; dir 'desc' reverses it.
    const score = (e: Entry) => e.row.score ?? -1
    switch (sort) {
      case 'score':
        return (a, b) => score(a) - score(b)
      case 'object':
        return (a, b) => byName.compare(a.row.name, b.row.name) || byText.compare(a.row.dir ?? '', b.row.dir ?? '')
      case 'reasons':
        return (a, b) => a.row.reasonCount - b.row.reasonCount
      case 'module':
        return (a, b) => byText.compare(a.row.module, b.row.module)
      default:
        // Default order: Alerts, then Warnings, then Notices; highest score first within a level.
        return (a, b) => SEV_RANK[a.row.severity] - SEV_RANK[b.row.severity] || score(b) - score(a)
    }
  }

  /** Sorted, filtered seq list for a query (cached; the snapshot makes the result deterministic). */
  private sorted(q: FindingQuery, upTo: number): { key: string; list: number[] } {
    const sort = q.sort ?? 'level'
    const dir = q.dir ?? 'asc'
    const terms = searchTerms(q.search ?? '')
    const sev = q.severity && q.severity !== 'all' ? q.severity : ''
    // Only the findings of one rule: one that the run has not had (yet) has none.
    const rule = q.rule ? (this.ruleIndex.get(q.rule) ?? -1) : undefined
    const shape = [sev, q.module ?? '', terms.join(' '), sort, dir, q.rule ?? ''].join('\u0001')
    const key = `${shape}\u0001${upTo}`
    const hit = this.cache.get(key)
    if (hit) return { key, list: hit }
    const cmp = this.compare(sort)
    const order = (a: Entry, b: Entry) => (dir === 'desc' ? -1 : 1) * cmp(a, b) || a.row.seq - b.row.seq
    const passes = (e: Entry) =>
      (!sev || e.row.severity === sev) && (!q.module || e.row.module === q.module) && (rule === undefined || e.rules.includes(rule)) && terms.every((t) => containsPart(e.search, e.hashes, t))
    // While a scan runs every snapshot is a little larger than the last: the findings added since are sorted on their own and merged in.
    const before = this.latest.get(shape)
    let out: number[]
    if (before && before.upTo <= upTo) {
      const added = this.entries.slice(before.upTo, upTo).filter(passes).sort(order)
      out = []
      let i = 0
      let j = 0
      while (i < before.list.length && j < added.length) out.push(order(this.entries[before.list[i]], added[j]) <= 0 ? before.list[i++] : added[j++].row.seq)
      while (i < before.list.length) out.push(before.list[i++])
      while (j < added.length) out.push(added[j++].row.seq)
    } else {
      out = this.entries.slice(0, upTo).filter(passes).sort(order).map((e) => e.row.seq)
    }
    if (!before || before.upTo <= upTo) {
      this.latest.set(shape, { upTo, list: out })
      if (this.latest.size > 16) this.latest.delete(this.latest.keys().next().value as string)
    }
    if (this.cache.size >= 8) this.cache.delete(this.cache.keys().next().value as string)
    this.cache.set(key, out)
    return { key, list: out }
  }

  /**
   * The keys that were marked relevant at revision `rev`: the marks now, with the changes made since taken back. Undefined when that is the
   * marks now (nothing changed since), or when the log does not reach back that far.
   */
  private marksAt(rev: number | undefined): Set<string> | undefined {
    if (rev === undefined || rev >= this.revision) return undefined
    const last = this.markLog.length - 1
    if (last < 0 || this.markLog[last].rev <= rev) return undefined
    if (this.markLog.length >= MAX_MARK_LOG && this.markLog[0].rev > rev) return undefined
    const at = new Set(this.marks.keys())
    for (let i = last; i >= 0 && this.markLog[i].rev > rev; i--) {
      const c = this.markLog[i]
      if (c.on) at.delete(c.key)
      else at.add(c.key)
    }
    return at
  }

  /**
   * The list the reader sees: the sorted one with the findings that the exclusion filters hide left out and the relevant ones moved to the
   * front (keeping the sort among them). One pass over the sorted list, so a decision costs a pass and not a sort.
   * With `firstAsOf` the front holds what was relevant then: a finding marked since stays in its place (and is never hidden: it is
   * relevant), one whose mark was taken off since stays at the front, until the list is opened again at a newer revision.
   */
  private view(q: FindingQuery, upTo: number): View {
    const { key, list } = this.sorted(q, upTo)
    if (!q.hiddenBy && !q.hiddenByRule && this.filters.length === 0 && this.rulesOff.size === 0 && this.marks.size === 0 && !q.relevantOnly && !q.withNotes && this.markLog.length === 0)
      return { list, hidden: 0, relevant: 0 }
    const then = this.marksAt(q.firstAsOf)
    const viewKey = `${key}\u0002${this.revision}\u0002${q.relevantOnly ? 1 : 0}\u0002${q.withNotes ? 1 : 0}\u0002${q.hiddenBy ?? ''}\u0002${q.hiddenByRule ?? ''}\u0002${then ? q.firstAsOf : ''}`
    const hit = this.views.get(viewKey)
    if (hit) return hit
    let out: View
    if (q.hiddenBy) {
      // What one filter hides: the findings that contain its text, in the order of the sort. Relevant ones are among them, not moved.
      const f = this.filters.find((x) => x.id === q.hiddenBy)
      const mask = new Uint8Array(this.entries.length)
      for (const s of f?.hits ?? []) mask[s] = 1
      out = { list: f ? list.filter((s) => mask[s] === 1) : [], hidden: 0, relevant: 0 }
    } else if (q.hiddenByRule) {
      // What a deactivated rule hides: its findings that no rule that is on matched. Relevant ones are among them, not moved.
      const i = this.ruleIndex.get(q.hiddenByRule)
      out = {
        list:
          i === undefined
            ? []
            : list.filter((s) => {
                const e = this.entries[s]
                return e.rules.includes(i) && ruleHidden(e)
              }),
        hidden: 0,
        relevant: 0
      }
    } else {
      const first: number[] = []
      const rest: number[] = []
      let hidden = 0
      const front = then ?? this.marks
      const marked = this.marks.size > 0
      for (const s of list) {
        const e = this.entries[s]
        // Only the findings with a note: a lens like the search, so the filters still apply (the relevant ones stay first).
        if (q.withNotes && !this.noted.has(e.key)) continue
        if (front.size > 0 && front.has(e.key)) first.push(s)
        else if (marked && this.marks.has(e.key)) rest.push(s) // marked since the list was opened: in its place, and not hidden
        else if (q.relevantOnly) continue
        else if (hiddenNow(e)) hidden++
        else rest.push(s)
      }
      out = { list: first.length > 0 ? first.concat(rest) : rest, hidden, relevant: first.length }
    }
    if (this.views.size >= MAX_VIEWS) this.views.delete(this.views.keys().next().value as string)
    this.views.set(viewKey, out)
    return out
  }

  query(q: FindingQuery): FindingPage {
    const upTo = Math.min(q.upTo ?? this.entries.length, this.entries.length)
    const v = this.view(q, upTo)
    return {
      rows: v.list.slice(q.offset, q.offset + q.limit).map((s) => this.row(s)!),
      ...(q.locate !== undefined ? { located: v.list.indexOf(q.locate) } : {}),
      filtered: v.list.length,
      snapshotTotal: upTo,
      latest: this.entries.length,
      modules: this.modules(),
      relevant: v.relevant,
      hidden: v.hidden,
      rev: this.revision
    }
  }

  /** A bounded, unsorted slice of the existing index for cross-scan search. */
  searchChunk(terms: string[], severity: Severity | 'all', includeHidden: boolean, start: number, end: number) {
    const hits: { row: FindingRow; key: string; hidden: boolean; matchedHash?: string }[] = []
    for (let i = start; i < Math.min(end, this.entries.length); i++) {
      const e = this.entries[i]
      const hidden = hiddenNow(e) && !this.marks.has(e.key)
      if ((!includeHidden && hidden) || (severity !== 'all' && e.row.severity !== severity)) continue
      if (!terms.every(t => containsPart(e.search, e.hashes, t))) continue
      // A term found only in the file's hashes: the row shows none of them, so the hash goes with it (audit L-70).
      const inHash = terms.find(t => !e.search.includes(t))
      const matchedHash = inHash ? e.hashes.split(/[^0-9a-z]+/).find(h => h.includes(inHash)) : undefined
      hits.push({ row: this.row(i)!, key: e.key, hidden, ...(matchedHash ? { matchedHash } : {}) })
    }
    return hits
  }

  // ---- Triage: what the reader decided about the findings of this run ----

  private touch() {
    this.revision++
    this.views.clear()
    this.statsKey = ''
  }

  private info(f: Filter): ExclusionFilterInfo {
    return { id: f.id, text: f.text, createdAt: f.createdAt, hides: f.hits.length, bySeverity: { ...f.sev } }
  }

  /**
   * Takes over saved decisions. Meant for before the log is read, so that each finding meets them as it comes in; findings that are
   * there already are looked at again.
   */
  loadTriage(filters: ExclusionFilter[], marks: Map<string, Mark>, rules: DeactivatedRule[] = []) {
    this.filters = []
    for (const f of filters) {
      const parsed = parseFilterText(f.text)
      if (!parsed.ok || this.filters.length >= MAX_FILTERS) continue
      this.filters.push({ id: f.id, text: parsed.text, parts: lowerParts(parsed.text), createdAt: f.createdAt, hits: [], sev: noSeverity() })
    }
    this.rulesOff = new Map()
    for (const r of rules) {
      const key = ruleKey(r.kind, r.name)
      if (this.rulesOff.size >= MAX_RULES_OFF || this.rulesOff.has(key)) continue
      this.rulesOff.set(key, { name: r.name, kind: r.kind, createdAt: r.createdAt })
    }
    for (const r of this.rules) {
      const off = this.rulesOff.get(r.key)
      if (off) r.off = off.createdAt
      else delete r.off
    }
    this.marks = new Map(marks)
    this.markLog = []
    this.present.clear()
    this.entries.forEach((e, seq) => {
      e.hid = 0
      e.off = 0
      for (const i of e.rules) if (this.rules[i].off !== undefined) e.off++
      for (const f of this.filters) {
        if (containsAll(e.search, e.hashes, f.parts)) {
          f.hits.push(seq)
          f.sev[e.row.severity]++
          e.hid++
        }
      }
      if (this.marks.has(e.key)) this.present.add(e.key)
    })
    this.touch()
  }

  /** What has to be saved. */
  snapshot(): { filters: ExclusionFilter[]; marks: Map<string, Mark>; rules: DeactivatedRule[] } {
    return { filters: this.filters.map((f) => ({ id: f.id, text: f.text, createdAt: f.createdAt })), marks: new Map(this.marks), rules: [...this.rulesOff.values()].map((r) => ({ ...r })) }
  }

  /**
   * Hides every finding that contains the text, now and as they arrive. Finds them with one look at each finding that is in the run
   * (in memory, no reading of the log). A text that is a filter already is not added twice.
   */
  addFilter(
    text: string,
    id: string,
    createdAt: string
  ): { ok: true; filter: ExclusionFilterInfo; duplicate: boolean; newlyHidden: number; newlyHiddenBySeverity: Record<Severity, number>; kept: number } | { ok: false; error: string } {
    const parsed = parseFilterText(text)
    if (!parsed.ok) return parsed
    const key = filterKey(parsed.text)
    const same = this.filters.find((f) => filterKey(f.text) === key)
    if (same) return { ok: true, filter: this.info(same), duplicate: true, newlyHidden: 0, newlyHiddenBySeverity: noSeverity(), kept: 0 }
    if (this.filters.length >= MAX_FILTERS) return { ok: false, error: `There are ${MAX_FILTERS} filters already. Remove some first.` }
    const f: Filter = { id, text: parsed.text, parts: lowerParts(parsed.text), createdAt, hits: [], sev: noSeverity() }
    let newlyHidden = 0
    const newlyHiddenBySeverity = noSeverity()
    let kept = 0
    const marked = this.marks.size > 0
    for (let seq = 0; seq < this.entries.length; seq++) {
      const e = this.entries[seq]
      if (!containsAll(e.search, e.hashes, f.parts)) continue
      f.hits.push(seq)
      f.sev[e.row.severity]++
      if (marked && this.marks.has(e.key)) kept++
      else if (!hiddenNow(e)) {
        newlyHidden++
        newlyHiddenBySeverity[e.row.severity]++
      }
      e.hid++
    }
    this.filters.push(f)
    this.touch()
    return { ok: true, filter: this.info(f), duplicate: false, newlyHidden, newlyHiddenBySeverity, kept }
  }

  /**
   * What a set of filters and rules would do if it were added now, without adding it: which of its texts are filters already and which
   * rules are deactivated already, and for each new one how many findings it would take. `wouldHide` counts each finding once that is in
   * the list now and that one of the new filters, or the new rules together with the ones that are off, would take out of it (a relevant
   * finding stays: `kept`).
   */
  previewFilters(texts: string[], rules: { name: string; kind: string }[] = []): FilterSetPreview {
    const have = new Set(this.filters.map((f) => filterKey(f.text)))
    const seen = new Set<string>()
    const existing: string[] = []
    const fresh: { text: string; parts: string[]; hides: number; bySeverity: Record<Severity, number> }[] = []
    for (const t of texts) {
      const parsed = parseFilterText(t)
      if (!parsed.ok) continue
      const key = filterKey(parsed.text)
      if (seen.has(key)) continue
      seen.add(key)
      if (have.has(key)) existing.push(parsed.text)
      else fresh.push({ text: parsed.text, parts: lowerParts(parsed.text), hides: 0, bySeverity: noSeverity() })
    }
    // The rules: the ones that are off already are skipped; for each finding, how many of its rules the new ones would switch off.
    const seenRules = new Set<string>()
    const existingRules: { name: string; kind: string }[] = []
    const freshRules: { name: string; kind: string; idx?: number; findings: number; hides: number; bySeverity: Record<Severity, number> }[] = []
    const extra = new Map<number, number>()
    for (const r of rules) {
      const key = ruleKey(r.kind, r.name)
      if (seenRules.has(key)) continue
      seenRules.add(key)
      if (this.rulesOff.has(key)) {
        existingRules.push({ name: r.name, kind: r.kind })
        continue
      }
      const idx = this.ruleIndex.get(key)
      const hits = idx === undefined ? [] : this.rules[idx].hits
      for (const s of hits) extra.set(s, (extra.get(s) ?? 0) + 1)
      freshRules.push({ name: r.name, kind: r.kind, idx, findings: hits.length, hides: 0, bySeverity: noSeverity() })
    }
    const ruleHides = (e: Entry, seq: number) => {
      const more = extra.get(seq) ?? 0
      return more > 0 && e.whole && e.off + more === e.rules.length
    }
    for (const f of freshRules) {
      if (f.idx === undefined) continue
      for (const s of this.rules[f.idx].hits) {
        const e = this.entries[s]
        if (!ruleHides(e, s)) continue
        f.hides++
        f.bySeverity[e.row.severity]++
      }
    }
    let wouldHide = 0
    const wouldHideBySeverity = noSeverity()
    let kept = 0
    const marked = this.marks.size > 0
    if (fresh.length > 0 || extra.size > 0) {
      for (let seq = 0; seq < this.entries.length; seq++) {
        const e = this.entries[seq]
        let hit = ruleHides(e, seq)
        for (const f of fresh) {
          if (!containsAll(e.search, e.hashes, f.parts)) continue
          f.hides++
          f.bySeverity[e.row.severity]++
          hit = true
        }
        if (!hit) continue
        if (marked && this.marks.has(e.key)) kept++
        else if (!hiddenNow(e)) {
          wouldHide++
          wouldHideBySeverity[e.row.severity]++
        }
      }
    }
    return {
      fresh: fresh.map(({ text, hides, bySeverity }) => ({ text, hides, bySeverity })),
      existing,
      freshRules: freshRules.map(({ name, kind, findings, hides, bySeverity }) => ({ name, kind, findings, hides, bySeverity })),
      existingRules,
      wouldHide,
      wouldHideBySeverity,
      kept,
      room: Math.max(0, MAX_FILTERS - this.filters.length),
      ruleRoom: Math.max(0, MAX_RULES_OFF - this.rulesOff.size),
      findings: this.entries.length
    }
  }

  /**
   * Adds several filters in one step (an imported set): all of them or none. Texts that are filters already, or that come twice, are
   * skipped. Refused, with nothing added, when a text is not a filter or the scan would hold more than MAX_FILTERS.
   */
  addFilters(
    list: { text: string; id: string; createdAt: string }[]
  ): { ok: true; added: ExclusionFilterInfo[]; skipped: number; newlyHidden: number; newlyHiddenBySeverity: Record<Severity, number>; kept: number } | { ok: false; error: string } {
    const have = new Set(this.filters.map((f) => filterKey(f.text)))
    const fresh: Filter[] = []
    let skipped = 0
    for (const item of list) {
      const parsed = parseFilterText(item.text)
      if (!parsed.ok) return { ok: false, error: `“${filterLabel(item.text)}” is not a filter: ${parsed.error}` }
      const key = filterKey(parsed.text)
      if (have.has(key)) {
        skipped++
        continue
      }
      have.add(key)
      fresh.push({ id: item.id, text: parsed.text, parts: lowerParts(parsed.text), createdAt: item.createdAt, hits: [], sev: noSeverity() })
    }
    if (this.filters.length + fresh.length > MAX_FILTERS) {
      return { ok: false, error: `This scan has ${plural(this.filters.length, 'filter')} and would get ${fresh.length} more: a scan holds at most ${MAX_FILTERS}. Remove some first.` }
    }
    let newlyHidden = 0
    const newlyHiddenBySeverity = noSeverity()
    let kept = 0
    const marked = this.marks.size > 0
    if (fresh.length > 0) {
      for (let seq = 0; seq < this.entries.length; seq++) {
        const e = this.entries[seq]
        const before = e.hid
        for (const f of fresh) {
          if (!containsAll(e.search, e.hashes, f.parts)) continue
          f.hits.push(seq)
          f.sev[e.row.severity]++
          e.hid++
        }
        if (e.hid === before) continue
        if (marked && this.marks.has(e.key)) kept++
        else if (before === 0 && !ruleHidden(e)) {
          newlyHidden++
          newlyHiddenBySeverity[e.row.severity]++
        }
      }
      this.filters.push(...fresh)
      this.touch()
    }
    return { ok: true, added: fresh.map((f) => this.info(f)), skipped, newlyHidden, newlyHiddenBySeverity, kept }
  }

  removeFilter(id: string): boolean {
    return this.removeFilters([id]) > 0
  }

  /** Removes the filters with these ids (an import that is undone); ids that are not there any more are passed over. Returns how many went. */
  removeFilters(ids: Iterable<string>): number {
    const gone = new Set(ids)
    const keep: Filter[] = []
    let n = 0
    for (const f of this.filters) {
      if (!gone.has(f.id)) {
        keep.push(f)
        continue
      }
      for (const seq of f.hits) this.entries[seq].hid--
      n++
    }
    if (n === 0) return 0
    this.filters = keep
    this.touch()
    return n
  }

  /** Removes every filter. Returns how many there were. */
  clearFilters(): number {
    const n = this.filters.length
    for (const f of this.filters) for (const seq of f.hits) this.entries[seq].hid = 0
    this.filters = []
    if (n > 0) this.touch()
    return n
  }

  /**
   * Marks a finding relevant or takes the mark off. The finding is named by its number and, when the caller knows it, its key: a number
   * whose finding is not that one any more (the log was read again) is refused. A scan holds at most MAX_MARKS marks: more would make a
   * file that is not read again (see triage.ts).
   */
  setRelevant(seq: number, on: boolean, at: string, key?: string): 'ok' | 'missing' | 'changed' | 'full' {
    const e = this.entries[seq]
    if (!e) return 'missing'
    if (key !== undefined && key !== e.key) return 'changed'
    const had = this.marks.has(e.key)
    if (on && !had && this.marks.size >= MAX_MARKS) return 'full'
    if (on && !had) {
      this.marks.set(e.key, { at, ref: markRef(e.row) })
      this.present.add(e.key)
      this.touch()
    } else if (!on && had) {
      this.marks.delete(e.key)
      this.present.delete(e.key)
      this.touch()
    } else return 'ok'
    this.markLog.push({ key: e.key, on, rev: this.revision })
    if (this.markLog.length > MAX_MARK_LOG) this.markLog.splice(0, this.markLog.length - MAX_MARK_LOG)
    return 'ok'
  }

  /** Which findings have an analyst note: all of them at once (when the notes are read), or one that got or lost its note. */
  setNoted(keys: Iterable<string>): void
  setNoted(key: string, on: boolean): void
  setNoted(a: Iterable<string> | string, on?: boolean) {
    if (typeof a === 'string') {
      if (on === this.noted.has(a)) return
      if (on) this.noted.add(a)
      else this.noted.delete(a)
    } else this.noted = new Set(a)
    this.touch()
  }

  /** The number of exclusion filters that hide this finding (0 for a relevant one: no filter hides it). */
  hiddenBy(seq: number): number {
    const e = this.entries[seq]
    return e && e.hid > 0 && !this.marks.has(e.key) ? e.hid : 0
  }

  /** Every rule that matched this finding is deactivated, so it is not in the list (false for a relevant one). */
  hiddenByRules(seq: number): boolean {
    const e = this.entries[seq]
    return !!e && ruleHidden(e) && !this.marks.has(e.key)
  }

  // ---- Rules: the ones that matched the findings of this run, and the deactivated ones ----

  isRuleOff(key: string): boolean {
    return this.rulesOff.has(key)
  }

  private ruleRow(r: Rule): RuleRow {
    let hides = 0
    if (r.off !== undefined) for (const s of r.hits) if (this.hiddenByRuleNow(this.entries[s])) hides++
    return {
      key: r.key,
      name: r.name,
      kind: r.kind,
      ...(r.scoreMax !== undefined ? { score: r.scoreMax } : {}),
      ...(r.scoreMin !== undefined && r.scoreMin !== r.scoreMax ? { scoreMin: r.scoreMin } : {}),
      findings: r.hits.length,
      bySeverity: { ...r.sev },
      alone: r.alone,
      ...(r.off !== undefined ? { off: r.off } : {}),
      hides
    }
  }

  /** Every rule that matched a finding of the run, with its numbers. Unsorted: the page sorts. */
  ruleList(): RuleList {
    return { rev: this.revision, findings: this.entries.length, rules: this.rules.map((r) => this.ruleRow(r)) }
  }

  /**
   * One rule: what it says about itself, where its findings are, which rules matched them too, and what deactivating it does to the list
   * (for a rule that is on: would do now).
   */
  ruleDetail(key: string): RuleDetail | undefined {
    const i = this.ruleIndex.get(key)
    if (i === undefined) return undefined
    const r = this.rules[i]
    const effect: RuleEffect = { hides: 0, bySeverity: noSeverity(), shared: 0, kept: 0, filtered: 0, partial: 0 }
    const places = new Map<string, number>()
    let noPlace = 0
    const also = new Map<number, number>()
    const modules = new Map<string, number>()
    const thisOn = r.off === undefined ? 1 : 0
    for (const s of r.hits) {
      const e = this.entries[s]
      const place = e.row.location ?? e.row.dir
      if (place) places.set(place, (places.get(place) ?? 0) + 1)
      else noPlace++
      if (e.row.module) modules.set(e.row.module, (modules.get(e.row.module) ?? 0) + 1)
      for (const j of e.rules) if (j !== i) also.set(j, (also.get(j) ?? 0) + 1)
      if (!e.whole) effect.partial++
      else if (e.off + thisOn < e.rules.length) effect.shared++
      else if (this.marks.size > 0 && this.marks.has(e.key)) effect.kept++
      else if (e.hid > 0) effect.filtered++
      else {
        effect.hides++
        effect.bySeverity[e.row.severity]++
      }
    }
    const most = <K>(m: Map<K, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n)
    return {
      row: this.ruleRow(r),
      ...r.meta,
      effect,
      places: most(places, 8).map(([place, n]) => ({ place, n })),
      placeCount: places.size,
      noPlace,
      also: most(also, 10).map(([j, n]) => {
        const o = this.rules[j]
        return { key: o.key, name: o.name, kind: o.kind, n, ...(o.off !== undefined ? { off: true } : {}) }
      }),
      modules: most(modules, 10).map(([name, n]) => ({ name, n }))
    }
  }

  /**
   * Deactivates rules, in one step: all of them or none. A finding is hidden when every rule that matched it is deactivated; one that a
   * rule that is on matched too stays. Rules that are off already are skipped. A rule the run has not had (from a filter set) is kept and
   * hides the findings of it that arrive.
   */
  setRulesOff(
    list: DeactivatedRule[]
  ): { ok: true; changed: string[]; skipped: number; findings: number; bySeverity: Record<Severity, number>; shared: number; partial: number; kept: number } | { ok: false; error: string } {
    const fresh: { key: string; rule: DeactivatedRule }[] = []
    const seen = new Set<string>()
    let skipped = 0
    for (const r of list) {
      const key = ruleKey(r.kind, r.name)
      if (seen.has(key)) continue
      seen.add(key)
      if (this.rulesOff.has(key)) skipped++
      else fresh.push({ key, rule: { name: r.name, kind: r.kind, createdAt: r.createdAt } })
    }
    if (this.rulesOff.size + fresh.length > MAX_RULES_OFF) {
      return { ok: false, error: `This scan hides the matches of ${plural(this.rulesOff.size, 'rule')} and would hide those of ${fresh.length} more: a scan hides the matches of at most ${MAX_RULES_OFF} rules. Show the matches of some first.` }
    }
    const bySeverity = noSeverity()
    let findings = 0
    let shared = 0
    let partial = 0
    let kept = 0
    if (fresh.length > 0) {
      // Each finding is looked at once, however many of the rules matched it: hidden before or not, and after.
      const before = new Map<number, boolean>()
      for (const { key, rule } of fresh) {
        this.rulesOff.set(key, rule)
        const i = this.ruleIndex.get(key)
        if (i === undefined) continue
        const r = this.rules[i]
        r.off = rule.createdAt
        for (const s of r.hits) {
          const e = this.entries[s]
          if (!before.has(s)) before.set(s, hiddenNow(e))
          e.off++
        }
      }
      for (const [s, was] of before) {
        const e = this.entries[s]
        if (!e.whole) partial++
        else if (!ruleHidden(e)) shared++
        else if (this.marks.size > 0 && this.marks.has(e.key)) kept++
        else if (!was) {
          findings++
          bySeverity[e.row.severity]++
        }
      }
      this.touch()
    }
    return { ok: true, changed: fresh.map((f) => f.key), skipped, findings, bySeverity, shared, partial, kept }
  }

  /** Activates deactivated rules again (by key); keys that are not deactivated are passed over. Says how many findings are listed again. */
  setRulesOn(keys: Iterable<string>): { changed: string[]; findings: number; bySeverity: Record<Severity, number> } {
    const changed: string[] = []
    const before = new Map<number, boolean>()
    for (const key of keys) {
      if (!this.rulesOff.delete(key)) continue
      changed.push(key)
      const i = this.ruleIndex.get(key)
      if (i === undefined) continue
      const r = this.rules[i]
      delete r.off
      for (const s of r.hits) {
        const e = this.entries[s]
        if (!before.has(s)) before.set(s, hiddenNow(e))
        e.off--
      }
    }
    const bySeverity = noSeverity()
    let findings = 0
    for (const [s, was] of before) {
      const e = this.entries[s]
      if (was && !hiddenNow(e) && !(this.marks.size > 0 && this.marks.has(e.key))) {
        findings++
        bySeverity[e.row.severity]++
      }
    }
    if (changed.length > 0) this.touch()
    return { changed, findings, bySeverity }
  }

  private ruleInfo(key: string, d: DeactivatedRule): DeactivatedRuleInfo {
    const i = this.ruleIndex.get(key)
    const r = i === undefined ? undefined : this.rules[i]
    let hides = 0
    const bySeverity = noSeverity()
    for (const s of r?.hits ?? []) {
      const e = this.entries[s]
      if (!this.hiddenByRuleNow(e)) continue
      hides++
      bySeverity[e.row.severity]++
    }
    return { key, name: d.name, kind: d.kind, createdAt: d.createdAt, findings: r?.hits.length ?? 0, hides, bySeverity }
  }

  /** Every rule of the finding is deactivated and it is not relevant: the rules leave it out of the list (a filter may too). */
  private hiddenByRuleNow(e: Entry): boolean {
    return ruleHidden(e) && !(this.marks.size > 0 && this.marks.has(e.key))
  }

  private stats() {
    const key = `${this.revision}:${this.entries.length}`
    if (this.statsKey !== key) {
      let hidden = 0
      let kept = 0
      let noted = 0
      let notedOnly = 0
      if (this.filters.length > 0 || this.rulesOff.size > 0 || this.noted.size > 0) {
        for (const e of this.entries) {
          const marked = this.marks.size > 0 && this.marks.has(e.key)
          if (this.noted.size > 0 && this.noted.has(e.key)) {
            noted++
            if (!marked) notedOnly++
          }
          if (!hiddenNow(e)) continue
          if (marked) kept++
          else hidden++
        }
      }
      this.statsValue = { hidden, kept, noted, notedOnly }
      this.statsKey = key
    }
    return this.statsValue
  }

  state(): {
    rev: number
    filters: ExclusionFilterInfo[]
    rules: DeactivatedRuleInfo[]
    relevant: number
    hidden: number
    keptVisible: number
    unmatched: number
    noted: number
    notedOnly: number
  } {
    const { hidden, kept, noted, notedOnly } = this.stats()
    return {
      rev: this.revision,
      filters: this.filters.map((f) => this.info(f)),
      rules: [...this.rulesOff].map(([key, d]) => this.ruleInfo(key, d)),
      relevant: this.present.size,
      hidden,
      keptVisible: kept,
      unmatched: Math.max(0, this.marks.size - this.present.size),
      noted,
      notedOnly
    }
  }
}
