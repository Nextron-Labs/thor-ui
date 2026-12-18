import { Archive, ArrowDown, ArrowUp, CircleAlert, EyeOff, Pilcrow, Star, StickyNote } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { hiddenObjectNote, visibleText } from '../../../shared/evidenceText'
import { formatCount } from '../../../shared/format'
import { hidingFilters } from '../../../shared/triage'
import type { FindingRow, FindingSort } from '../../../shared/types'
import { SeverityBadge } from '../../ui/Badges'
import { EvidenceText } from '../../ui/EvidenceText'
import { Ic } from '../../ui/Ic'
import { PathText } from '../../ui/PathText'

export const ROW_H = 56
const HEAD_H = 32
const OVERSCAN = 6
/** Marks set this soon after the last one are taken as the same action (a double click, a key pressed twice). */
const REPEAT_MS = 400
/** With an arrow key held down, the open details show the finding the cursor stops on, this long after the last repeat. */
const FOLLOW_HELD_MS = 150

export type PanelTab = 'object' | 'reasons' | 'context' | 'notes' | 'raw'

/** What the icon of a finding with issues says: that THOR reported something, and what it is (the details say the same). */
const issueText = (row: FindingRow, glue: string) =>
  row.issueNotes?.length ? ['THOR reported an issue for this finding:', ...row.issueNotes.map((n) => visibleText(n))].join(glue) : 'THOR reported an issue for this finding. Open it to read what.'

/** What the mark before a name says when the name or path of the object has hidden characters (see shared/evidenceText.ts). */
export const hiddenObjectText = (row: Pick<FindingRow, 'name' | 'path' | 'location'>) => hiddenObjectNote([row.name, row.path, row.location])

