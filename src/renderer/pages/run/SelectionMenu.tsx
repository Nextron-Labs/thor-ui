import { Check, Copy, EyeOff } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { MIN_PART_CHARS, parseFilterText } from '../../../shared/triage'
import { Ic } from '../../ui/Ic'

interface Shown {
  text: string
  /** Where the menu is placed (viewport pixels): the end of the selection, where the pointer was let go. */
  x: number
  y: number
  /** There was no room above the selection. */
  below: boolean
  /** Why this text cannot be a filter (too long). */
  error?: string
}

const WIDTH = 220
/** Where selected text is the text of a finding: a row of the list, and the title, the line under it and the body of the details. */
const FINDING_TEXT = '.frow, .dpanel__title, .dpanel__sub, .dpanel__body'
/**
 * Inside those, what is not the finding's text: the labels and headings of the details, the help under a value, and what is marked
 * data-noselmenu (values that are not THOR's words, the analyst note). A filter made of a label would hide nothing.
 */
const NOT_FINDING_TEXT = 'dt, h2, h3, label, .field__help, [role=tab], [data-noselmenu]'

/**
 * The actions for text the reader selects in the findings (the list and the details): a small menu that appears beside the selection
 * once it is made, with Copy and Filter out. It appears on its own, so there is nothing to find first; it goes away when the selection does,
 * when the list scrolls, or on Escape. It is built in the page, not the system's context menu, so it looks like the rest of the application
 * and works the same on every system. (Keyboard: the same filter can be typed in the list of filters, and a value in the details can be copied
 * with its Copy button and pasted there.)
 */
