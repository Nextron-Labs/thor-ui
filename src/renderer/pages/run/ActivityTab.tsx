import { useMemo, useState } from 'react'
import { coreTicks, formatClock, memoryAxis } from '../../../shared/chart'
import { formatMiB, formatThreads } from '../../../shared/format'
import { ceilingCores } from '../../../shared/resources'
import type { RunSummary, UsagePoint } from '../../../shared/types'
import { controlText } from '../../lib/resources'
import { isActive } from '../../lib/runs'
import { useLab } from '../../lib/store'
import { useAsync } from '../../lib/useAsync'
import { Banner } from '../../ui/Banner'
import { TimeChart, type SeriesPoint } from '../../ui/Charts'
import { FilterChips } from '../../ui/Chips'
import { CpuBudget } from '../../ui/CpuBudget'
import { SourceHealthPanel } from './SourceHealthPanel'
import { WorkersPanel } from './WorkersPanel'

type Range = 'all' | '1h' | '10m'
const RANGE_MS: Record<Range, number> = { all: Infinity, '1h': 3600_000, '10m': 600_000 }
const MAX_TABLE_ROWS = 120

/** At most `n` evenly spaced entries, always including the last. */
function spaced<T>(items: T[], n: number): T[] {
  if (items.length <= n) return items
  const out: T[] = []
  for (let i = 0; i < n - 1; i++) out.push(items[Math.floor((i * items.length) / (n - 1))])
  out.push(items[items.length - 1])
  return out
}

const round1 = (v: number) => Math.round(v * 10) / 10

