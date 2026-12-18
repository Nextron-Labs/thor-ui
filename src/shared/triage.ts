import { visibleText } from './evidenceText'

/**
 * What an exclusion filter is made of. Used by the main process (which applies the filters to the whole scan) and by the page (which
 * checks a selection before offering it as a filter), so both read a text the same way.
 */

/** A part shorter than this is found in far too many findings to be a decision about any of them. */
export const MIN_PART_CHARS = 3
/** The hashes of a file are looked in only by a part this long: a short one is found in half of all hashes by chance. */
export const MIN_HASH_CHARS = 8
export const MAX_FILTER_PARTS = 8
export const MAX_FILTER_CHARS = 1000
export const MAX_FILTERS = 200

const NBSP = new RegExp(String.fromCharCode(0xa0), 'g')
/**
 * Where a text breaks into parts that a finding must all contain: line breaks and tabs (a selection over the lines of a row, or over
 * several cells) and the "…" that a shortened path shows in its middle, which stands for text that was left out.
 */
const SEPARATORS = /[\r\n\t\u2028\u2029\u2026]+/

/**
 * What a text is reduced to before it is looked for or looked in. Hidden characters (control characters, zero-width characters and the
 * ones that change the reading direction) become the marks the page shows in their place (⟨RLO⟩, see shared/evidenceText.ts), so what a
 * person selects on the page or types is found in the finding it was taken from, and a no-break space is a space. Applied to one value
 * at a time: a line break between two values is not part of either.
 */
export const foldText = (s: string): string => visibleText(s).replace(NBSP, ' ')

/** The words of a search, each folded and in lower case. Any white space separates words. */
export const searchTerms = (q: string): string[] =>
  String(q ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => foldText(t).toLowerCase())

/** The parts a text breaks into (see SEPARATORS), each folded and trimmed, empty ones left out. Short ones are still there. */
export const filterPieces = (raw: string): string[] =>
  String(raw ?? '')
    .split(SEPARATORS)
    .map((p) => foldText(p).trim())
    .filter(Boolean)

export type FilterText = { ok: true; text: string; parts: string[] } | { ok: false; error: string }

/**
 * Reads the text of a filter: a selection from the page or something typed. The result is what is applied, so what the person sees in
 * the list of filters is what hides findings. Case is kept for display; matching ignores it.
 */
export function parseFilterText(raw: string): FilterText {
  const pieces = filterPieces(raw)
  const usable = pieces.filter((p) => p.length >= MIN_PART_CHARS)
  if (usable.length === 0) return { ok: false, error: pieces.length > 0 ? `Use at least ${MIN_PART_CHARS} characters.` : 'There is no text to filter out.' }
  const seen = new Set<string>()
  const parts: string[] = []
  for (const p of usable) {
    const k = p.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    parts.push(p)
  }
  const text = parts.join('\n')
  if (parts.length > MAX_FILTER_PARTS || text.length > MAX_FILTER_CHARS) {
    return { ok: false, error: `That is too much text for a filter (at most ${MAX_FILTER_PARTS} lines and ${MAX_FILTER_CHARS.toLocaleString()} characters). Select less.` }
  }
  return { ok: true, text, parts }
}

/** The parts of a saved filter, lower case, ready to be looked for in a finding's search text. */
export const lowerParts = (text: string): string[] => text.split('\n').filter(Boolean).map((p) => p.toLowerCase())

/** Two filters are the same when they ask for the same parts, whatever their case or order. */
export const filterKey = (text: string): string => lowerParts(text).sort().join('\n')

/** A part is in a finding when its search text has it, or, for a part long enough to be a hash or the start of one, the hashes of its file. */
export const containsPart = (search: string, hashes: string, part: string): boolean => search.includes(part) || (part.length >= MIN_HASH_CHARS && hashes.includes(part))

/** A finding is hidden by a filter when it contains every part. Texts are lower case. */
export const containsAll = (search: string, hashes: string, parts: readonly string[]): boolean => {
  for (const p of parts) if (!containsPart(search, hashes, p)) return false
  return true
}

/** The text of a filter on one line, for messages and tooltips. */
export const filterLabel = (text: string): string => text.split('\n').join(' + ')

/** "a filter that hides findings" / "3 filters that hide findings", for what says why a relevant finding is still in the list. */
export const hidingFilters = (n: number): string => (n === 1 ? 'a filter that hides findings' : `${n.toLocaleString()} filters that hide findings`)
