import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { UsagePoint, UsageSeries } from '../shared/types'

/**
 * CPU time and memory of a scan, measured from outside THOR (THOR reports neither): the process and every process it started are
 * added up. Unix reads the process table (macOS: `ps`, Linux: /proc), Windows asks PowerShell about the THOR process.
 * Memory is the resident set, which is what Task Manager and `top` show. (macOS compresses the memory of a process that has been
 * paused for a while, and then reports it as nearly zero; the figure is a lower bound for such a scan.)
 */

export interface ProcessUsage {
  /** CPU seconds used so far by the process and the processes it started (user + system). */
  cpuSeconds: number
  rssKiB: number
  processes: number
}

/** Usage of the process trees below the given process ids; a process that no longer exists is absent from the result. */
export type UsageSampler = (pids: number[]) => Promise<Map<number, ProcessUsage>>

interface ProcRow {
  pid: number
  ppid: number
  cpuSeconds: number
  rssKiB: number
}

/** `ps` and PowerShell print CPU time as [[dd-]hh:]mm:ss[.cc]; macOS lets the minutes run past 59. */
export function parseCpuTime(s: string): number {
  let days = 0
  let rest = s.trim()
  const dash = rest.indexOf('-')
  if (dash > 0) {
    days = Number(rest.slice(0, dash))
    rest = rest.slice(dash + 1)
  }
  const parts = rest.split(':').map(Number)
  if (parts.some((p) => !Number.isFinite(p))) return Number.NaN
  while (parts.length < 3) parts.unshift(0)
  return days * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2]
}

/** Output of `ps -A -o pid=,ppid=,rss=,time=`. Lines that do not fit are skipped. */
export function parsePsTable(out: string): ProcRow[] {
  const rows: ProcRow[] = []
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line)
    if (!m) continue
    const cpuSeconds = parseCpuTime(m[4])
    if (Number.isFinite(cpuSeconds)) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), rssKiB: Number(m[3]), cpuSeconds })
  }
  return rows
}

/** Adds up each root process with all of its descendants. */
export function sumTrees(rows: ProcRow[], roots: number[]): Map<number, ProcessUsage> {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const children = new Map<number, number[]>()
  for (const r of rows) (children.get(r.ppid) ?? children.set(r.ppid, []).get(r.ppid)!).push(r.pid)
  const out = new Map<number, ProcessUsage>()
  for (const root of roots) {
    if (!byPid.has(root)) continue
    const total: ProcessUsage = { cpuSeconds: 0, rssKiB: 0, processes: 0 }
    const seen = new Set<number>()
    const stack = [root]
    while (stack.length) {
      const pid = stack.pop()!
      if (seen.has(pid)) continue
      seen.add(pid)
      const r = byPid.get(pid)
      if (!r) continue
      total.cpuSeconds += r.cpuSeconds
      total.rssKiB += r.rssKiB
      total.processes++
      stack.push(...(children.get(pid) ?? []))
    }
    out.set(root, total)
  }
  return out
}

function run(file: string, args: string[], timeout = 8000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
  })
}

const psSampler: UsageSampler = async (pids) => sumTrees(parsePsTable(await run('ps', ['-A', '-o', 'pid=,ppid=,rss=,time='])), pids)

/** /proc/<pid>/stat: "pid (comm) state ppid ... utime(14) stime(15) ...". The command name can hold spaces and brackets. */
export function parseProcStat(text: string, clockTicks = 100): { pid: number; ppid: number; cpuSeconds: number } | undefined {
  const open = text.indexOf('(')
  const close = text.lastIndexOf(')')
  if (open < 0 || close < open) return undefined
  const pid = Number(text.slice(0, open).trim())
  const rest = text.slice(close + 2).split(' ') // rest[0] is field 3 (state)
  const ppid = Number(rest[1])
  const utime = Number(rest[11])
  const stime = Number(rest[12])
  if (![pid, ppid, utime, stime].every(Number.isFinite)) return undefined
  return { pid, ppid, cpuSeconds: (utime + stime) / clockTicks }
}

/** "VmRSS:    123456 kB" in /proc/<pid>/status. */
export function parseProcRss(text: string): number | undefined {
  const m = /^VmRSS:\s+(\d+)\s*kB/m.exec(text)
  return m ? Number(m[1]) : undefined
}

const linuxSampler: UsageSampler = async (pids) => {
  const names = (await fs.promises.readdir('/proc')).filter((n) => /^\d+$/.test(n))
  const stats = await Promise.all(names.map((n) => fs.promises.readFile(`/proc/${n}/stat`, 'utf8').then((t) => parseProcStat(t), () => undefined)))
  const rows: ProcRow[] = []
  for (const s of stats) if (s) rows.push({ ...s, rssKiB: 0 })
  // Memory is read only for the processes that belong to a scan.
  const trees = sumTrees(rows, pids)
  if (trees.size === 0) return trees
  const wanted = new Set<number>()
  const children = new Map<number, number[]>()
  for (const r of rows) (children.get(r.ppid) ?? children.set(r.ppid, []).get(r.ppid)!).push(r.pid)
  const stack = [...trees.keys()]
  while (stack.length) {
    const pid = stack.pop()!
    if (wanted.has(pid)) continue
    wanted.add(pid)
    stack.push(...(children.get(pid) ?? []))
  }
  await Promise.all(
    [...wanted].map(async (pid) => {
      const rss = parseProcRss(await fs.promises.readFile(`/proc/${pid}/status`, 'utf8').catch(() => ''))
      const row = rows.find((r) => r.pid === pid)
      if (row && rss !== undefined) row.rssKiB = rss
    })
  )
  return sumTrees(rows, pids)
}

