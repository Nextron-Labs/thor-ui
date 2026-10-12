import { describe, expect, it } from 'vitest'
import { areaPath, coreTicks, formatClock, linePath, memoryAxis, nearestIndex, niceTicks, scaleLinear, stepPath, timeTicks } from '../src/shared/chart'

describe('chart scales and paths', () => {
  it('maps a domain onto a range, and puts a degenerate domain in the middle', () => {
    const y = scaleLinear([0, 100], [200, 0])
    expect(y(0)).toBe(200)
    expect(y(100)).toBe(0)
    expect(y(25)).toBe(150)
    expect(scaleLinear([5, 5], [0, 10])(5)).toBe(5)
  })

  it('writes line, area and step paths', () => {
    expect(linePath([[0, 10], [5.25, 20.04]])).toBe('M0 10 L5.3 20')
    expect(linePath([])).toBe('')
    expect(areaPath([[0, 10], [10, 4]], 20)).toBe('M0 10 L10 4 L10 20 L0 20 Z')
    expect(areaPath([], 20)).toBe('')
    // a limit that changes at the second point holds its old value until then
    expect(stepPath([[0, 5], [10, 8]], 20)).toBe('M0 5 L10 5 L10 8 L20 8')
    expect(stepPath([[0, 5]], 20)).toBe('M0 5 L20 5')
  })

  it('finds the sample nearest to a position', () => {
    const xs = [0, 10, 20, 40]
    expect(nearestIndex(xs, -5)).toBe(0)
    expect(nearestIndex(xs, 4)).toBe(0)
    expect(nearestIndex(xs, 6)).toBe(1)
    expect(nearestIndex(xs, 15)).toBe(1) // a tie goes to the earlier sample
    expect(nearestIndex(xs, 31)).toBe(3)
    expect(nearestIndex(xs, 99)).toBe(3)
    expect(nearestIndex([], 1)).toBe(-1)
  })
})

describe('axis ticks', () => {
  it('picks round steps that cover the maximum', () => {
    expect(niceTicks(7.2, 4)).toEqual({ ticks: [0, 2, 4, 6, 8], max: 8 })
    expect(niceTicks(15, 5)).toEqual({ ticks: [0, 5, 10, 15], max: 15 })
    expect(niceTicks(1.37, 4)).toEqual({ ticks: [0, 0.5, 1, 1.5], max: 1.5 })
    expect(niceTicks(0).ticks.length).toBeGreaterThanOrEqual(2) // an empty chart still has an axis
  })

  it('gives a core axis whole-number ticks that end at or below the core count', () => {
    expect(coreTicks(4)).toEqual([0, 1, 2, 3, 4])
    expect(coreTicks(12)).toEqual([0, 4, 8, 12])
    expect(coreTicks(15)).toEqual([0, 4, 8, 12])
    expect(coreTicks(16)).toEqual([0, 4, 8, 12, 16])
    expect(coreTicks(64).length).toBeLessThanOrEqual(7)
    expect(coreTicks(1)).toEqual([0, 1])
  })

  it('labels memory in megabytes below a gigabyte and in gigabytes above', () => {
    const small = memoryAxis(412)
    expect(small.max).toBeGreaterThanOrEqual(412)
    expect(small.format(250)).toBe('250 MB')
    const big = memoryAxis(3100)
    expect(big.max).toBeGreaterThanOrEqual(3100)
    expect(big.ticks[0]).toBe(0)
    expect(big.format(1024)).toBe('1 GB')
    expect(big.format(1536)).toBe('1.5 GB')
    expect(big.ticks.every((t) => Number.isInteger(t / 512))).toBe(true) // whole or half gigabytes
  })

  it('puts time ticks on round clock times, a handful per chart', () => {
    const t0 = new Date(2026, 9, 12, 14, 3, 20).getTime() // local time
    const t1 = new Date(2026, 9, 12, 14, 41, 5).getTime()
    const ticks = timeTicks(t0, t1, 5)
    expect(ticks.length).toBeGreaterThanOrEqual(2)
    expect(ticks.length).toBeLessThanOrEqual(6)
    for (const t of ticks) {
      expect(t).toBeGreaterThanOrEqual(t0)
      expect(t).toBeLessThanOrEqual(t1)
      expect(new Date(t).getMinutes() % 5).toBe(0) // on 5, 10 or 15 minute marks
      expect(new Date(t).getSeconds()).toBe(0)
    }
    expect(timeTicks(t0, t0)).toEqual([t0])
  })

  it('formats clock times, with seconds for short spans and the date for long ones', () => {
    const t = new Date(2026, 9, 12, 14, 5, 9).getTime()
    expect(formatClock(t, 5 * 60_000)).toBe('14:05:09')
    expect(formatClock(t, 60 * 60_000)).toBe('14:05')
    expect(formatClock(t, 2 * 24 * 3600_000)).toMatch(/\b14:05$/)
    expect(formatClock(t, 2 * 24 * 3600_000)).toMatch(/12/) // carries the day
    expect(formatClock(t, 60 * 60_000, true)).toBe('14:05:09')
  })
})
