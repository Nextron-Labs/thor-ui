import { CircleAlert, CircleCheck, ListFilter, Radar, Search, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { formatCount, plural } from '../../../shared/format'
import type { FindingSort, RunSummary, Severity } from '../../../shared/types'
import { useFindingPages } from '../../lib/useFindingPages'
import { hrefFor } from '../../lib/router'
import { isActive, totalFindings } from '../../lib/runs'
import { Banner } from '../../ui/Banner'
import { ErrorBoundary } from '../../ui/ErrorBoundary'
import { Button, LinkButton } from '../../ui/Button'
import { FilterChips } from '../../ui/Chips'
import { EmptyState } from '../../ui/EmptyState'
import { Ic } from '../../ui/Ic'
import { FindingGrid, type PanelTab } from './FindingGrid'
import { FindingPanel } from './FindingPanel'

type SevFilter = 'all' | Severity

const PANEL_KEY = 'thorlab.panelWidth'
const readPanelWidth = () => {
  try {
    const v = Number(window.localStorage.getItem(PANEL_KEY))
    return v >= 340 && v <= 1200 ? v : 460
  } catch {
    return 460
  }
}
const DEFAULT_DIR: Record<FindingSort, 'asc' | 'desc'> = { level: 'asc', score: 'desc', object: 'asc', reasons: 'desc', module: 'asc' }

function Resizer({ width, min, max, onChange, onCommit }: { width: number; min: number; max: number; onChange(w: number): void; onCommit(w: number): void }) {
  const [drag, setDrag] = useState(false)
  const clamp = (w: number) => Math.min(max, Math.max(min, w))
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize details panel"
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className="resizer"
      data-dragging={drag}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        setDrag(true)
      }}
      onPointerMove={(e) => {
        if (!drag) return
        const right = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().right
        onChange(clamp(right - e.clientX))
      }}
      onPointerUp={() => {
        setDrag(false)
        onCommit(width)
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 96 : 24
        const next = e.key === 'ArrowLeft' ? width + step : e.key === 'ArrowRight' ? width - step : e.key === 'Home' ? max : e.key === 'End' ? min : null
        if (next === null) return
        e.preventDefault()
        const w = clamp(next)
        onChange(w)
        onCommit(w)
      }}
    />
  )
}

