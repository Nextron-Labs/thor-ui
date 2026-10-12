/** Geometry and tick maths for the resource charts. Pure, so it is tested without a browser. */

export type Point = readonly [number, number]

/** Maps a value of the domain to the range (linear). A degenerate domain maps everything to the middle of the range. */
export function scaleLinear(domain: readonly [number, number], range: readonly [number, number]): (v: number) => number {
  const [d0, d1] = domain
  const [r0, r1] = range
  if (d1 === d0) return () => (r0 + r1) / 2
  return (v) => r0 + ((v - d0) / (d1 - d0)) * (r1 - r0)
}

const round1 = (n: number) => Math.round(n * 10) / 10

/** "M x y L x y ..." for a polyline. */
export function linePath(points: readonly Point[]): string {
  return points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${round1(x)} ${round1(y)}`).join(' ')
}

/** The area between a polyline and a horizontal baseline. */
export function areaPath(points: readonly Point[], baseY: number): string {
  if (points.length === 0) return ''
  const first = points[0]
  const last = points[points.length - 1]
  return `${linePath(points)} L${round1(last[0])} ${round1(baseY)} L${round1(first[0])} ${round1(baseY)} Z`
}

/** A line that holds each value until the next one starts (for a limit that is set at moments in time). */
export function stepPath(points: readonly Point[], endX?: number): string {
  if (points.length === 0) return ''
  const parts: string[] = []
  points.forEach(([x, y], i) => {
    if (i === 0) parts.push(`M${round1(x)} ${round1(y)}`)
    else parts.push(`L${round1(x)} ${round1(points[i - 1][1])} L${round1(x)} ${round1(y)}`)
  })
  const last = points[points.length - 1]
  if (endX !== undefined && endX > last[0]) parts.push(`L${round1(endX)} ${round1(last[1])}`)
  return parts.join(' ')
}

/** Index of the entry of a sorted list that is closest to x. */
export function nearestIndex(sorted: readonly number[], x: number): number {
  if (sorted.length === 0) return -1
  let lo = 0
  let hi = sorted.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid] < x) lo = mid + 1
    else hi = mid
  }
  return lo > 0 && x - sorted[lo - 1] <= sorted[lo] - x ? lo - 1 : lo
}

/** Round tick values from 0 up to a maximum that covers `max`, with at most about `count` intervals (step 1, 2 or 5 times a power of ten). */
export function niceTicks(max: number, count = 4): { ticks: number[]; max: number } {
  const target = Math.max(max, 1e-9)
  const raw = target / Math.max(1, count)
  const pow = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow
  const n = Math.ceil(target / step - 1e-9)
  const ticks = Array.from({ length: n + 1 }, (_, i) => Math.round(i * step * 1e6) / 1e6)
  return { ticks, max: ticks[ticks.length - 1] }
}

/** Ticks for an axis that runs from 0 to the number of cores: whole numbers, at most about five intervals. */
export function coreTicks(cores: number): number[] {
  const c = Math.max(1, Math.floor(cores))
  const step = [1, 2, 4, 5, 8, 10, 16, 20, 32].find((s) => c / s <= 5) ?? 64
  const ticks: number[] = []
  for (let v = 0; v <= c; v += step) ticks.push(v)
  return ticks
}

const MIB_PER_GIB = 1024

/** Axis for memory in MiB: ticks in whole or half gigabytes once the values reach 1 GB, else in megabytes. */
export function memoryAxis(maxMiB: number): { ticks: number[]; max: number; format: (mib: number) => string } {
  if (maxMiB >= MIB_PER_GIB * 0.9) {
    const t = niceTicks(maxMiB / MIB_PER_GIB, 4)
    return { ticks: t.ticks.map((g) => g * MIB_PER_GIB), max: t.max * MIB_PER_GIB, format: (mib) => `${Math.round((mib / MIB_PER_GIB) * 10) / 10} GB` }
  }
  const t = niceTicks(Math.max(maxMiB, 10), 4)
  return { ticks: t.ticks, max: t.max, format: (mib) => `${Math.round(mib)} MB` }
}

const STEPS_MS = [10, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400].map((s) => s * 1000)

/** Time ticks on round local clock times (every 5 minutes, every hour, ...), roughly `count` of them across the span. */
export function timeTicks(t0: number, t1: number, count = 5): number[] {
  if (!(t1 > t0)) return [t0]
  const step = STEPS_MS.find((s) => (t1 - t0) / s <= count) ?? STEPS_MS[STEPS_MS.length - 1]
  const offset = new Date(t0).getTimezoneOffset() * 60_000 // local midnight-aligned multiples
  const ticks: number[] = []
  for (let t = Math.ceil((t0 - offset) / step) * step + offset; t <= t1; t += step) ticks.push(t)
  return ticks
}

const two = (n: number) => String(n).padStart(2, '0')

/** Clock time for an axis label or a tooltip: "14:05", with seconds for short spans, with the date for spans of a day or more. */
export function formatClock(t: number, spanMs: number, withSeconds = spanMs < 15 * 60_000): string {
  const d = new Date(t)
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}${withSeconds ? `:${two(d.getSeconds())}` : ''}`
  if (spanMs < 24 * 3600_000) return clock
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${clock}`
}
