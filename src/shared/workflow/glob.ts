/**
 * Name patterns for Find files and Find folders: * (any characters but a separator), ? (one), [abc], [a-z] and [!abc], {dd,E01} (one of
 * the alternatives), and ** (any number of directories) in a pattern that contains "/". A pattern without "/" is matched against the name
 * alone, one with "/" against the path below the directory searched, written with "/" on every platform. Letter case is ignored on Windows
 * and macOS, whose file systems usually do so too.
 *
 * Patterns are compiled when the workflow is checked, so that one that cannot work ([z-a]) is said there, not when the run is under way
 * (audit L-37). They are matched without regular expressions: a regular expression for "**********b" took 15.7 s on a 200-character name,
 * on the main process. Matching here takes at most (length of the name) × (length of the pattern) steps, whatever the pattern.
 */

export class GlobError extends Error {}

type Token =
  | { t: 'char'; c: string }
  /** ? */
  | { t: 'one' }
  | { t: 'class'; ranges: [string, string][]; negate: boolean }
  /** * : any characters but "/". */
  | { t: 'star' }
  /** ** not followed by "/": any characters. */
  | { t: 'any' }
  /** **\/ : nothing, or any path that ends in "/". */
  | { t: 'dirs' }

/** At most this many patterns from the alternatives of one pattern ({a,b}{c,d} gives four). */
const MAX_ALTERNATIVES = 64

/** {a,b} alternatives, written out. Braces without a comma are taken as they are; braces in braces are refused. */
function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf('{')
  if (open < 0) return [pattern]
  const close = pattern.indexOf('}', open + 1)
  if (close < 0) return [pattern]
  const body = pattern.slice(open + 1, close)
  if (body.includes('{')) throw new GlobError(`“${pattern}”: braces {…} cannot be inside braces.`)
  if (!body.includes(',')) {
    // {x} stands for itself; the rest of the pattern may still have alternatives.
    return expandBraces(pattern.slice(close + 1)).map((rest) => pattern.slice(0, close + 1) + rest)
  }
  const out: string[] = []
  for (const alt of body.split(',')) {
    for (const rest of expandBraces(pattern.slice(close + 1))) {
      out.push(pattern.slice(0, open) + alt + rest)
      if (out.length > MAX_ALTERNATIVES) throw new GlobError(`“${pattern}” stands for more than ${MAX_ALTERNATIVES} patterns. Use fewer alternatives in {…}.`)
    }
  }
  return out
}

function tokenize(pattern: string, original: string): Token[] {
  const p = Array.from(pattern)
  const out: Token[] = []
  const push = (t: Token) => {
    // Stars next to each other are one: "**********b" is "*b".
    const last = out[out.length - 1]
    if (last && (t.t === 'star' || t.t === 'any') && (last.t === 'star' || last.t === 'any')) {
      if (t.t === 'any') out[out.length - 1] = t
      return
    }
    out.push(t)
  }
  for (let i = 0; i < p.length; i++) {
    const c = p[i]
    if (c === '*') {
      if (p[i + 1] === '*') {
        let j = i + 1
        while (p[j + 1] === '*') j++
        if (p[j + 1] === '/') {
          push({ t: 'dirs' })
          i = j + 1
        } else {
          push({ t: 'any' })
          i = j
        }
      } else push({ t: 'star' })
    } else if (c === '?') push({ t: 'one' })
    else if (c === '[') {
      let start = i + 1
      const negate = p[start] === '!' || p[start] === '^'
      if (negate) start++
      // The first character of the set may be "]".
      let close = -1
      for (let j = start + 1; j < p.length; j++) {
        if (p[j] === ']') {
          close = j
          break
        }
      }
      if (close < 0) {
        push({ t: 'char', c })
        continue
      }
      const body = p.slice(start, close)
      const ranges: [string, string][] = []
      for (let j = 0; j < body.length; j++) {
        if (body[j + 1] === '-' && j + 2 < body.length) {
          const [a, b] = [body[j], body[j + 2]]
          if (a.codePointAt(0)! > b.codePointAt(0)!) throw new GlobError(`“${original}”: the range ${a}-${b} in […] runs backwards. Write ${b}-${a}.`)
          ranges.push([a, b])
          j += 2
        } else ranges.push([body[j], body[j]])
      }
      push({ t: 'class', ranges, negate })
      i = close
    } else push({ t: 'char', c })
  }
  return out
}

