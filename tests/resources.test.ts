import { describe, expect, it } from 'vitest'
import { autoThreads, ceilingCores, clampThreads, cpuCeiling, fairShare, oversubscribed, scansTogether } from '../src/shared/resources'

describe('thread budget', () => {
  it('keeps a thread count between one and the number of cores, and falls back to all cores for nonsense', () => {
    expect(clampThreads(0, 12)).toBe(1)
    expect(clampThreads(-3, 12)).toBe(1)
    expect(clampThreads(99, 12)).toBe(12)
    expect(clampThreads(4.9, 12)).toBe(4)
    expect(clampThreads(Number.NaN, 12)).toBe(12)
    expect(clampThreads('8', 12)).toBe(12) // not a number: the default, not a guess
    expect(clampThreads(undefined, 12)).toBe(12)
    expect(clampThreads(5, 0)).toBe(1) // a machine that reports no cores still has one
  })

  it('turns the budget into the share of the computer THOR may use', () => {
    expect(cpuCeiling(12, 12)).toBe(100) // all cores: no limit
    expect(cpuCeiling(10, 12)).toBe(83)
    expect(cpuCeiling(6, 12)).toBe(50)
    expect(cpuCeiling(15, 15)).toBe(100)
    expect(cpuCeiling(10, 15)).toBe(67)
    expect(cpuCeiling(40, 12)).toBe(100) // a budget above the core count cannot exceed the machine
  })

  it('never goes below the 15 % THOR clips the limit to', () => {
    expect(cpuCeiling(1, 12)).toBe(15) // 8 % would be clipped by THOR anyway; ask for what it will actually do
    expect(cpuCeiling(1, 64)).toBe(15)
    expect(cpuCeiling(2, 15)).toBe(15)
    expect(cpuCeiling(3, 15)).toBe(20)
  })

  it('expresses a limit in cores for display', () => {
    expect(ceilingCores(50, 12)).toBe(6)
    expect(ceilingCores(100, 15)).toBe(15)
    expect(ceilingCores(-5, 15)).toBe(0)
  })

  it('splits a budget evenly for explanations', () => {
    expect(fairShare(10, 2)).toBe(5)
    expect(fairShare(10, 3)).toBeCloseTo(3.33, 2)
    expect(fairShare(10, 0)).toBe(10)
  })

  it('reports oversubscription only when the scans have more threads than the cores', () => {
    expect(oversubscribed([10, 10], 12)).toEqual({ threads: 20, cores: 12, scans: 2 })
    expect(oversubscribed([6, 6], 12)).toBeUndefined() // exactly all cores is full, not over
    expect(oversubscribed([12], 12)).toBeUndefined()
    expect(oversubscribed([], 12)).toBeUndefined()
  })
})

describe('the share of the budget a scan starts with', () => {
  it('counts the scans that will run with it, up to the limit of scans at a time', () => {
    expect(scansTogether({ running: 1, waiting: 0, maxConcurrent: 3 })).toBe(1)
    expect(scansTogether({ running: 2, waiting: 3, maxConcurrent: 3 })).toBe(3)
    // A workflow that runs three items at once: its first scan counts the two still preparing.
    expect(scansTogether({ running: 1, waiting: 0, maxConcurrent: 4, hint: 3, batch: 1 })).toBe(3)
    // Its items come on top of other scans, not instead of them.
    expect(scansTogether({ running: 2, waiting: 0, maxConcurrent: 4, hint: 3, batch: 1 })).toBe(4)
    expect(scansTogether({ running: 3, waiting: 0, maxConcurrent: 4, hint: 3, batch: 3 })).toBe(3)
    // File scan mode runs one scan at a time.
    expect(scansTogether({ running: 1, waiting: 4, maxConcurrent: 4, hint: 3, alone: true })).toBe(1)
  })

  it('divides the budget, at least one thread each, never more than the cores', () => {
    expect(autoThreads(15, 15, 1)).toBe(15)
    expect(autoThreads(15, 15, 3)).toBe(5)
    expect(autoThreads(15, 15, 2)).toBe(7)
    expect(autoThreads(4, 15, 6)).toBe(1)
    expect(autoThreads(99, 8, 2)).toBe(4)
  })
})
