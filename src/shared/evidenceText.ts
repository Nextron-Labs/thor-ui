/**
 * Text from the evidence (file names, paths, log lines, matched strings) can hold characters that are invisible on screen or that change
 * the order in which the text after them is shown. The classic case is a right-to-left override in a file name: `invoice` + RLO +
 * `fdp.exe` is shown as "invoiceexe.pdf". Wherever such text is shown, searched or exported, these characters are replaced by a visible
 * mark (⟨RLO⟩, ⟨NUL⟩, ⟨ZWSP⟩, or ⟨U+XXXX⟩ where there is no common short name), so that what an analyst reads is what is in the evidence,
 * and what they read can be searched for and selected.
 *
 * The code points are written as numbers on purpose: a source file must not contain these characters itself.
 */

export type HiddenKind = 'direction' | 'invisible' | 'control'

interface HiddenChar {
  /** What is shown in place of the character, without the brackets. */
  short: string
  name: string
  kind: HiddenKind
}

const C0 = ['NUL', 'SOH', 'STX', 'ETX', 'EOT', 'ENQ', 'ACK', 'BEL', 'BS', 'TAB', 'LF', 'VT', 'FF', 'CR', 'SO', 'SI', 'DLE', 'DC1', 'DC2', 'DC3', 'DC4', 'NAK', 'SYN', 'ETB', 'CAN', 'EM', 'SUB', 'ESC', 'FS', 'GS', 'RS', 'US']
const C0_NAMES: Record<string, string> = { NUL: 'Null', TAB: 'Tab', LF: 'Line feed', CR: 'Carriage return', ESC: 'Escape', BEL: 'Bell', BS: 'Backspace', VT: 'Vertical tab', FF: 'Form feed' }

const NAMED: [number, string, string, HiddenKind][] = [
  [0x7f, 'DEL', 'Delete', 'control'],
  [0xad, 'SHY', 'Soft hyphen', 'invisible'],
  [0x34f, 'CGJ', 'Combining grapheme joiner', 'invisible'],
  [0x61c, 'ALM', 'Arabic letter mark', 'direction'],
  [0x115f, 'U+115F', 'Hangul choseong filler', 'invisible'],
  [0x1160, 'U+1160', 'Hangul jungseong filler', 'invisible'],
  [0x180e, 'MVS', 'Mongolian vowel separator', 'invisible'],
  [0x200b, 'ZWSP', 'Zero width space', 'invisible'],
  [0x200c, 'ZWNJ', 'Zero width non-joiner', 'invisible'],
  [0x200d, 'ZWJ', 'Zero width joiner', 'invisible'],
  [0x200e, 'LRM', 'Left-to-right mark', 'direction'],
  [0x200f, 'RLM', 'Right-to-left mark', 'direction'],
  [0x2028, 'LSEP', 'Line separator', 'control'],
  [0x2029, 'PSEP', 'Paragraph separator', 'control'],
  [0x202a, 'LRE', 'Left-to-right embedding', 'direction'],
  [0x202b, 'RLE', 'Right-to-left embedding', 'direction'],
  [0x202c, 'PDF', 'Pop directional formatting', 'direction'],
  [0x202d, 'LRO', 'Left-to-right override', 'direction'],
  [0x202e, 'RLO', 'Right-to-left override', 'direction'],
  [0x2060, 'WJ', 'Word joiner', 'invisible'],
  [0x2061, 'U+2061', 'Function application', 'invisible'],
  [0x2062, 'U+2062', 'Invisible times', 'invisible'],
  [0x2063, 'U+2063', 'Invisible separator', 'invisible'],
  [0x2064, 'U+2064', 'Invisible plus', 'invisible'],
  [0x2066, 'LRI', 'Left-to-right isolate', 'direction'],
  [0x2067, 'RLI', 'Right-to-left isolate', 'direction'],
  [0x2068, 'FSI', 'First strong isolate', 'direction'],
  [0x2069, 'PDI', 'Pop directional isolate', 'direction'],
  [0x3164, 'U+3164', 'Hangul filler', 'invisible'],
  [0xfeff, 'BOM', 'Byte order mark (zero width no-break space)', 'invisible'],
  [0xffa0, 'U+FFA0', 'Halfwidth Hangul filler', 'invisible'],
  [0xfff9, 'U+FFF9', 'Interlinear annotation anchor', 'invisible'],
  [0xfffa, 'U+FFFA', 'Interlinear annotation separator', 'invisible'],
  [0xfffb, 'U+FFFB', 'Interlinear annotation terminator', 'invisible']
]
const TABLE = new Map<number, HiddenChar>()
C0.forEach((short, cp) => TABLE.set(cp, { short, name: C0_NAMES[short] ?? 'Control character', kind: 'control' }))
for (const [cp, short, name, kind] of NAMED) TABLE.set(cp, { short, name, kind })

const hex = (cp: number) => cp.toString(16).toUpperCase().padStart(4, '0')

/** The hidden character at a code point, or undefined for an ordinary one. */
export function hiddenChar(cp: number): HiddenChar | undefined {
  const known = TABLE.get(cp)
  if (known) return known
  // C1 controls, and the tag characters (invisible letters that can spell out text no one sees).
  if (cp >= 0x80 && cp <= 0x9f) return { short: `U+${hex(cp)}`, name: 'Control character', kind: 'control' }
  if (cp >= 0xe0000 && cp <= 0xe007f) return { short: `U+${hex(cp)}`, name: 'Tag character', kind: 'invisible' }
  return undefined
}

