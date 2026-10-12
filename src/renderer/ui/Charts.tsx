import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { areaPath, formatClock, linePath, nearestIndex, scaleLinear, stepPath, timeTicks, type Point } from '../../shared/chart'

export interface SeriesPoint {
  t: number
  v: number
}

/** A limit that applies from the moment it was set until the next one, drawn as a thin stepped line. */
export interface LimitSeries {
  points: SeriesPoint[]
  /** Short name used in the tooltip, e.g. "limit". */
  label: string
  format: (v: number) => string
}

export interface TimeChartProps {
  /** What is plotted, e.g. "Memory". Names the chart for assistive technology. */
  title: string
  /** One sentence with the facts of the data (latest, highest), read out when the chart is focused. */
  summary: string
  points: SeriesPoint[]
  limit?: LimitSeries
  /** Time span of the x axis (ms since the epoch); shared by charts that are shown together. */
  domain: [number, number]
  yMax: number
  yTicks: number[]
  formatTick: (v: number) => string
  formatValue: (v: number) => string
  /** Marks the highest point with this text (e.g. "Peak 3.4 GB") when it is not the latest one. */
  peak?: string
  /** Time under the pointer or the keyboard cursor, shared with the other charts so their crosshairs move together. */
  hover: number | null
  onHover: (t: number | null) => void
  height?: number
}

const MARGIN = { l: 56, r: 68, t: 12, b: 26 }

/**
 * A line chart over time with one series: a 2 px line over a faint wash of the same colour, hairline grid, the latest value
 * labelled at the end, a crosshair that snaps to the nearest sample, and a tooltip. The same readout is available from the keyboard
 * (arrow keys, Home, End) and every value is also in the table view next to the chart, so nothing depends on hovering.
 */
