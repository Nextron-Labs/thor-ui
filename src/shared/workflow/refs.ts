import type { Template, WfValue } from './types'

/**
 * References to workflow values: {{ params.share }}, {{ item }}, {{ item.host }}, {{ steps.mount.dir }}, {{ run.id }}. The only operator
 * is a default for a value that may be missing, {{ steps.mount.device ?? "" }}: without one a missing value stops the step that needs
 * it instead of turning into an empty text. Every "{{" in a field starts a reference.
 */
export interface Ref {
  path: string[]
  fallback?: string
  /** Offsets in the template, for messages and for rewriting a renamed step. */
  start: number
  end: number
  raw: string
}

export type TemplatePart = { text: string } | { ref: Ref }

export interface ParsedTemplate {
  parts: TemplatePart[]
  refs: Ref[]
  errors: { start: number; message: string }[]
}

const SEGMENT = /^[A-Za-z_][A-Za-z0-9_-]*$/
const INNER = /^\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*(?:\?\?\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?\s*$/

const unquote = (lit: string) => lit.slice(1, -1).replace(/\\(.)/g, '$1')

export function parseTemplate(t: Template): ParsedTemplate {
  const parts: TemplatePart[] = []
  const refs: Ref[] = []
  const errors: ParsedTemplate['errors'] = []
  let pos = 0
  while (pos < t.length) {
    const open = t.indexOf('{{', pos)
    if (open < 0) break
    if (open > pos) parts.push({ text: t.slice(pos, open) })
    const close = t.indexOf('}}', open + 2)
    if (close < 0) {
      errors.push({ start: open, message: '“{{” is not closed with “}}”.' })
      parts.push({ text: t.slice(open) })
      pos = t.length
      break
    }
    const raw = t.slice(open, close + 2)
    const m = INNER.exec(t.slice(open + 2, close))
    const path = m?.[1].split('.') ?? []
    if (!m || path.some((s) => !SEGMENT.test(s))) {
      errors.push({ start: open, message: `${raw} is not a reference. Write it like {{ item.path }} or {{ steps.mount.dir }}.` })
      parts.push({ text: raw })
    } else {
      const ref: Ref = { path, start: open, end: close + 2, raw, ...(m[2] !== undefined ? { fallback: unquote(m[2]) } : {}) }
      refs.push(ref)
      parts.push({ ref })
    }
    pos = close + 2
  }
  if (pos < t.length) parts.push({ text: t.slice(pos) })
  return { parts, refs, errors }
}

export const refName = (r: Pick<Ref, 'path'>) => r.path.join('.')

/** The template is one reference and nothing else, so it can stand for a list (a collection, a list input). */
export function soleRef(t: Template): Ref | undefined {
  const p = parseTemplate(t.trim())
  return p.errors.length === 0 && p.parts.length === 1 && 'ref' in p.parts[0] ? p.parts[0].ref : undefined
}

export const hasRefs = (t: string | undefined) => !!t && t.includes('{{')

export type Lookup = (path: string[]) => WfValue | undefined

export interface Resolved<T> {
  value?: T
  /** References that have no value (and no default). */
  missing: Ref[]
  /** References whose value cannot stand where it is (a list in a text). */
  problems: string[]
}

const describe = (v: WfValue) => (Array.isArray(v) ? 'a list' : 'a record')

/** A template as text. Every reference has to be a text, or a default has to stand in for a missing one. */
export function resolveText(t: Template, lookup: Lookup): Resolved<string> {
  const p = parseTemplate(t)
  const missing: Ref[] = []
  const problems: string[] = p.errors.map((e) => e.message)
  let out = ''
  for (const part of p.parts) {
    if ('text' in part) {
      out += part.text
      continue
    }
    const v = lookup(part.ref.path)
    if (v === undefined) {
      if (part.ref.fallback !== undefined) out += part.ref.fallback
      else missing.push(part.ref)
    } else if (typeof v !== 'string') {
      problems.push(`${part.ref.raw} is ${describe(v)}, so it cannot be part of a text.`)
    } else out += v
  }
  return missing.length || problems.length ? { missing, problems } : { value: out, missing, problems }
}

/** A template that may stand for a list: a sole reference keeps its value as it is, anything else is text. */
export function resolveValue(t: Template, lookup: Lookup): Resolved<WfValue> {
  const ref = soleRef(t)
  if (!ref) return resolveText(t, lookup)
  const v = lookup(ref.path)
  if (v !== undefined) return { value: v, missing: [], problems: [] }
  if (ref.fallback !== undefined) return { value: ref.fallback, missing: [], problems: [] }
  return { missing: [ref], problems: [] }
}

/** Replaces steps.<from>. with steps.<to>. in every reference of a template (a step's key was changed). */
export function renameStepRefs(t: Template, from: string, to: string): Template {
  if (!hasRefs(t)) return t
  const p = parseTemplate(t)
  let out = ''
  let pos = 0
  for (const r of p.refs) {
    if (r.path[0] !== 'steps' || r.path[1] !== from) continue
    out += t.slice(pos, r.start) + r.raw.replace(new RegExp(`steps\\.${from.replace(/[-]/g, '\\-')}(?=[.\\s}?])`), `steps.${to}`)
    pos = r.end
  }
  return out + t.slice(pos)
}
