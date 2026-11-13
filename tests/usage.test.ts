import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  formatUsageLine,
  loadUsage,
  parseCpuTime,
  parseProcRss,
  parseProcStat,
  parsePsTable,
  parseUsageLine,
  parseWindowsUsage,
  platformSampler,
  sampleIntervalMs,
  sumTrees,
  thin,
  UsageHistory
} from '../src/main/usage'
import type { UsagePoint } from '../src/shared/types'
import { tempDir } from './helpers/temp'

describe('reading process tables', () => {
  it('reads the CPU time formats of ps (macOS lets the minutes pass 59) and PowerShell', () => {
    expect(parseCpuTime('0:12.34')).toBeCloseTo(12.34)
    expect(parseCpuTime('125:30.12')).toBeCloseTo(7530.12)
    expect(parseCpuTime('1:02:03.45')).toBeCloseTo(3723.45)
    expect(parseCpuTime('2-03:04:05')).toBe(2 * 86400 + 3 * 3600 + 4 * 60 + 5)
    expect(parseCpuTime('00:00:07')).toBe(7)
    expect(parseCpuTime('n/a')).toBeNaN()
  })

  it('parses `ps -A -o pid=,ppid=,rss=,time=` and skips lines that do not fit', () => {
    // Real macOS output, shortened.
    const rows = parsePsTable('    1     0  12000  10:33.21\n  100     1   2112   0:00.43\n26058 26057 2897152  3:12.08\nnot a row\n\n')
    expect(rows).toEqual([
      { pid: 1, ppid: 0, rssKiB: 12000, cpuSeconds: 633.21 },
      { pid: 100, ppid: 1, rssKiB: 2112, cpuSeconds: 0.43 },
      { pid: 26058, ppid: 26057, rssKiB: 2897152, cpuSeconds: 192.08 }
    ])
  })

  it('adds up a process with everything it started, and ignores the rest', () => {
    const rows = [
      { pid: 10, ppid: 1, cpuSeconds: 5, rssKiB: 1000 },
      { pid: 11, ppid: 10, cpuSeconds: 2, rssKiB: 300 },
      { pid: 12, ppid: 11, cpuSeconds: 1, rssKiB: 50 },
      { pid: 20, ppid: 1, cpuSeconds: 99, rssKiB: 9999 },
      { pid: 30, ppid: 30, cpuSeconds: 1, rssKiB: 1 } // a process that is its own parent must not loop forever
    ]
    const t = sumTrees(rows, [10, 30, 77])
    expect(t.get(10)).toEqual({ cpuSeconds: 8, rssKiB: 1350, processes: 3 })
    expect(t.get(30)).toEqual({ cpuSeconds: 1, rssKiB: 1, processes: 1 })
    expect(t.has(77)).toBe(false) // gone
  })

  it('reads /proc files, including a command name with spaces and brackets', () => {
    const stat = '1234 (my (odd) proc) S 1 1234 1234 0 -1 4194560 100 0 0 0 250 50 0 0 20 0 1 0 12345 123456 789 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 3 0 0 0 0 0'
    expect(parseProcStat(stat)).toEqual({ pid: 1234, ppid: 1, cpuSeconds: 3 })
    expect(parseProcStat(stat, 1000)?.cpuSeconds).toBeCloseTo(0.3)
    expect(parseProcStat('garbage')).toBeUndefined()
    expect(parseProcRss('Name:\tthor\nVmPeak:\t  900000 kB\nVmRSS:\t  123456 kB\nThreads:\t12\n')).toBe(123456)
    expect(parseProcRss('Name:\tkthreadd\n')).toBeUndefined() // kernel threads have no memory line
  })

  it('reads the Windows sampler output', () => {
    const m = parseWindowsUsage('1234 2884096000 123456\r\n5678 1048576 10\r\nWarning: something\r\n')
    expect(m.get(1234)).toEqual({ cpuSeconds: 123.456, rssKiB: 2816500, processes: 1 })
    expect(m.get(5678)?.rssKiB).toBe(1024)
    expect(m.size).toBe(2)
  })

  it('asks Windows less often because every sample starts PowerShell', () => {
    expect(sampleIntervalMs('win32')).toBeGreaterThan(sampleIntervalMs('linux'))
  })
})