export function FindingsTab({ run }: { run: RunSummary }) {
  const id = run.config.id
  const total = totalFindings(run)
  const totalRef = useRef(total)
  totalRef.current = total

  const [severity, setSeverity] = useState<SevFilter>('all')
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [module, setModule] = useState('')
  const [sort, setSort] = useState<FindingSort>('level')
  const [dir, setDir] = useState<'asc' | 'desc'>('asc')
  /** Frozen view of the run: findings arriving later are offered, not inserted under the reader. */
  const [snapshot, setSnapshot] = useState(total)
  const [selected, setSelected] = useState<number | null>(null)
  const [panelTab, setPanelTab] = useState<PanelTab>('object')
  const [bodyW, setBodyW] = useState(1200)
  const [panelW, setPanelW] = useState(readPanelWidth)
  const bodyRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const lastActivity = useRef(0)

  const base = useMemo(() => ({ severity, module: module || undefined, search: search || undefined, sort, dir }), [severity, module, search, sort, dir])
  const pages = useFindingPages(id, base, snapshot)
  const refresh = useCallback(() => setSnapshot(totalRef.current), [])

  useEffect(() => {
    const t = window.setTimeout(() => {
      setSearch(searchInput.trim())
      refresh()
    }, 250)
    return () => window.clearTimeout(t)
  }, [searchInput, refresh])

  const pending = Math.max(0, total - snapshot)
  useEffect(() => {
    if (pending === 0) return
    const tick = () => {
      const atTop = (scrollerRef.current?.scrollTop ?? 0) < 4
      const idle = Date.now() - lastActivity.current > 4000
      if (snapshot === 0 || (selected === null && atTop && (idle || !isActive(run.state)))) refresh()
    }
    tick()
    const t = window.setInterval(tick, 1000)
    return () => window.clearInterval(t)
  }, [pending, snapshot, selected, run.state, refresh])

  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    setBodyW(el.clientWidth)
    const ro = new ResizeObserver(() => el.clientWidth > 0 && setBodyW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Below this the list would be squeezed beside the panel, so the details open as a drawer instead.
  const mode: 'side' | 'drawer' = bodyW >= 1160 ? 'side' : 'drawer'
  const maxPanel = Math.max(340, bodyW - 560)
  const width = Math.min(Math.max(panelW, 340), maxPanel)
  const commitWidth = (w: number) => {
    try {
      window.localStorage.setItem(PANEL_KEY, String(Math.round(w)))
    } catch {
      /* optional */
    }
  }

  const filtersActive = severity !== 'all' || !!search || !!module
  const clear = () => {
    setSeverity('all')
    setSearchInput('')
    setSearch('')
    setModule('')
    refresh()
  }
  const onSort = (k: FindingSort) => {
    if (k === sort) setDir(dir === 'asc' ? 'desc' : 'asc')
    else {
      setSort(k)
      setDir(DEFAULT_DIR[k])
    }
    refresh()
  }
  const open = useCallback((row: { seq: number }, tab?: PanelTab) => {
    setSelected(row.seq)
    if (tab) setPanelTab(tab)
  }, [])
  const close = useCallback(() => {
    setSelected(null)
    window.requestAnimationFrame(() => scrollerRef.current?.focus())
  }, [])

  const finished = !isActive(run.state) && run.state !== 'Queued'
  const clean = run.state === 'Completed' && run.issueCount === 0
  let empty
  if (total === 0) {
    empty = !finished ? (
      <EmptyState icon={Radar} title="No findings yet">
        Findings appear here as THOR reports them.
      </EmptyState>
    ) : clean ? (
      <EmptyState icon={CircleCheck} title="No findings">
        The scan completed and THOR reported no scan issues.
      </EmptyState>
    ) : (
      <EmptyState
        icon={CircleAlert}
        title="No findings, but this is not a clean result"
        actions={
          run.issueCount > 0 ? (
            <LinkButton href={hrefFor({ name: 'run', id, tab: 'issues' })}>View scan issues</LinkButton>
          ) : undefined
        }
      >
        {run.state === 'Completed' || run.state === 'Completed with issues'
          ? 'The scan reported issues that may have limited its coverage, so the absence of findings does not mean the evidence is clean.'
          : 'The scan did not finish, so parts of the evidence were not examined.'}
      </EmptyState>
    )
  } else {
    empty = (
      <EmptyState icon={ListFilter} title="No findings match your filters" actions={<Button onClick={clear}>Clear filters</Button>}>
        {total > 0 ? `${plural(total, 'finding')} in this scan are hidden by the current filters.` : ''}
      </EmptyState>
    )
  }

  return (
    <section className="findings" aria-label="Findings">
      <div className="fbar">
        <FilterChips<SevFilter>
          label="Filter by severity"
          value={severity}
          onChange={(v) => {
            setSeverity(v)
            refresh()
          }}
          options={[
            { value: 'all', label: 'All', count: total },
            { value: 'Alert', label: 'Alerts', count: run.counts.Alert },
            { value: 'Warning', label: 'Warnings', count: run.counts.Warning },
            { value: 'Notice', label: 'Notices', count: run.counts.Notice }
          ]}
        />
        <div className="searchbox fbar__search">
          <Ic as={Search} size={16} />
          <input className="input input--sm" type="search" aria-label="Search findings" placeholder="Search path, message, module or rule" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} style={{ height: 28 }} />
        </div>
        {pages.modules.length > 1 && (
          <select
            className="select select--sm"
            style={{ width: 150 }}
            aria-label="Filter by module"
            value={module}
            onChange={(e) => {
              setModule(e.target.value)
              refresh()
            }}
          >
            <option value="">All modules</option>
            {pages.modules.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        )}
        {filtersActive && (
          <Button variant="ghost" size="sm" icon={X} onClick={clear}>
            Clear filters
          </Button>
        )}
        <span className="fbar__count" role="status" aria-live={isActive(run.state) && !filtersActive ? 'off' : 'polite'}>
          {filtersActive ? `${formatCount(pages.filtered)} of ${formatCount(total)} match` : `${formatCount(total)} ${total === 1 ? 'finding' : 'findings'}`}
        </span>
      </div>
      {pending > 0 && (
        <div className="fnew">
          <Banner
            tone="info"
            actions={
              <Button size="sm" onClick={refresh}>
                Show new findings
              </Button>
            }
          >
            {plural(pending, 'new finding')} arrived. Your list stays in place until you refresh it.
          </Banner>
        </div>
      )}
      <div className="fbody" ref={bodyRef}>
        <FindingGrid
          total={pages.filtered}
          loading={pages.loading || (!pages.ready && total > 0)}
          getRow={pages.getRow}
          ensure={pages.ensure}
          sort={sort}
          dir={dir}
          onSort={onSort}
          selectedSeq={selected}
          onOpen={open}
          onEscape={() => selected !== null && close()}
          resetKey={`${id}|${severity}|${module}|${search}|${sort}|${dir}`}
          scrollerRef={scrollerRef}
          onActivity={() => (lastActivity.current = Date.now())}
          empty={empty}
        />
        {selected !== null && mode === 'side' && (
          <>
            <Resizer width={width} min={340} max={maxPanel} onChange={setPanelW} onCommit={commitWidth} />
            <ErrorBoundary resetKey={`${selected}|${panelTab}`} label="The details panel" fallback={(e, reset) => (
              <aside className="dpanel" style={{ width }} role="alert">
                <div className="dpanel__body">
                  <p className="status status--err">The details of this finding could not be displayed.</p>
                  <p className="mono faint">{e.message}</p>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Button onClick={reset}>Try again</Button>
                    <Button onClick={close}>Close</Button>
                  </div>
                </div>
              </aside>
            )}>
              <FindingPanel runId={id} seq={selected} tab={panelTab} onTab={setPanelTab} mode="side" onClose={close} style={{ width }} />
            </ErrorBoundary>
          </>
        )}
      </div>
      {selected !== null && mode === 'drawer' && (
        <ErrorBoundary resetKey={`${selected}|${panelTab}`} label="The details panel">
          <FindingPanel runId={id} seq={selected} tab={panelTab} onTab={setPanelTab} mode="drawer" onClose={close} />
        </ErrorBoundary>
      )}
    </section>
  )
}