/** The word under a point of the page, as a double click selects it: its text node and where it lies in it. */
function wordAt(x: number, y: number): { node: Text; start: number; end: number; word: string } | null {
  const pos = document.caretPositionFromPoint?.(x, y)
  let node: Node | null | undefined = pos?.offsetNode
  let offset = pos?.offset ?? 0
  if (!node) {
    const r = document.caretRangeFromPoint?.(x, y)
    node = r?.startContainer
    offset = r?.startOffset ?? 0
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return null
  for (const seg of new Intl.Segmenter(undefined, { granularity: 'word' }).segment((node as Text).data)) {
    if (seg.isWordLike && offset >= seg.index && offset < seg.index + seg.segment.length) return { node: node as Text, start: seg.index, end: seg.index + seg.segment.length, word: seg.segment }
  }
  return null
}

interface RowProps {
  row: FindingRow
  index: number
  selected: boolean
  active: boolean
  /** The last of the relevant findings that open the list: a line under it separates them from the rest. */
  lastRelevant: boolean
  onClick(row: FindingRow, index: number, e: React.MouseEvent): void
  onReasons(row: FindingRow, index: number): void
  onRelevant(row: FindingRow, index: number, e: React.MouseEvent): void
}

const Row = memo(function Row({ row, index, selected, active, lastRelevant, onClick, onReasons, onRelevant }: RowProps) {
  const relevant = row.relevant
  const hidden = hiddenObjectText(row)
  return (
    <div
      id={`frow-${row.seq}`}
      className="frow"
      role="row"
      aria-rowindex={index + 2}
      aria-selected={selected}
      data-active={active}
      data-relevant={relevant ? 'true' : undefined}
      data-relevant-end={lastRelevant ? 'true' : undefined}
      style={{ top: index * ROW_H, height: ROW_H }}
      onClick={(e) => onClick(row, index, e)}
    >
      <div role="gridcell" className="fcell fcell--mark" data-noselmenu>
        <button
          type="button"
          tabIndex={-1}
          className="markbtn"
          aria-pressed={!!relevant}
          aria-label={`Relevant: ${visibleText(row.name)}`}
          title={relevant ? 'Relevant: listed first. Click to take the mark off (M)' : 'Mark as relevant: it is then listed first (M)'}
          // The list keeps the keyboard: M, the arrows and Enter go on working after a click on the star.
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation()
            onRelevant(row, index, e)
          }}
        >
          <Ic as={Star} size={16} />
        </button>
      </div>
      <div role="gridcell" className="fcell" data-noselmenu>
        <SeverityBadge severity={row.severity} />
      </div>
      <div role="gridcell" className="fcell fcell--score num" data-noselmenu>
        {row.score ?? '–'}
      </div>
      <div role="gridcell" className="fcell">
        <div className="l1 name" title={visibleText(row.path ?? row.name)}>
          {hidden && (
            <span className="flag flag--hidch" title={hidden}>
              <Ic as={Pilcrow} size={14} aria-label={hidden} />
            </span>
          )}
          <EvidenceText value={row.name} />
        </div>
        <div className="l2 l2--path mono">
          {row.archive && <Ic as={Archive} size={12} aria-label="Inside an archive" />}
          {row.location ? <PathText value={row.location} /> : <span className="faint">–</span>}
        </div>
      </div>
      <div role="gridcell" className="fcell">
        <div className="l1" title={visibleText(row.message)}>
          <EvidenceText value={row.message} />
          {row.hasIssues && (
            <span className="flag" title={issueText(row, '\n')}>
              <Ic as={CircleAlert} size={14} aria-label={issueText(row, ' ')} />
            </span>
          )}
          {row.hasNote && (
            <span className="flag flag--note" title="You wrote an analyst note on this finding">
              <Ic as={StickyNote} size={14} aria-label="Has an analyst note" />
            </span>
          )}
          {(!!relevant?.excludedBy || relevant?.rulesOff) && (
            <span
              className="flag flag--kept"
              title={`${relevant.excludedBy ? `It contains the text of ${hidingFilters(relevant.excludedBy)}. ` : ''}${relevant.rulesOff ? 'The matches of every rule that matched it are hidden. ' : ''}It stays visible because it is relevant.`}
            >
              <Ic as={EyeOff} size={14} aria-label={relevant.excludedBy ? 'A filter would hide it, but it is relevant' : 'The matches of its rules are hidden, but it is relevant'} />
            </span>
          )}
        </div>
        <div className="l2 l2--row">
          {row.topRule ? (
            <>
              <span className="mono rule" title={visibleText(row.topRule)}>
                <EvidenceText value={row.topRule} />
              </span>
              {row.reasonCount > 1 && <span className="more">+{formatCount(row.reasonCount - 1)} more</span>}
            </>
          ) : (
            <span className="rule" title={visibleText(row.topSummary ?? '')}>
              <EvidenceText value={row.topSummary} />
            </span>
          )}
        </div>
      </div>
      <div role="gridcell" className="fcell fcell--reasons" data-noselmenu>
        <button type="button" tabIndex={-1} className="reasoncount" aria-label={`${formatCount(row.reasonCount)} ${row.reasonCount === 1 ? 'reason' : 'reasons'}, show reasons`} onClick={(e) => { e.stopPropagation(); onReasons(row, index) }}>
          {formatCount(row.reasonCount)}
        </button>
      </div>
      <div role="gridcell" className="fcell col-module meta" title={row.module}>
        {row.module}
      </div>
    </div>
  )
})

const COLUMNS: { key: FindingSort | 'summary' | 'mark'; label: string; className?: string }[] = [
  { key: 'mark', label: 'Relevant' },
  { key: 'level', label: 'Level' },
  { key: 'score', label: 'Score', className: 'right' },
  { key: 'object', label: 'Object' },
  { key: 'summary', label: 'Finding' },
  { key: 'reasons', label: 'Reasons', className: 'right' },
  { key: 'module', label: 'Module', className: 'col-module' }
]

/** Where the reader is in the list: the first row in view (by finding) and how far it is scrolled past, and the active row. */
export interface GridPlace {
  anchor: { seq: number; offset: number } | null
  activeSeq: number | null
}