export function TimeChart(p: TimeChartProps) {
  const box = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const [width, setWidth] = useState(640)
  const [owner, setOwner] = useState(false) // the pointer is over this chart, or it has keyboard focus
  const [announce, setAnnounce] = useState('')

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => setWidth(Math.max(280, Math.floor(el.clientWidth)))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const height = p.height ?? 150
  const plotW = width - MARGIN.l - MARGIN.r
  const x = useMemo(() => scaleLinear(p.domain, [MARGIN.l, MARGIN.l + plotW]), [p.domain, plotW])
  const y = useMemo(() => scaleLinear([0, p.yMax], [height - MARGIN.b, MARGIN.t]), [p.yMax, height])
  const xs = useMemo(() => p.points.map((q) => q.t), [p.points])
  const pts = useMemo<Point[]>(() => p.points.map((q) => [x(q.t), y(q.v)]), [p.points, x, y])
  const span = p.domain[1] - p.domain[0]
  const ticks = useMemo(() => timeTicks(p.domain[0], p.domain[1], plotW > 520 ? 6 : 4), [p.domain, plotW])

  if (p.points.length === 0) return <div className="chart chart--empty" style={{ height }} />

  const last = p.points[p.points.length - 1]
  const lastPt = pts[pts.length - 1]
  const hi = p.hover === null ? -1 : nearestIndex(xs, p.hover)
  const peakIdx = p.points.reduce((best, q, i) => (q.v > p.points[best].v ? i : best), 0)
  const showPeak = !!p.peak && peakIdx !== p.points.length - 1 && p.points[peakIdx].v > last.v * 1.1
  const limitAt = (t: number) => {
    if (!p.limit?.points.length) return undefined
    let v = p.limit.points[0].v
    for (const q of p.limit.points) if (q.t <= t) v = q.v
    return v
  }
  const limitPts: Point[] = (p.limit?.points ?? []).filter((q) => q.t >= p.domain[0] - 1).map((q) => [x(Math.max(q.t, p.domain[0])), y(q.v)])
  // A limit set before the visible range still applies at its start.
  if (p.limit?.points.length && !limitPts.length) limitPts.push([x(p.domain[0]), y(limitAt(p.domain[0]) ?? 0)])

  const choose = (i: number, spoken = false) => {
    const j = Math.max(0, Math.min(p.points.length - 1, i))
    p.onHover(p.points[j].t)
    if (spoken) setAnnounce(`${formatClock(p.points[j].t, span, true)}: ${p.formatValue(p.points[j].v)}`)
  }
  const onPointer = (e: PointerEvent) => {
    const r = svg.current?.getBoundingClientRect()
    if (!r || plotW <= 0) return
    const t = p.domain[0] + ((e.clientX - r.left - MARGIN.l) / plotW) * span
    choose(nearestIndex(xs, t))
  }
  const onKey = (e: KeyboardEvent) => {
    const cur = hi >= 0 ? hi : p.points.length - 1
    const next = { ArrowLeft: cur - 1, ArrowRight: cur + 1, PageUp: cur - 10, PageDown: cur + 10, Home: 0, End: p.points.length - 1 }[e.key]
    if (e.key === 'Escape') {
      p.onHover(null)
      setAnnounce('')
    } else if (next !== undefined) choose(next, true)
    else return
    e.preventDefault()
  }

  const hx = hi >= 0 ? pts[hi][0] : 0
  const hy = hi >= 0 ? pts[hi][1] : 0
  const flip = hx > width * 0.62

  return (
    <div
      ref={box}
      className="chart"
      role="group"
      aria-roledescription="chart"
      aria-label={`${p.title}. ${p.summary} Use the arrow keys to read single values.`}
      tabIndex={0}
      onKeyDown={onKey}
      onFocus={() => {
        setOwner(true)
        if (p.hover === null) choose(p.points.length - 1)
      }}
      onBlur={() => {
        setOwner(false)
        p.onHover(null)
      }}
    >
      <svg ref={svg} className="chart__svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        {p.yTicks.map((v) => (
          <g key={v}>
            <line className={v === 0 ? 'chart__axis' : 'chart__grid'} x1={MARGIN.l} x2={MARGIN.l + plotW} y1={y(v)} y2={y(v)} />
            <text className="chart__tick" x={MARGIN.l - 8} y={y(v)} dy="0.32em" textAnchor="end">
              {p.formatTick(v)}
            </text>
          </g>
        ))}
        {ticks.map((t) => (
          <text key={t} className="chart__tick" x={x(t)} y={height - 6} textAnchor="middle">
            {formatClock(t, span)}
          </text>
        ))}
        {pts.length > 1 && <path className="chart__area" d={areaPath(pts, y(0))} />}
        {limitPts.length > 0 && <path className="chart__limit" d={stepPath(limitPts, MARGIN.l + plotW)} />}
        {pts.length > 1 && <path className="chart__line" d={linePath(pts)} />}
        {showPeak && (
          <g>
            <circle className="chart__dot chart__dot--small" cx={pts[peakIdx][0]} cy={pts[peakIdx][1]} r={4} />
            <text
              className="chart__note"
              x={Math.min(Math.max(pts[peakIdx][0], MARGIN.l + 44), MARGIN.l + plotW - 44)}
              y={pts[peakIdx][1] > MARGIN.t + 16 ? pts[peakIdx][1] - 10 : pts[peakIdx][1] + 20}
              textAnchor="middle"
            >
              {p.peak}
            </text>
          </g>
        )}
        {hi >= 0 && <line className="chart__cross" x1={hx} x2={hx} y1={MARGIN.t} y2={height - MARGIN.b} />}
        <circle className="chart__dot" cx={lastPt[0]} cy={lastPt[1]} r={4} />
        <text className="chart__value" x={lastPt[0] + 10} y={lastPt[1]} dy="0.32em">
          {p.formatValue(last.v)}
        </text>
        {hi >= 0 && hi !== p.points.length - 1 && <circle className="chart__dot" cx={hx} cy={hy} r={4} />}
        <rect
          x={MARGIN.l}
          y={MARGIN.t}
          width={Math.max(0, plotW)}
          height={height - MARGIN.t - MARGIN.b}
          fill="transparent"
          onPointerEnter={() => setOwner(true)}
          onPointerMove={onPointer}
          onPointerDown={onPointer}
          onPointerLeave={() => {
            setOwner(false)
            p.onHover(null)
          }}
        />
      </svg>
      {hi >= 0 && owner && (
        <div className={`chart__tip ${flip ? 'chart__tip--left' : ''}`} style={{ left: hx, top: Math.max(0, hy - 6) }}>
          <div className="chart__tip-row">
            <i className="chart__key" />
            <strong>{p.formatValue(p.points[hi].v)}</strong>
          </div>
          {p.limit && limitAt(p.points[hi].t) !== undefined && (
            <div className="chart__tip-row chart__tip-row--sub">
              <i className="chart__key chart__key--limit" />
              {p.limit.format(limitAt(p.points[hi].t)!)} {p.limit.label}
            </div>
          )}
          <div className="chart__tip-row chart__tip-row--sub">{formatClock(p.points[hi].t, span, true)}</div>
        </div>
      )}
      <div className="sr-only" aria-live="polite">
        {announce}
      </div>
    </div>
  )
}

/** A small trend line for a table cell: the history in a quiet colour, the latest value as the one accent. */
export function Sparkline({ values, width = 76, height = 22, label }: { values: number[]; width?: number; height?: number; label: string }) {
  if (values.length < 2) return null
  const max = Math.max(...values, 1)
  const x = scaleLinear([0, values.length - 1], [4, width - 6])
  const y = scaleLinear([0, max * 1.1], [height - 4, 4])
  const pts: Point[] = values.map((v, i) => [x(i), y(v)])
  const end = pts[pts.length - 1]
  return (
    <svg className="spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <path className="spark__line" d={linePath(pts)} />
      <circle className="spark__dot" cx={end[0]} cy={end[1]} r={4} />
    </svg>
  )
}