export function ActivityTab({ run }: { run: RunSummary }) {
  const { capabilities } = useLab()
  const cores = capabilities.cpuCores
  const c = run.config
  const r = run.resources
  const live = isActive(run.state)
  // While the scan runs the series is read again with every new sample; the previous chart stays until the new data arrives.
  const usage = useAsync(() => window.lab.usage(c.id), [c.id, run.state, r?.sampledAt])
  const detail = useAsync(() => (live ? window.lab.progress(c.id) : Promise.resolve(undefined)), [c.id, run.state, run.progress.lastUpdate])
  const [range, setRange] = useState<Range>('all')
  const [hover, setHover] = useState<number | null>(null)

  const all: UsagePoint[] = usage.data?.points ?? []
  const spanAll = all.length > 1 ? all[all.length - 1].t - all[0].t : 0
  const view = useMemo(() => {
    if (all.length === 0) return undefined
    const last = all[all.length - 1].t
    const pts = all.filter((p) => p.t >= last - RANGE_MS[range])
    const t0 = pts[0].t
    const domain: [number, number] = [t0, Math.max(pts[pts.length - 1].t, t0 + 60_000)]
    const mem: SeriesPoint[] = pts.map((p) => ({ t: p.t, v: p.mem }))
    const cpu: SeriesPoint[] = pts.filter((p) => p.cpu !== undefined).map((p) => ({ t: p.t, v: p.cpu! }))
    const limit: SeriesPoint[] = pts
      .filter((p) => p.limit !== undefined)
      .map((p) => ({ t: p.t, v: ceilingCores(p.limit!, cores) }))
      .filter((p, i, a) => i === 0 || p.v !== a[i - 1].v)
    const peak = Math.max(...mem.map((p) => p.v))
    return { pts, domain, mem, cpu, limit, peak, memAxis: memoryAxis(peak * 1.05) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usage.data, range, cores])

  const cpuAll = all.filter((p) => p.cpu !== undefined).map((p) => p.cpu!)
  const cpuAvg = cpuAll.length ? cpuAll.reduce((a, b) => a + b, 0) / cpuAll.length : undefined
  const rangeOptions: { value: Range; label: string }[] = [
    { value: 'all', label: 'Entire scan' },
    ...(spanAll > 70 * 60_000 ? [{ value: '1h' as const, label: 'Last hour' }] : []),
    ...(spanAll > 12 * 60_000 ? [{ value: '10m' as const, label: 'Last 10 minutes' }] : [])
  ]
  const cpuWait = detail.data?.cpuWaitPercent

  return (
    <div className="tabscroll">
      <SourceHealthPanel run={run} />
      <div className="tabcols">
        <section>
          <h2 className="h2" style={{ marginBottom: 8 }}>
            Threads and CPU
          </h2>
          <dl className="kv">
            <dt>Threads</dt>
            <dd>
              <span className="num">{c.threads}</span>
              <div className="meta">
                {c.threadsAuto === true ? (c.threadsShared ? `Its share of the CPU budget: ${c.threadsShared} scans ran together when it started. ` : 'The CPU budget when it started. ') : c.threadsAuto === false ? 'Chosen for this scan. ' : ''}THOR cannot change its thread count while a scan runs.
              </div>
            </dd>
            {live && (
              <>
                <dt>CPU in use</dt>
                <dd className="num">
                  {r?.cpuCores !== undefined ? (
                    <>
                      <strong>{formatThreads(round1(r.cpuCores))}</strong> of {c.threads} threads
                    </>
                  ) : (
                    <span className="muted">Measuring…</span>
                  )}
                </dd>
              </>
            )}
            {!live && cpuAvg !== undefined && (
              <>
                <dt>CPU in use</dt>
                <dd className="num">
                  {formatThreads(round1(cpuAvg))} threads on average, {formatThreads(round1(Math.max(...cpuAll)))} at most
                </dd>
              </>
            )}
            {r?.cpuLimit !== undefined && (
              <>
                <dt>CPU limit</dt>
                <dd>
                  <span className="num">
                    {r.cpuLimit}% of this computer ({formatThreads(round1(ceilingCores(r.cpuLimit, cores)))} of {cores} cores)
                  </span>
                  <div className="meta">THOR pauses its work while the whole computer is busier than this. Running scans share it.</div>
                </dd>
              </>
            )}
            {live && cpuWait !== undefined && (
              <>
                <dt>Waiting for CPU</dt>
                <dd className="num">
                  {Math.round(cpuWait * 100)}% of the last minute
                  <div className="meta">The time THOR spent paused because of the CPU limit.</div>
                </dd>
              </>
            )}
            {(live || r?.peakMemoryMiB !== undefined) && (
              <>
                <dt>Memory</dt>
                <dd className="num">
                  {live && r?.memoryMiB !== undefined ? `${formatMiB(r.memoryMiB)} now` : null}
                  {live && r?.memoryMiB !== undefined && r.peakMemoryMiB !== undefined ? ' · ' : null}
                  {r?.peakMemoryMiB !== undefined ? `${formatMiB(r.peakMemoryMiB)} at most` : null}
                  {live && r?.memoryMiB === undefined && r?.peakMemoryMiB === undefined ? <span className="muted">Measuring…</span> : null}
                </dd>
              </>
            )}
            {live && (
              <>
                <dt>Live control</dt>
                <dd>{controlText(run)}</dd>
              </>
            )}
          </dl>
        </section>

        {live && (
          <section>
            <CpuBudget />
          </section>
        )}

        <section>
          <div className="chartsection__head">
            <h2 className="h2">Memory and CPU over time</h2>
            {rangeOptions.length > 1 && <FilterChips label="Time range" value={range} onChange={setRange} options={rangeOptions} />}
          </div>
          {r?.samplingFailed && (
            <Banner tone="warning" title="Measurements are not available">
              The operating system would not tell this application how much CPU and memory THOR uses. The scan itself is not affected.
            </Banner>
          )}
          {!view ? (
            <p className="muted" style={{ marginTop: 8 }}>
              {live && !r?.samplingFailed
                ? 'The first measurements arrive within a few seconds.'
                : r?.samplingFailed
                  ? ''
                  : run.state === 'Queued'
                    ? 'The scan has not started yet.'
                    : !run.startedAt
                      ? 'THOR was not started for this scan, so nothing was measured.'
                      : 'No measurements were recorded for this scan.'}
            </p>
          ) : (
            <>
              <figure className="chartcard">
                <figcaption className="chartcard__head">
                  <h3 className="chartcard__title">Memory</h3>
                  <span className="meta">Resident memory of THOR and the processes it starts</span>
                </figcaption>
                <TimeChart
                  title="Memory"
                  summary={`Latest ${formatMiB(view.mem[view.mem.length - 1].v)}, highest ${formatMiB(view.peak)}.`}
                  points={view.mem}
                  domain={view.domain}
                  yMax={view.memAxis.max}
                  yTicks={view.memAxis.ticks}
                  formatTick={view.memAxis.format}
                  formatValue={formatMiB}
                  peak={`Peak ${formatMiB(view.peak)}`}
                  hover={hover}
                  onHover={setHover}
                />
              </figure>
              <figure className="chartcard">
                <figcaption className="chartcard__head">
                  <h3 className="chartcard__title">CPU in use</h3>
                  <span className="meta">Threads’ worth of CPU, measured over the last few seconds</span>
                  {view.limit.length > 0 && (
                    <span className="chartkeys" aria-hidden="true">
                      <span>
                        <i className="chart__key" />
                        In use
                      </span>
                      <span>
                        <i className="chart__key chart__key--limit" />
                        CPU limit
                      </span>
                    </span>
                  )}
                </figcaption>
                {view.cpu.length > 0 ? (
                  <TimeChart
                    title="CPU in use"
                    summary={`Latest ${formatThreads(round1(view.cpu[view.cpu.length - 1].v))} of ${cores} cores.`}
                    points={view.cpu}
                    limit={view.limit.length ? { points: view.limit, label: 'limit', format: (v) => `${formatThreads(round1(v))} threads` } : undefined}
                    domain={view.domain}
                    yMax={cores}
                    yTicks={coreTicks(cores)}
                    formatTick={(v) => String(v)}
                    formatValue={(v) => `${formatThreads(round1(v))} threads`}
                    hover={hover}
                    onHover={setHover}
                    height={140}
                  />
                ) : (
                  <p className="muted">CPU use appears after the second measurement.</p>
                )}
              </figure>
              <details className="tablevis">
                <summary>Show the measurements as a table</summary>
                <div className="tablevis__scroll">
                  <table className="table filetable">
                    <caption className="sr-only">Memory and CPU use of this scan over time</caption>
                    <thead>
                      <tr>
                        <th scope="col">Time</th>
                        <th scope="col">Memory</th>
                        <th scope="col">CPU in use (threads)</th>
                        <th scope="col">CPU limit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {spaced(view.pts, MAX_TABLE_ROWS).map((p) => (
                        <tr key={p.t}>
                          <td className="num">{formatClock(p.t, view.domain[1] - view.domain[0], true)}</td>
                          <td className="num">{formatMiB(p.mem)}</td>
                          <td className="num">{p.cpu === undefined ? '–' : formatThreads(round1(p.cpu))}</td>
                          <td className="num">{p.limit === undefined ? '–' : `${p.limit}%`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
              <p className="meta" style={{ marginTop: 'var(--s-3)' }}>
                Measured from outside THOR every few seconds and saved with the scan (usage.jsonl). Long scans are thinned for the chart, keeping the highest memory of every stretch.
                {usage.data && usage.data.samples > usage.data.points.length ? ` ${usage.data.samples.toLocaleString()} measurements in total.` : ''}
              </p>
            </>
          )}
        </section>

        {/* Last: this list changes its length all the time, and everything below it would move with it, while the charts keep their height. */}
        {live && <WorkersPanel run={run} />}
      </div>
    </div>
  )
}
