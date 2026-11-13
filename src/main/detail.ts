import fs from 'node:fs'
import { foldText, searchTerms } from '../shared/triage'
import type { FindingDetail, FindingIssue, FindingRow, ReasonItem, ReasonMatch, ReasonsPage, RelatedObject } from '../shared/types'

const MAX_MATCH_CHARS = 400
const MAX_MATCHES_PER_REASON = 5

/** Read one record from the THOR log by byte offset (the log is the source of truth; nothing is cached on disk). */
export async function readRecordText(file: string, offset: number, length: number): Promise<string> {
  const fh = await fs.promises.open(file, 'r')
  try {
    const buf = Buffer.allocUnsafe(length)
    const { bytesRead } = await fh.read(buf, 0, length, offset)
    return buf.subarray(0, bytesRead).toString('utf8')
  } finally {
    await fh.close()
  }
}

/** The text read at a finding's place in the log is not the record the finding was made from. */
export class RecordMismatch extends Error {}

/** Small LRU so paging through the reasons of one large finding does not re-read and re-parse it each time. */
export class RecordCache {
  private map = new Map<string, { text: string; obj: any }>()
  constructor(private max = 3) {}

  /** `verify` checks the text read before it is used or kept (see RunManager.record). */
  async load(key: string, file: string, offset: number, length: number, verify?: (text: string) => boolean): Promise<{ text: string; obj: any }> {
    const hit = this.map.get(key)
    if (hit) {
      this.map.delete(key)
      this.map.set(key, hit)
      return hit
    }
    const text = await readRecordText(file, offset, length)
    if (verify && !verify(text)) throw new RecordMismatch('The record is not the one that was read before.')
    const value = { text, obj: JSON.parse(text) }
    this.map.set(key, value)
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string)
    return value
  }

  clear() {
    this.map.clear()
  }
}

const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const asString = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

export function buildDetail(obj: any, row: FindingRow, rawBytes: number): FindingDetail {
  const { type: _t, meta, message: _m, score: _s, subject, reasons: _r, reason_count: _rc, context, issues, ...rest } = asRecord(obj)
  const related: RelatedObject[] = (Array.isArray(context) ? context : []).map((c: any) => ({
    type: asString(c?.object?.type),
    path: asString(c?.object?.path),
    exists: asString(c?.object?.exists),
    relations: (Array.isArray(c?.relations) ? c.relations : []).map((r: any) => [r?.relation_type, r?.relation_name].filter(Boolean).join(' ')).filter(Boolean)
  }))
  const findingIssues: FindingIssue[] = (Array.isArray(issues) ? issues : []).map((i: any) =>
    typeof i === 'string' ? { description: i } : { affected: asString(i?.affected), category: asString(i?.category), description: asString(i?.description) }
  )
  return { row, subject: asRecord(subject), meta: asRecord(meta), related, issues: findingIssues, extra: rest, rawBytes }
}

function clip(s: string, n: number) {
  return s.length > n ? s.slice(0, n) + '…' : s
}

/** The panel bounds match previews; a handover uses Infinity to show all recorded evidence. */
export function buildReason(r: any, index: number, limits = { matches: MAX_MATCHES_PER_REASON, matchChars: MAX_MATCH_CHARS }): ReasonItem {
  const sig = asRecord(r?.signature)
  const matched: any[] = Array.isArray(r?.matched) ? r.matched : []
  const refs = Array.isArray(sig.reference) ? sig.reference : typeof sig.reference === 'string' ? [sig.reference] : []
  const items: ReasonMatch[] = matched.slice(0, limits.matches).map((m) => ({
    field: asString(m?.field),
    offset: typeof m?.offset === 'number' ? m.offset : undefined,
    data: clip(typeof m?.data?.data === 'string' ? m.data.data : '', limits.matchChars),
    encoding: asString(m?.data?.encoding)
  }))
  return {
    index,
    summary: asString(r?.summary) ?? '',
    kind: asString(sig.kind),
    score: typeof sig.score === 'number' ? sig.score : undefined,
    ruleName: asString(sig.rule_name),
    description: asString(sig.description),
    author: asString(sig.author),
    date: asString(sig.date),
    tags: (Array.isArray(sig.tags) ? sig.tags : []).filter((t): t is string => typeof t === 'string'),
    references: refs.filter((t: unknown): t is string => typeof t === 'string'),
    matched: items,
    matchedTotal: matched.length
  }
}

/** Search and page through the reasons of one finding. Every reason is preserved; only the view is windowed. */
export function buildReasons(obj: any, q: { search?: string; offset: number; limit: number }): ReasonsPage {
  const reasons: any[] = Array.isArray(obj?.reasons) ? obj.reasons : []
  const terms = searchTerms(q.search ?? '')
  let idx: number[]
  if (terms.length === 0) {
    idx = reasons.map((_, i) => i)
  } else {
    idx = []
    reasons.forEach((r, i) => {
      const sig = asRecord(r?.signature)
      const hay = [
        r?.summary,
        sig.rule_name,
        sig.kind,
        sig.description,
        sig.author,
        ...(Array.isArray(sig.tags) ? sig.tags : []),
        ...(Array.isArray(sig.reference) ? sig.reference : []),
        ...(Array.isArray(r?.matched) ? r.matched.map((m: any) => [m?.field, typeof m?.data?.data === 'string' ? m.data.data.slice(0, 600) : ''].join(' ')) : [])
      ]
        .filter((x) => typeof x === 'string')
        .map(foldText)
        .join('\n')
        .toLowerCase()
      if (terms.every((t) => hay.includes(t))) idx.push(i)
    })
  }
  return { items: idx.slice(q.offset, q.offset + q.limit).map((i) => buildReason(reasons[i], i)), filtered: idx.length, total: reasons.length }
}