/** Quick test before any work: every hidden character is in one of these ranges. */
const QUICK = new RegExp(
  '[' +
    [
      [0x00, 0x1f],
      [0x7f, 0x9f],
      [0xad, 0xad],
      [0x34f, 0x34f],
      [0x61c, 0x61c],
      [0x115f, 0x1160],
      [0x180e, 0x180e],
      [0x200b, 0x200f],
      [0x2028, 0x202e],
      [0x2060, 0x2069],
      [0x3164, 0x3164],
      [0xfeff, 0xfeff],
      [0xffa0, 0xffa0],
      [0xfff9, 0xfffb]
    ]
      .map(([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`)
      .join('') +
    '\\u{e0000}-\\u{e007f}]',
  'u'
)

const OPEN = String.fromCharCode(0x27e8)
const CLOSE = String.fromCharCode(0x27e9)
/** How a hidden character is shown: ⟨RLO⟩. */
export const markOf = (h: HiddenChar): string => `${OPEN}${h.short}${CLOSE}`

/** What a hidden character is, for a tooltip: "U+202E Right-to-left override: changes the order in which the text after it is shown". */
export function describeHidden(cp: number): string {
  const h = hiddenChar(cp)
  if (!h) return ''
  const effect = h.kind === 'direction' ? 'changes the order in which the text around it is shown' : h.kind === 'control' ? 'a control character, not shown on screen' : 'not shown on screen'
  return `U+${hex(cp)} ${h.name}: ${effect}. It is in the evidence; shown here as ${markOf(h)}.`
}

export interface EvidenceOptions {
  /** Keep line breaks and tabs as they are (excerpts and log lines shown on several lines). A CR before a LF is part of the line break. */
  keepLayout?: boolean
}

export type EvidencePart = { text: string } | { hidden: number; mark: string }

/** Whether a text has any character that is shown as a mark. */
export function hasHidden(s: string, opts: EvidenceOptions = {}): boolean {
  if (!s || !QUICK.test(s)) return false
  if (!opts.keepLayout) return true
  return evidenceParts(s, opts).some((p) => 'hidden' in p)
}

/** Whether a text has a character that changes the reading direction: the one that disguises a name. */
export function hasDirectionChange(s: string): boolean {
  if (!s || !QUICK.test(s)) return false
  for (const ch of s) if (hiddenChar(ch.codePointAt(0)!)?.kind === 'direction') return true
  return false
}

/** The text in pieces: ordinary text, and each hidden character on its own, for a page that draws the marks apart. */
export function evidenceParts(s: string, opts: EvidenceOptions = {}): EvidencePart[] {
  if (!s) return []
  if (!QUICK.test(s)) return [{ text: s }]
  const parts: EvidencePart[] = []
  let run = ''
  const chars = [...s]
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    const cp = ch.codePointAt(0)!
    if (opts.keepLayout && (cp === 0x0a || cp === 0x09 || (cp === 0x0d && chars[i + 1] === '\n'))) {
      if (cp !== 0x0d) run += ch
      continue
    }
    const h = hiddenChar(cp)
    if (!h) {
      run += ch
      continue
    }
    if (run) parts.push({ text: run })
    run = ''
    parts.push({ hidden: cp, mark: markOf(h) })
  }
  if (run) parts.push({ text: run })
  return parts
}

/** The text with every hidden character replaced by its mark: for tooltips, plain-text views, the handover and the search index. */
export function visibleText(s: string, opts: EvidenceOptions = {}): string {
  if (!s || !QUICK.test(s)) return s ?? ''
  return evidenceParts(s, opts)
    .map((p) => ('text' in p ? p.text : p.mark))
    .join('')
}

/**
 * JSON text (a raw THOR record) with the hidden characters written as JSON escapes (\u202e), so the record reads in the order it is
 * stored and stays valid JSON. Line breaks and tabs between the values are kept.
 */
export function visibleJson(s: string): string {
  if (!s || !QUICK.test(s)) return s ?? ''
  let out = ''
  for (const ch of s) {
    const cp = ch.codePointAt(0)!
    if (cp === 0x0a || cp === 0x09 || cp === 0x0d || !hiddenChar(cp)) out += ch
    else for (let k = 0; k < ch.length; k++) out += '\\u' + ch.charCodeAt(k).toString(16).padStart(4, '0')
  }
  return out
}

/**
 * What to say when the name or path of an object holds hidden characters, or undefined when none does. A character that changes the
 * reading direction is the one that disguises a file name, so it is named first.
 */
export function hiddenObjectNote(texts: (string | undefined)[]): string | undefined {
  const present = texts.filter((t): t is string => !!t)
  if (!present.some((t) => hasHidden(t))) return undefined
  return present.some(hasDirectionChange)
    ? `The name or path holds characters that change the reading direction (such as ${OPEN}RLO${CLOSE}): without them shown, the name would read differently. They are shown as marks.`
    : `The name or path holds characters that are not visible on screen (such as ${OPEN}ZWSP${CLOSE} or ${OPEN}NUL${CLOSE}). They are shown as marks.`
}