const pts = (n: number, f: (i: number) => Partial<UsagePoint> = () => ({})): UsagePoint[] => Array.from({ length: n }, (_, i) => ({ t: 1000 * i, mem: 100 + i, cpu: 1, ...f(i) }))

describe('usage history', () => {
  it('thins long series but keeps the highest memory of every stretch and the last sample', () => {
    const series = pts(1000, (i) => ({ mem: i === 503 ? 9000 : 100, cpu: i % 2 ? 2 : 4 }))
    const t = thin(series, 100)
    expect(t).toHaveLength(100)
    expect(Math.max(...t.map((p) => p.mem))).toBe(9000) // the peak is never averaged away
    expect(t.at(-1)!.t).toBe(999_000)
    expect(t[0].cpu).toBeCloseTo(3)
    expect(thin(pts(5), 100)).toHaveLength(5)
  })

  it('keeps the peak and the sample count when a scan outlives its in-memory cap', () => {
    const h = new UsageHistory(100)
    for (const p of pts(1000, (i) => ({ mem: i === 10 ? 5000 : 100 }))) h.add(p)
    expect(h.samples).toBe(1000)
    expect(h.peakMem).toBe(5000)
    const s = h.series(15)
    expect(s.cores).toBe(15)
    expect(s.points.length).toBeLessThanOrEqual(100)
    expect(Math.max(...s.points.map((p) => p.mem))).toBe(5000)
    expect(s.points.at(-1)!.t).toBe(999_000)
    expect(h.trail(10)).toHaveLength(10)
  })

  it('round-trips the usage file format and tolerates damaged lines', () => {
    const p: UsagePoint = { t: 1791821234567, mem: 2713.4567, cpu: 5.2123, limit: 83 }
    expect(formatUsageLine(p)).toBe('{"t":1791821234567,"m":2713.5,"c":5.21,"l":83}')
    expect(parseUsageLine(formatUsageLine(p))).toEqual({ t: 1791821234567, mem: 2713.5, cpu: 5.21, limit: 83 })
    expect(parseUsageLine(formatUsageLine({ t: 1, mem: 2 }))).toEqual({ t: 1, mem: 2, cpu: undefined, limit: undefined })
    expect(parseUsageLine('{"t":1}')).toBeUndefined()
    expect(parseUsageLine('{"t":1,"m":')).toBeUndefined()
  })

  it('loads the samples of a scan from its file, including after an interrupted write', () => {
    const file = path.join(tempDir('usage-'), 'usage.jsonl')
    fs.writeFileSync(file, [formatUsageLine({ t: 1, mem: 10 }), formatUsageLine({ t: 2, mem: 20, cpu: 1.5 }), '{"t":3,"m":3'].join('\n'))
    expect(loadUsage(file).map((p) => p.mem)).toEqual([10, 20])
    expect(loadUsage(path.join(path.dirname(file), 'missing.jsonl'))).toEqual([])
  })
})

describe('measuring real processes', () => {
  it('measures this process: CPU time grows with work, memory is plausible', async () => {
    const sample = platformSampler()
    const a = (await sample([process.pid])).get(process.pid)!
    expect(a.rssKiB).toBeGreaterThan(10_000)
    expect(a.processes).toBeGreaterThanOrEqual(1)
    const end = Date.now() + 400
    while (Date.now() < end) Math.sqrt(Math.random()) // burn CPU
    const b = (await sample([process.pid])).get(process.pid)!
    expect(b.cpuSeconds).toBeGreaterThan(a.cpuSeconds)
  })

  // A shell and its children: POSIX only.
  it.skipIf(process.platform === 'win32')('includes the processes a scan starts and reports a process that is gone as absent', async () => {
    // Its own process group, so the cleanup ends exactly the processes this test started.
    const child = spawn('sh', ['-c', 'sleep 5 & sleep 5'], { stdio: 'ignore', detached: true })
    try {
      await new Promise((r) => setTimeout(r, 400))
      const t = (await platformSampler()([child.pid!])).get(child.pid!)!
      expect(t.processes).toBeGreaterThanOrEqual(2) // the shell and its sleeps
    } finally {
      process.kill(-child.pid!, 'SIGKILL')
    }
    await new Promise((r) => child.once('exit', r))
    expect((await platformSampler()([child.pid!])).has(child.pid!)).toBe(false)
  })
})