const inRanges = (c: string, ranges: [string, string][]) => {
  const n = c.codePointAt(0)!
  return ranges.some(([a, b]) => n >= a.codePointAt(0)! && n <= b.codePointAt(0)!)
}

function fits(t: Token, c: string, fold: boolean): boolean {
  switch (t.t) {
    case 'char':
      return t.c === c || (fold && t.c.toLowerCase() === c.toLowerCase())
    case 'one':
      return c !== '/'
    case 'class': {
      if (c === '/') return false
      const hit = inRanges(c, t.ranges) || (fold && (inRanges(c.toLowerCase(), t.ranges) || inRanges(c.toUpperCase(), t.ranges)))
      return hit !== t.negate
    }
    default:
      return false
  }
}

/**
 * Whether the tokens match the whole text. row[j]: the first j tokens match the text read so far; seen[j]: they matched some shorter part of
 * it (for **\/, which can swallow any path that ends in "/"). One pass over the text, one over the tokens per character.
 */
function matchTokens(tokens: Token[], text: string, fold: boolean): boolean {
  const m = tokens.length
  let row = new Uint8Array(m + 1)
  const seen = new Uint8Array(m + 1)
  const empty = (j: number) => tokens[j].t === 'star' || tokens[j].t === 'any' || tokens[j].t === 'dirs'
  row[0] = 1
  for (let j = 0; j < m; j++) row[j + 1] = row[j] && empty(j) ? 1 : 0
  for (const c of text) {
    for (let j = 0; j <= m; j++) seen[j] |= row[j]
    const next = new Uint8Array(m + 1)
    for (let j = 0; j < m; j++) {
      const t = tokens[j]
      let hit = 0
      if (t.t === 'star') hit = next[j] || (row[j + 1] && c !== '/') ? 1 : 0
      else if (t.t === 'any') hit = next[j] || row[j + 1] ? 1 : 0
      else if (t.t === 'dirs') hit = next[j] || (c === '/' && (seen[j] || row[j])) ? 1 : 0
      else hit = row[j] && fits(t, c, fold) ? 1 : 0
      next[j + 1] = hit
    }
    row = next
  }
  return row[m] === 1
}

export interface CompiledGlob {
  test(text: string): boolean
}

/** Compiles one pattern; throws a GlobError that says what is wrong with it. */
export function compileGlob(pattern: string, ignoreCase: boolean): CompiledGlob {
  const alternatives = expandBraces(pattern).map((p) => tokenize(p, pattern))
  return { test: (text) => alternatives.some((t) => matchTokens(t, text, ignoreCase)) }
}

/** What is wrong with a pattern, or undefined (for the checks of a workflow). */
export function globProblem(pattern: string): string | undefined {
  try {
    compileGlob(pattern, false)
  } catch (e: any) {
    return e?.message ?? String(e)
  }
}

export const ignoresCase = (platform: string) => platform === 'win32' || platform === 'darwin'

export interface GlobMatcher {
  /** `rel` is the path below the directory searched, with "/" separators; `name` its last part. */
  test(rel: string, name: string): boolean
}

export function matcher(patterns: string[], platform: string): GlobMatcher {
  const compiled = patterns
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => ({ withPath: p.includes('/') || p.includes('\\'), glob: compileGlob(p.replace(/\\/g, '/'), ignoresCase(platform)) }))
  return { test: (rel, name) => compiled.some((c) => c.glob.test(c.withPath ? rel : name)) }
}

/** Patterns as typed: one per line, or separated by commas or semicolons; a comma inside {…} separates alternatives, not patterns. */
export function splitPatterns(text: string): string[] {
  const out: string[] = []
  let cur = ''
  let depth = 0
  for (const c of text) {
    if (c === '{') depth++
    else if (c === '}' && depth > 0) depth--
    if (c === '\n' || ((c === ',' || c === ';') && depth === 0)) {
      out.push(cur)
      cur = ''
      if (c === '\n') depth = 0
    } else cur += c
  }
  out.push(cur)
  return out.map((s) => s.trim()).filter(Boolean)
}