interface Props {
  total: number
  loading: boolean
  getRow(i: number): FindingRow | undefined
  ensure(first: number, last: number): void
  sort: FindingSort
  dir: 'asc' | 'desc'
  onSort(k: FindingSort): void
  selectedSeq: number | null
  onOpen(row: FindingRow, tab?: PanelTab): void
  /** Marks the finding relevant, or takes the mark off (the star, or M on the active row). */
  onRelevant(row: FindingRow): void
  /** How many rows at the start of the list are relevant. */
  relevantCount: number
  onEscape(): void
  /** Changes whenever the query changes, so the list returns to the top. */
  resetKey: string
  /**
   * Changes when the same list is read again (new findings shown, a decision made): the first row in view and the active row are then
   * looked for in it, so that the reader stays where they were and the cursor stays on its finding, wherever it is now.
   */
  version: string
  /** Where a finding (by its number) is in the list now; -1 when it is not. */
  locate(seq: number): Promise<number>
  /** Where the reader was when the list was last left (see FindingsTab): restored once the list is there. */
  initialPlace?: GridPlace
  /** Told where the reader is, as it changes. */
  onPlace?(p: GridPlace): void
  scrollerRef: React.RefObject<HTMLDivElement | null>
  onActivity(): void
  empty: ReactNode
}

/**
 * Virtualized findings grid. One tab stop for the whole grid (aria-activedescendant); arrow keys move the
 * active row, Enter or Space opens it, M marks it relevant. Only the rows in view exist in the DOM, so very large runs stay responsive.
 */
