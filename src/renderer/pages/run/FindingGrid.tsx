import { Archive, ArrowDown, ArrowUp, CircleAlert } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { formatCount } from '../../../shared/format'
import type { FindingRow, FindingSort } from '../../../shared/types'
import { SeverityBadge } from '../../ui/Badges'
import { Ic } from '../../ui/Ic'
import { PathText } from '../../ui/PathText'

export const ROW_H = 56
const HEAD_H = 32
const OVERSCAN = 6

export type PanelTab = 'object' | 'reasons' | 'context' | 'raw'

interface RowProps {
  row: FindingRow
  index: number
  selected: boolean
  active: boolean
  onClick(row: FindingRow, index: number): void
  onReasons(row: FindingRow, index: number): void
}

const Row = memo(function Row({ row, index, selected, active, onClick, onReasons }: RowProps) {
  return (
    <div
      id={`frow-${row.seq}`}
      className="frow"
      role="row"
      aria-rowindex={index + 2}
      aria-selected={selected}
      data-active={active}
      style={{ top: index * ROW_H, height: ROW_H }}
      onClick={() => onClick(row, index)}
    >
      <div role="gridcell" className="fcell">
        <SeverityBadge severity={row.severity} />
      </div>
      <div role="gridcell" className="fcell fcell--score num">
        {row.score ?? '–'}
      </div>
      <div role="gridcell" className="fcell">
        <div className="l1 name" title={row.path ?? row.name}>
          {row.name}
        </div>
        <div className="l2 l2--path mono">
          {row.archive && <Ic as={Archive} size={12} aria-label="Inside an archive" />}
          {row.location ? <PathText value={row.location} /> : <span className="faint">–</span>}
        </div>
      </div>
      <div role="gridcell" className="fcell">
        <div className="l1" title={row.message}>
          {row.message}
          {row.hasIssues && (
            <span className="flag" title="THOR reported an issue for this finding">
              <Ic as={CircleAlert} size={14} aria-label="THOR reported an issue for this finding" />
            </span>
          )}
        </div>
        <div className="l2 l2--row">
          {row.topRule ? (
            <>
              <span className="mono rule" title={row.topRule}>
                {row.topRule}
              </span>
              {row.reasonCount > 1 && <span className="more">+{formatCount(row.reasonCount - 1)} more</span>}
            </>
          ) : (
            <span className="rule" title={row.topSummary}>
              {row.topSummary ?? ''}
            </span>
          )}
        </div>
      </div>
      <div role="gridcell" className="fcell fcell--reasons">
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

const COLUMNS: { key: FindingSort | 'summary'; label: string; className?: string }[] = [
  { key: 'level', label: 'Level' },
  { key: 'score', label: 'Score', className: 'right' },
  { key: 'object', label: 'Object' },
  { key: 'summary', label: 'Finding' },
  { key: 'reasons', label: 'Reasons', className: 'right' },
  { key: 'module', label: 'Module', className: 'col-module' }
]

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
  onEscape(): void
  /** Changes whenever the query changes, so the list returns to the top. */
  resetKey: string
  scrollerRef: React.RefObject<HTMLDivElement | null>
  onActivity(): void
  empty: ReactNode
}

/**
 * Virtualized findings grid. One tab stop for the whole grid (aria-activedescendant); arrow keys move the
 * active row, Enter or Space opens it. Only the rows in view exist in the DOM, so very large runs stay responsive.
 */
export function FindingGrid({ total, loading, getRow, ensure, sort, dir, onSort, selectedSeq, onOpen, onEscape, resetKey, scrollerRef, onActivity, empty }: Props) {
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(480)
  const [activeIndex, setActiveIndex] = useState(0)
  const raf = useRef(0)

  useLayoutEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    setViewH(el.clientHeight)
    const ro = new ResizeObserver(() => setViewH(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [scrollerRef])

  useEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0
    setScrollTop(0)
    setActiveIndex(0)
  }, [resetKey, scrollerRef])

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

  const move = (i: number) => {
    const n = Math.max(0, Math.min(total - 1, i))
    setActiveIndex(n)
    reveal(n)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    onActivity()
    if (e.target !== e.currentTarget) return // keys on the header's sort buttons belong to those buttons
    const page = Math.max(1, Math.floor(bodyH / ROW_H) - 1)
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); return move(activeIndex + 1)
      case 'ArrowUp': e.preventDefault(); return move(activeIndex - 1)
      case 'PageDown': e.preventDefault(); return move(activeIndex + page)
      case 'PageUp': e.preventDefault(); return move(activeIndex - page)
      case 'Home': e.preventDefault(); return move(0)
      case 'End': e.preventDefault(); return move(total - 1)
      case 'Enter':
      case ' ': {
        const row = getRow(activeIndex)
        if (row) {
          e.preventDefault()
          onOpen(row)
        }
        return
      }
      case 'Escape':
        return onEscape()
    }
  }

  const click = useCallback((row: FindingRow, index: number) => {
    setActiveIndex(index)
    onOpen(row)
  }, [onOpen])
  const reasons = useCallback((row: FindingRow, index: number) => {
    setActiveIndex(index)
    onOpen(row, 'reasons')
  }, [onOpen])

  const activeRow = getRow(activeIndex)
  const rows: ReactNode[] = []
  for (let i = first; i <= last; i++) {
    const row = getRow(i)
    rows.push(
      row ? (
        <Row key={row.seq} row={row} index={i} selected={row.seq === selectedSeq} active={i === activeIndex} onClick={click} onReasons={reasons} />
      ) : (
        <div key={`s${i}`} className="frow frow--loading" role="row" aria-rowindex={i + 2} aria-busy="true" style={{ top: i * ROW_H, height: ROW_H }}>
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
        data-has-active={!!activeRow}
        tabIndex={0}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        onPointerMove={onActivity}
        onWheel={onActivity}
      >
        <div className="fgrid__head" role="row" aria-rowindex={1}>
          {COLUMNS.map((c) => {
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