export function SelectionMenu({ scope, onFilterOut }: { scope: RefObject<HTMLElement | null>; onFilterOut(text: string): void }) {
  const [shown, setShown] = useState<Shown | null>(null)
  const [copied, setCopied] = useState(false)
  const shownRef = useRef<Shown | null>(null)
  shownRef.current = shown
  const menu = useRef<HTMLDivElement>(null)
  /** The pointer is down: the selection is still being made, so the menu waits for it to be let go. */
  const dragging = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  const readTimer = useRef<number | undefined>(undefined)
  useEffect(
    () => () => {
      window.clearTimeout(timer.current)
      window.clearTimeout(readTimer.current)
    },
    []
  )

  const read = useCallback(() => {
    const root = scope.current
    const sel = window.getSelection()
    if (!root || !sel || sel.rangeCount === 0 || sel.isCollapsed) return setShown(null)
    const { anchorNode: a, focusNode: f } = sel
    // Only a selection that lies in the findings, and not the text of a field being edited.
    if (!a || !f || !root.contains(a) || !root.contains(f)) return setShown(null)
    // Only the text of a finding, not the controls around it (counts, notices, headings, the list of filters) and not the values that are not
    // words of THOR's (level, score, number of reasons; they are marked data-noselmenu): there is nothing to filter out in those.
    const inFinding = (n: Node) => {
      const el = n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement
      return !!el?.closest(FINDING_TEXT) && !el.closest(NOT_FINDING_TEXT)
    }
    if (!inFinding(a) || !inFinding(f)) return setShown(null)
    const active = document.activeElement
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) return setShown(null)
    const text = sel.toString()
    if (text.replace(/\s+/g, '').length < MIN_PART_CHARS) return setShown(null)
    const range = sel.getRangeAt(0)
    // A selection made from its end back to its start is shown at the start: the range from anchor to focus is empty when it runs backwards.
    let backward = false
    try {
      const probe = document.createRange()
      probe.setStart(a, sel.anchorOffset)
      probe.setEnd(f, sel.focusOffset)
      backward = probe.collapsed
    } catch {
      /* the offsets were not valid any more: the selection is shown at its end */
    }
    const rects = range.getClientRects()
    const rect = (backward ? rects[0] : rects[rects.length - 1]) ?? range.getBoundingClientRect()
    if (!rect || (rect.width === 0 && rect.height === 0)) return setShown(null)
    const x = Math.min(Math.max(backward ? rect.left : rect.right, WIDTH / 2 + 8), window.innerWidth - WIDTH / 2 - 8)
    const below = rect.top < 56
    const parsed = parseFilterText(text)
    setShown({ text, x, y: below ? rect.bottom + 8 : rect.top - 8, below, error: parsed.ok ? undefined : parsed.error })
  }, [scope])

  useEffect(() => {
    // One look after the events of a gesture are over, however many came.
    const later = () => {
      window.clearTimeout(readTimer.current)
      readTimer.current = window.setTimeout(read, 0)
    }
    const onSelectionChange = () => {
      if (dragging.current) return
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) setShown(null)
      else later()
    }
    const onPointerDown = (e: PointerEvent) => {
      if (menu.current?.contains(e.target as Node)) return
      dragging.current = true
      setShown(null)
    }
    // A gesture ends with pointerup, or with pointercancel when the browser takes over (pressing on text that is selected already starts
    // dragging that text instead of selecting): either way the selection that is there now is the one to offer the menu for.
    const onPointerEnd = () => {
      dragging.current = false
      later()
    }
    const hide = () => setShown(null)
    const onBlur = () => {
      dragging.current = false
      setShown(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !shownRef.current) return
      // The first Escape puts the menu away (and the selection with it); it does not also close the details.
      e.stopPropagation()
      window.getSelection()?.removeAllRanges()
      setShown(null)
    }
    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointerup', onPointerEnd, true)
    document.addEventListener('pointercancel', onPointerEnd, true)
    document.addEventListener('dragend', onPointerEnd, true)
    document.addEventListener('keyup', later)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointerup', onPointerEnd, true)
      document.removeEventListener('pointercancel', onPointerEnd, true)
      document.removeEventListener('dragend', onPointerEnd, true)
      document.removeEventListener('keyup', later)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
      window.removeEventListener('blur', onBlur)
    }
  }, [read])

  if (!shown) return null
  const copy = async () => {
    try {
      await window.lab.copy(shown.text)
      setCopied(true)
      window.clearTimeout(timer.current)
      // The menu stays, so that Filter out is still there for the same selection; only its label says it was copied, for a moment.
      timer.current = window.setTimeout(() => setCopied(false), 1400)
    } catch {
      /* the clipboard is not ours to fix; the selection is still there for the system's own copy */
    }
  }
  const filterOut = () => {
    if (shown.error) return
    const text = shown.text
    window.getSelection()?.removeAllRanges()
    setShown(null)
    onFilterOut(text)
  }
  return createPortal(
    <div
      ref={menu}
      className="selmenu"
      role="toolbar"
      aria-label={`Selected text: ${shown.text.trim().replace(/\s+/g, ' ').slice(0, 40)}`}
      style={{ left: shown.x, top: shown.y, transform: shown.below ? 'translateX(-50%)' : 'translate(-50%, -100%)' }}
      // Pressing a button must not clear the selection or take the focus from the list.
      onMouseDown={(e) => e.preventDefault()}
    >
      <button type="button" className="btn btn--sm btn--ghost" onClick={copy} title="Copy the selected text">
        <Ic as={copied ? Check : Copy} />
        {copied ? 'Copied' : 'Copy'}
      </button>
      <span className="selmenu__sep" aria-hidden="true" />
      <button
        type="button"
        className="btn btn--sm btn--ghost"
        // Switched off with its reason, but reachable: a disabled button shows no tooltip (audit M-58).
        onClick={() => !shown.error && filterOut()}
        aria-disabled={!!shown.error || undefined}
        title={shown.error ?? 'Hide every finding that contains this text, now and as new ones arrive'}
      >
        <Ic as={EyeOff} />
        Filter out
      </button>
      <span className="sr-only" role="status">
        {copied ? 'Copied to clipboard' : ''}
      </span>
    </div>,
    document.body
  )
}