export function FindingGrid({ total, loading, getRow, ensure, sort, dir, onSort, selectedSeq, onOpen, onRelevant, relevantCount, onEscape, resetKey, version, locate, initialPlace, onPlace, scrollerRef, onActivity, empty }: Props) {
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(480)
  const [activeIndex, setActiveIndex] = useState(0)
  const raf = useRef(0)
  /** Where the reader is, by finding (see GridPlace). */
  const place = useRef<GridPlace>(initialPlace ?? { anchor: null, activeSeq: null })
  /** The list was read again (or the page was opened with a place to go back to): the place is looked for once the list has rows. */
  const relocate = useRef(!!initialPlace?.anchor || initialPlace?.activeSeq != null)
  const relocation = useRef(0)
  /** A place is being looked for: until the answer is there, what the list shows is not where the reader is. */
  const relocating = useRef(false)
  const lastVersion = useRef(version)
  /** When the last mark was set from the list: a second one at once (a double click, a key held down) is not a decision. */
  const lastMark = useRef(0)
  /**
   * Where a double click was aimed. Its first click opens the details, which moves the text of the list (or, in a narrow window, covers
   * it), so the second click would select something else or close the details again: the word under the pointer at the first press is
   * remembered, and is what the double click selects.
   */
  const aimed = useRef<{ node: Text; start: number; end: number; word: string; at: number; x: number; y: number } | null>(null)
  /** Where the pointer went down last, to tell a click from a drag over text. */
  const down = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    const finish = (e: MouseEvent) => {
      const a = aimed.current
      if (e.detail !== 2 || !a) return
      aimed.current = null
      // Only the second click of the double click that began at that word: close in time and in place (the pointer may not have moved).
      if (e.timeStamp - a.at > 900 || Math.hypot(e.clientX - a.x, e.clientY - a.y) > 10) return
      // After the events of the second click are over, so that the selection it made is the one replaced.
      window.setTimeout(() => {
        if (!a.node.isConnected || a.node.data.slice(a.start, a.end) !== a.word) return
        try {
          const range = document.createRange()
          range.setStart(a.node, a.start)
          range.setEnd(a.node, a.end)
          const sel = window.getSelection()
          sel?.removeAllRanges()
          sel?.addRange(range)
        } catch {
          /* the text changed under it: the browser's own selection stays */
        }
      }, 0)
    }
    document.addEventListener('mouseup', finish, true)
    return () => document.removeEventListener('mouseup', finish, true)
  }, [])

  useLayoutEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    setViewH(el.clientHeight)
    const ro = new ResizeObserver(() => setViewH(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [scrollerRef])

  // The same list read again: look for the reader's place in it (below). Before the reset, which cancels it for another list.
  useEffect(() => {
    if (lastVersion.current !== version) relocate.current = true
    lastVersion.current = version
  }, [version])
  const firstReset = useRef(true)
  useEffect(() => {
    // Opened with a place to go back to: that place, not the top.
    if (firstReset.current && relocate.current) {
      firstReset.current = false
      return
    }
    firstReset.current = false
    relocate.current = false
    relocating.current = false
    relocation.current++
    place.current = { anchor: null, activeSeq: null }
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0
    setScrollTop(0)
    setActiveIndex(0)
  }, [resetKey, scrollerRef])
  useEffect(() => {
    if (!relocate.current || total === 0) return
    relocate.current = false
    relocating.current = true
    const n = ++relocation.current
    const { anchor, activeSeq } = place.current
    void Promise.all([anchor ? locate(anchor.seq) : -1, activeSeq !== null ? locate(activeSeq) : -1]).then(([a, s]) => {
      const el = scrollerRef.current
      if (n !== relocation.current) return // a newer look is under way, or the list was left for another
      relocating.current = false
      if (!el) return
      if (anchor && a >= 0) {
        el.scrollTop = a * ROW_H + anchor.offset
        setScrollTop(el.scrollTop)
      }
      if (s >= 0) setActiveIndex(s)
    })
  }, [version, total, locate, scrollerRef])

  const bodyH = Math.max(0, viewH - HEAD_H)
  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN)
  const last = Math.min(total - 1, Math.ceil((scrollTop + bodyH) / ROW_H) + OVERSCAN)
  useEffect(() => {
    if (total > 0) ensure(first, last)
  }, [first, last, total, ensure])

  const onScroll = () => {
    onActivity()
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(() => setScrollTop(scrollerRef.current?.scrollTop ?? 0))
  }
  // The first row in view is where the reader is: remembered by its finding, with how far it is scrolled past.
  useEffect(() => {
    if (relocate.current || relocating.current) return
    const i = Math.floor(scrollTop / ROW_H)
    const row = getRow(i)
    if (row) place.current = { ...place.current, anchor: { seq: row.seq, offset: scrollTop - i * ROW_H } }
    const active = getRow(activeIndex)
    if (active) place.current = { ...place.current, activeSeq: active.seq }
    onPlace?.(place.current)
  }, [scrollTop, activeIndex, getRow, onPlace])

  const reveal = useCallback(
    (i: number) => {
      const el = scrollerRef.current
      if (!el) return
      const top = i * ROW_H
      if (top < el.scrollTop) el.scrollTop = top
      else if (top + ROW_H > el.scrollTop + bodyH) el.scrollTop = top + ROW_H - bodyH
    },
    [scrollerRef, bodyH]
  )

  /**
   * The details are open and the reader moved with the keys: the details follow the active row, as a reading pane follows the cursor in a
   * mail program. Once the row's page of the list is there (Page Down and End can land on one that is still being read).
   */
  const follow = useRef(false)
  /** A key held down: the details wait until it is let go, so that not every finding passed on the way is read. */
  const followHeld = useRef(false)
  const followTimer = useRef(0)
  const [followTick, setFollowTick] = useState(0)
  useEffect(() => () => window.clearTimeout(followTimer.current), [])
  useEffect(() => {
    if (!follow.current || followHeld.current) return
    if (selectedSeq === null) {
      follow.current = false // the details were closed meanwhile
      return
    }
    const row = getRow(activeIndex)
    if (!row) return
    follow.current = false
    if (row.seq !== selectedSeq) onOpen(row)
  }, [activeIndex, getRow, selectedSeq, onOpen, followTick])
  useEffect(() => {
    follow.current = false
    window.clearTimeout(followTimer.current)
  }, [resetKey])

  /**
   * Moving with the keys: the row under a pointer that stays where it is would still look pointed at (grey, with its star), a second
   * place beside the cursor. Until the pointer moves again, rows show no hover (data-keys on the grid, see pages.css). Set on the element
   * itself, not in a render: it changes with every key and every move of the pointer.
   */
  const pointerAt = useRef<{ x: number; y: number } | null>(null)
  const keysOn = (on: boolean) => scrollerRef.current?.toggleAttribute('data-keys', on)
  const onPointerMove = (e: React.PointerEvent) => {
    onActivity()
    // The same place again is not a move (a list that scrolls under the pointer can report one).
    const at = pointerAt.current
    pointerAt.current = { x: e.clientX, y: e.clientY }
    if (at && at.x === e.clientX && at.y === e.clientY) return
    keysOn(false)
  }

  const move = (i: number, held: boolean) => {
    keysOn(true)
    const n = Math.max(0, Math.min(total - 1, i))
    setActiveIndex(n)
    reveal(n)
    if (selectedSeq === null) return
    follow.current = true
    followHeld.current = held
    window.clearTimeout(followTimer.current)
    // Key repeat comes every 30 to 90 ms: a pause longer than that is the key let go.
    if (held)
      followTimer.current = window.setTimeout(() => {
        followHeld.current = false
        setFollowTick((t) => t + 1)
      }, FOLLOW_HELD_MS)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    onActivity()
    if (e.target !== e.currentTarget) return // keys on the header's sort buttons belong to those buttons
    const page = Math.max(1, Math.floor(bodyH / ROW_H) - 1)
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); return move(activeIndex + 1, e.repeat)
      case 'ArrowUp': e.preventDefault(); return move(activeIndex - 1, e.repeat)
      case 'PageDown': e.preventDefault(); return move(activeIndex + page, e.repeat)
      case 'PageUp': e.preventDefault(); return move(activeIndex - page, e.repeat)
      case 'Home': e.preventDefault(); return move(0, false)
      case 'End': e.preventDefault(); return move(total - 1, false)
      case 'Enter':
      case ' ': {
        const row = getRow(activeIndex)
        if (row) {
          e.preventDefault()
          onOpen(row)
        }
        return
      }
      case 'm':
      case 'M': {
        if (e.ctrlKey || e.metaKey || e.altKey) return
        const row = getRow(activeIndex)
        if (row) {
          e.preventDefault()
          // A key held down, or pressed twice at once, is one decision.
          if (e.repeat || e.timeStamp - lastMark.current < REPEAT_MS) return
          lastMark.current = e.timeStamp
          onRelevant(row)
        }
        return
      }
      case 'Escape':
        return onEscape()
    }
  }

  const onMouseDown = (e: React.MouseEvent) => {
    down.current = { x: e.clientX, y: e.clientY }
    if (e.button !== 0 || e.detail !== 1) return
    // Not on a button or a heading, and not on a value that is not text of the finding (level, score, count): nothing to select there.
    const w = (e.target as Element).closest('button, a, input, [data-noselmenu]') ? null : wordAt(e.clientX, e.clientY)
    aimed.current = w && { ...w, at: e.timeStamp, x: e.clientX, y: e.clientY }
  }
  const click = useCallback((row: FindingRow, index: number, e: React.MouseEvent) => {
    // A click that ends a drag over text is the end of a selection, not a request to open the finding: the pointer went somewhere between
    // pressing and letting go. (A click on text that is selected already opens it, as any click does.)
    const d = down.current
    if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) >= 4) return
    setActiveIndex(index)
    onOpen(row)
  }, [onOpen])
  const reasons = useCallback((row: FindingRow, index: number) => {
    setActiveIndex(index)
    onOpen(row, 'reasons')
  }, [onOpen])
  const relevant = useCallback((row: FindingRow, index: number, e: React.MouseEvent) => {
    setActiveIndex(index)
    // The second click of a double click, or a click right after a mark, is not a second decision.
    if (e.detail > 1 || e.timeStamp - lastMark.current < REPEAT_MS) return
    lastMark.current = e.timeStamp
    onRelevant(row)
  }, [onRelevant])

  const activeRow = getRow(activeIndex)
  const rows: ReactNode[] = []
  // While a page of the list is read again after a decision, old and new pages are on screen together, and one finding can be in both.
  const drawn = new Set<number>()
  // The active row is drawn also when it is scrolled out of view: the grid names it as its active descendant, which must be there.
  const indexes: number[] = []
  if (activeRow && (activeIndex < first || activeIndex > last)) indexes.push(activeIndex)
  for (let i = first; i <= last; i++) indexes.push(i)
  const activeInView = !!activeRow && activeIndex * ROW_H >= scrollTop - 1 && (activeIndex + 1) * ROW_H <= scrollTop + bodyH + 1
  for (const i of indexes) {
    let row = getRow(i)
    if (row && drawn.has(row.seq)) row = undefined
    if (row) drawn.add(row.seq)
    rows.push(
      row ? (
        <Row key={row.seq} row={row} index={i} selected={row.seq === selectedSeq} active={i === activeIndex} lastRelevant={relevantCount > 0 && i === relevantCount - 1} onClick={click} onReasons={reasons} onRelevant={relevant} />
      ) : (
        <div key={`s${i}`} className="frow frow--loading" role="row" aria-rowindex={i + 2} aria-busy="true" style={{ top: i * ROW_H, height: ROW_H }}>
          <div />
          <div className="skel" style={{ width: 70 }} />
          <div />
          <div className="skel" style={{ width: '60%' }} />
          <div className="skel" style={{ width: '75%' }} />
        </div>
      )
    )
  }

  return (
    <div className="fgrid">
      <div
        ref={scrollerRef}
        className="fgrid__scroll"
        role="grid"
        aria-label="Findings"
        aria-rowcount={total + 1}
        aria-activedescendant={activeRow ? `frow-${activeRow.seq}` : undefined}
        aria-describedby="fgrid-keys"
        // The focus ring is on the active row while it is in view; scrolled away from it, the grid itself carries it.
        data-has-active={activeInView}
        tabIndex={0}
        onScroll={onScroll}
        onMouseDown={onMouseDown}
        onKeyDown={onKeyDown}
        onPointerMove={onPointerMove}
        onWheel={onActivity}
      >
        <div className="fgrid__head" role="row" aria-rowindex={1} data-noselmenu>
          {COLUMNS.map((c) => {
            if (c.key === 'mark') {
              return (
                <div key={c.key} role="columnheader" className="fhead--mark" title="Relevant: findings you marked are listed first, whatever the sort, and no filter hides them">
                  <Ic as={Star} size={14} />
                  <span className="sr-only">{c.label}</span>
                </div>
              )
            }
            const sortable = c.key !== 'summary'
            const active = sortable && sort === c.key
            return (
              <div key={c.key} role="columnheader" aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : sortable ? 'none' : undefined} className={c.className}>
                {sortable ? (
                  <button type="button" className={`sorthead ${c.className ?? ''}`} data-active={active} onClick={() => onSort(c.key as FindingSort)} aria-label={`Sort by ${c.label}`}>
                    {c.label}
                    {active && <Ic as={dir === 'asc' ? ArrowUp : ArrowDown} size={12} />}
                  </button>
                ) : (
                  c.label
                )}
              </div>
            )
          })}
        </div>
        {total === 0 && !loading ? (
          <div role="row" aria-rowindex={2}>
            <div role="gridcell">{empty}</div>
          </div>
        ) : (
          <div className="fgrid__inner" role="rowgroup" style={{ height: total * ROW_H }}>
            {rows}
          </div>
        )}
      </div>
    </div>
  )
}
