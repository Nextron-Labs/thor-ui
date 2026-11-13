import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { evidenceParts, visibleText, type EvidencePart } from '../../shared/evidenceText'
import { middleCut } from '../../shared/format'
import { renderParts } from './EvidenceText'

/** One character as a person sees it (a grapheme), or one hidden character, drawn as its mark. */
type Token = { text: string } | { hidden: number; mark: string }

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
function tokensOf(value: string): Token[] {
  const out: Token[] = []
  for (const p of evidenceParts(value)) {
    if ('text' in p) for (const g of graphemes.segment(p.text)) out.push({ text: g.segment })
    else out.push(p)
  }
  return out
}
const isSeparator = (t: Token | undefined) => !!t && 'text' in t && (t.text === '/' || t.text === '\\')

/** Adjacent characters joined again, so a shortened path is a few text nodes, not one per character. */
function partsOf(tokens: Token[]): EvidencePart[] {
  const out: EvidencePart[] = []
  for (const t of tokens) {
    const last = out[out.length - 1]
    if ('text' in t && last && 'text' in last) last.text += t.text
    else out.push('text' in t ? { text: t.text } : t)
  }
  return out
}

/** The marks of hidden characters have a little padding and margin (.hidch). */
const MARK_PAD = 6
let ctx: CanvasRenderingContext2D | null | undefined
const widths = new Map<string, Map<string, number>>()
/**
 * The width of a piece of text in the element's font, as drawn. Measured, not assumed: a character that the font does not have (Cyrillic,
 * CJK) is drawn by another font, often wider, and the canvas falls back the same way the page does.
 */
function measure(font: string, text: string): number {
  let perFont = widths.get(font)
  if (!perFont) widths.set(font, (perFont = new Map()))
  let w = perFont.get(text)
  if (w === undefined) {
    if (ctx === undefined) ctx = document.createElement('canvas').getContext('2d')
    if (ctx) {
      ctx.font = font
      w = ctx.measureText(text).width
    }
    if (!w || !Number.isFinite(w)) w = 7.2 * text.length
    perFont.set(text, w)
  }
  return w
}

/** How many of the tokens can be kept (with a "…" in the middle) within `avail` pixels. */
function fit(tokens: Token[], avail: number, font: string): number {
  const w = tokens.map((t) => ('text' in t ? measure(font, t.text) : measure(font, t.mark) + MARK_PAD))
  const prefix = [0]
  for (const x of w) prefix.push(prefix[prefix.length - 1] + x)
  const total = prefix[tokens.length]
  if (total <= avail) return tokens.length
  const ellipsis = measure(font, '…')
  const widthAt = (k: number) => {
    const cut = middleCut(tokens.length, k, (i) => isSeparator(tokens[i]))
    return cut ? prefix[cut.head] + ellipsis + (total - prefix[cut.tailStart]) : total
  }
  let lo = 1
  let hi = tokens.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (widthAt(mid) <= avail) lo = mid
    else hi = mid - 1
  }
  return lo
}

/**
 * A path shortened in the middle to fit the space it is given. The whole value is in the title tooltip, and wherever it matters a
 * copyable full value is shown elsewhere. Hidden characters in the path are drawn as marks (⟨RLO⟩), and the path is isolated left to
 * right, so it reads in the order it is stored (see shared/evidenceText.ts).
 */
export function PathText({ value, className = '', maxChars }: { value: string; className?: string; maxChars?: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [room, setRoom] = useState<{ width: number; font: string } | null>(null)
  const [fontsReady, setFontsReady] = useState(0)
  const tokens = useMemo(() => tokensOf(value ?? ''), [value])
  useLayoutEffect(() => {
    const el = ref.current
    // With a fixed budget (inline contexts that size to their content) there is nothing to measure.
    if (!el || maxChars) return
    const update = () => {
      if (el.clientWidth === 0) return
      const next = { width: el.clientWidth, font: getComputedStyle(el).font }
      setRoom((r) => (r && r.width === next.width && r.font === next.font ? r : next))
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    // Measure again once the web fonts are ready (their metrics differ from the fallback's).
    void document.fonts?.ready.then(() => {
      widths.clear()
      setFontsReady((n) => n + 1)
    })
    return () => ro.disconnect()
  }, [value, maxChars])
  const estimate = useMemo(() => (maxChars ? maxChars : room ? fit(tokens, room.width, room.font) : tokens.length), [tokens, room, maxChars, fontsReady])
  /**
   * The measured estimate, checked against what was drawn: where the page draws a character with a font the canvas does not use (a
   * system without a font for the script draws boxes), the text can still be wider than its space. Then it is shortened further, before
   * it is painted, until it fits.
   */
  const fitKey = `${value}\u0000${room?.width}\u0000${room?.font}\u0000${fontsReady}`
  const [narrower, setNarrower] = useState<{ key: string; keep: number } | null>(null)
  const keep = narrower && narrower.key === fitKey ? Math.min(narrower.keep, estimate) : estimate
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || maxChars || !room || keep <= 1) return
    if (el.scrollWidth > el.clientWidth + 1) setNarrower({ key: fitKey, keep: Math.max(1, Math.min(keep - 1, Math.floor((keep * el.clientWidth) / el.scrollWidth))) })
  })
  const cut = middleCut(tokens.length, keep, (i) => isSeparator(tokens[i]))
  const shown = cut ? [...tokens.slice(0, cut.head), { text: '…' }, ...tokens.slice(cut.tailStart)] : tokens
  return (
    <span ref={ref} className={`mt mono ${maxChars ? 'mt--inline' : ''} ${className}`} title={visibleText(value ?? '')}>
      <bdi dir="ltr">{renderParts(partsOf(shown))}</bdi>
    </span>
  )
}
