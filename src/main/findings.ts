import type { FindingPage, FindingQuery, FindingRow, FindingSort, Severity } from '../shared/types'

interface Entry {
  row: FindingRow
  search: string
  /** Position of the record in the THOR JSON log, so details can be read on demand. */
  offset: number
  length: number
}

const SEV_RANK: Record<Severity, number> = { Alert: 0, Warning: 1, Notice: 2 }

/**
 * In-memory index of the findings of one run. Holds only lightweight rows and search text;
 * the full record is re-read from the log by offset when a finding is opened.
 * Append-only while a run is active, so `seq < upTo` is an exact historical snapshot.
 */
export class FindingStore {
  private entries: Entry[] = []
  private moduleSet = new Set<string>()
  private cache = new Map<string, number[]>()

  get size() {
    return this.entries.length
  }

  clear() {
    this.entries = []
    this.moduleSet.clear()
    this.cache.clear()
  }

  add(row: Omit<FindingRow, 'seq'>, search: string, offset: number, length: number): FindingRow {
    const full: FindingRow = { ...row, seq: this.entries.length }
    this.entries.push({ row: full, search, offset, length })
    if (row.module) this.moduleSet.add(row.module)
    return full
  }

  row(seq: number): FindingRow | undefined {
    return this.entries[seq]?.row
  }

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
        return (a, b) => a.row.name.localeCompare(b.row.name, undefined, { sensitivity: 'base', numeric: true }) || (a.row.dir ?? '').localeCompare(b.row.dir ?? '')
      case 'reasons':
        return (a, b) => a.row.reasonCount - b.row.reasonCount
      case 'module':
        return (a, b) => a.row.module.localeCompare(b.row.module)
      default:
        // Default order: Alerts, then Warnings, then Notices; highest score first within a level.
        return (a, b) => SEV_RANK[a.row.severity] - SEV_RANK[b.row.severity] || score(b) - score(a)
    }
  }

  /** Sorted, filtered seq list for a query (cached; the snapshot makes the result deterministic). */
  private index(q: FindingQuery, upTo: number): number[] {
    const sort = q.sort ?? 'level'
    const dir = q.dir ?? 'asc'
    const terms = (q.search ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const sev = q.severity && q.severity !== 'all' ? q.severity : ''
    const key = [sev, q.module ?? '', terms.join(' '), sort, dir, upTo].join('\u0001')
    const hit = this.cache.get(key)
    if (hit) return hit
    const cmp = this.compare(sort)
    let list = this.entries.slice(0, upTo).filter((e) => (!sev || e.row.severity === sev) && (!q.module || e.row.module === q.module) && terms.every((t) => e.search.includes(t)))
    list = list.sort((a, b) => (dir === 'desc' ? -1 : 1) * cmp(a, b) || a.row.seq - b.row.seq)
    const out = list.map((e) => e.row.seq)
    if (this.cache.size >= 8) this.cache.delete(this.cache.keys().next().value as string)
    this.cache.set(key, out)
    return out
  }

  query(q: FindingQuery): FindingPage {
    const upTo = Math.min(q.upTo ?? this.entries.length, this.entries.length)
    const idx = this.index(q, upTo)
    return {
      rows: idx.slice(q.offset, q.offset + q.limit).map((s) => this.entries[s].row),
      filtered: idx.length,
      snapshotTotal: upTo,
      latest: this.entries.length,
      modules: this.modules()
    }
  }
}