/** Lines of "<pid> <working set bytes> <cpu milliseconds>". */
export function parseWindowsUsage(out: string): Map<number, ProcessUsage> {
  const res = new Map<number, ProcessUsage>()
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line)
    if (m) res.set(Number(m[1]), { cpuSeconds: Number(m[3]) / 1000, rssKiB: Number(m[2]) / 1024, processes: 1 })
  }
  return res
}

const windowsSampler: UsageSampler = async (pids) => {
  const ids = pids.filter((p) => Number.isInteger(p) && p > 0).join(',')
  if (!ids) return new Map()
  const root = process.env.SystemRoot ?? 'C:\\Windows'
  const exe = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `$ErrorActionPreference='SilentlyContinue'; Get-Process -Id ${ids} | ForEach-Object { '{0} {1} {2}' -f $_.Id, $_.WorkingSet64, [int64]$_.TotalProcessorTime.TotalMilliseconds }`
  return parseWindowsUsage(await run(fs.existsSync(exe) ? exe : 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 15_000))
}

export function platformSampler(platform: NodeJS.Platform = process.platform): UsageSampler {
  if (platform === 'win32') return windowsSampler
  if (platform === 'linux') return async (pids) => linuxSampler(pids).catch(() => psSampler(pids))
  return psSampler
}

/** Logical CPU cores this application may use (it follows CPU affinity and container limits where the platform has them). */
export const cpuCores = () => Math.max(1, os.availableParallelism?.() ?? os.cpus().length ?? 1)

/** Windows starts PowerShell for every sample, so it is asked less often. */
export const sampleIntervalMs = (platform: NodeJS.Platform = process.platform) => (platform === 'win32' ? 5000 : 3000)

/** Thins a series to at most `max` points. Each point stands for a run of samples: it keeps their highest memory and average CPU. */
export function thin(points: UsagePoint[], max: number): UsagePoint[] {
  const n = points.length
  if (n <= max) return points.slice()
  const out: UsagePoint[] = []
  for (let i = 0; i < max; i++) {
    const from = Math.floor((i * n) / max)
    const to = Math.floor(((i + 1) * n) / max)
    const bucket = points.slice(from, Math.max(to, from + 1))
    const cpus = bucket.map((p) => p.cpu).filter((c): c is number => c !== undefined)
    const last = bucket[bucket.length - 1]
    out.push({ t: last.t, mem: Math.max(...bucket.map((p) => p.mem)), cpu: cpus.length ? cpus.reduce((a, b) => a + b, 0) / cpus.length : undefined, limit: last.limit })
  }
  return out
}

/** All samples of one scan, kept in memory while it is shown, thinned further if a scan runs for days. */
export class UsageHistory {
  private points: UsagePoint[] = []
  samples = 0
  peakMem = 0

  constructor(private cap = 20_000) {}

  static from(points: UsagePoint[]): UsageHistory {
    const h = new UsageHistory()
    for (const p of points) h.add(p)
    return h
  }

  add(p: UsagePoint) {
    this.points.push(p)
    this.samples++
    this.peakMem = Math.max(this.peakMem, p.mem)
    if (this.points.length > this.cap) this.points = thin(this.points, Math.floor(this.cap / 2))
  }

  get last(): UsagePoint | undefined {
    return this.points[this.points.length - 1]
  }

  series(cores: number, max = 480): UsageSeries {
    return { points: thin(this.points, max), peakMem: this.peakMem, cores, samples: this.samples }
  }

  /** Memory over the whole scan as a few values, for small charts. */
  trail(n = 40): number[] {
    return thin(this.points, n).map((p) => Math.round(p.mem))
  }
}

const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits

/** One line of usage.jsonl: {"t":ms,"m":MiB,"c":cores,"l":percent}. */
export function formatUsageLine(p: UsagePoint): string {
  return JSON.stringify({ t: p.t, m: round(p.mem, 1), ...(p.cpu !== undefined ? { c: round(p.cpu, 2) } : {}), ...(p.limit !== undefined ? { l: p.limit } : {}) })
}

export function parseUsageLine(line: string): UsagePoint | undefined {
  try {
    const o = JSON.parse(line)
    if (typeof o?.t !== 'number' || typeof o?.m !== 'number') return undefined
    return { t: o.t, mem: o.m, cpu: typeof o.c === 'number' ? o.c : undefined, limit: typeof o.l === 'number' ? o.l : undefined }
  } catch {
    return undefined
  }
}

/** Samples written so far; a scan of days leaves a file of a few megabytes, of which at most the last 8 MB are read. */
export function loadUsage(file: string): UsagePoint[] {
  try {
    const size = fs.statSync(file).size
    const limit = 8 * 1024 * 1024
    const fd = fs.openSync(file, 'r')
    try {
      const buf = Buffer.alloc(Math.min(size, limit))
      fs.readSync(fd, buf, 0, buf.length, Math.max(0, size - limit))
      const lines = buf.toString('utf8').split('\n')
      if (size > limit) lines.shift() // the first line is cut off
      return lines.map(parseUsageLine).filter((p): p is UsagePoint => !!p)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return []
  }
}
