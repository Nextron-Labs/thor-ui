import { describe, expect, it } from 'vitest'
import { NotificationTracker, type ScanNotification } from '../src/main/notifications'
import { notificationSettings } from '../src/shared/notifications'
import type { RunSummary } from '../src/shared/types'

const run = (): RunSummary => ({ config: { id: '1234', sourceHostname: 'SECRET-HOST', evidenceLabel: 'case', roots: [], targetOs: 'auto', threads: 1, mappings: [], excludePaths: [], auditTrail: false, outputDir: '/results/scan', createdAt: '2026-01-01' }, state: 'Running', counts: { Alert: 0, Warning: 0, Notice: 0 }, issueCount: 0, issueErrors: 0, infoAssessments: 0, partial: false, progress: { stale: false }, jsonPath: '/results/scan/thor.jsonl' })

it('normalizes persisted preferences and keeps notifications opt-in', () => {
  expect(notificationSettings().enabled).toBe(false)
  expect(notificationSettings({ lowDiskGiB: NaN, findingCount: Infinity })).toMatchObject({ lowDiskGiB: 5, findingCount: 1 })
})

describe('notification transitions', () => {
  it('never replays old completion events or findings and emits completion only once', () => {
    const messages: ScanNotification[] = []
    const tracker = new NotificationTracker(() => notificationSettings({ enabled: true, findingLevel: 'Alert' }), n => messages.push(n))
    const old = run(); old.state = 'Completed'; old.counts.Alert = 100
    tracker.seed([old]); tracker.update(old)
    expect(messages).toHaveLength(0)
    const live = run(); live.config.id = 'new'
    tracker.update(live)
    live.state = 'Completed with issues'; tracker.update(live); tracker.update(live)
    expect(messages).toHaveLength(1)
    expect(messages[0].body).not.toContain('SECRET-HOST')
    expect(messages[0]).toMatchObject({ runId: 'new', title: 'THOR UI - Scan completed' })
  })
  it('tracks counts by value even when the runner mutates the same summary, and only alerts on threshold crossings', () => {
    const messages: ScanNotification[] = []
    const tracker = new NotificationTracker(() => notificationSettings({ enabled: true, findingLevel: 'Warning', findingCount: 3 }), n => messages.push(n))
    const s = run(); tracker.update(s)
    s.counts.Notice = 100; tracker.update(s)
    s.counts.Warning = 2; tracker.update(s)
    expect(messages).toHaveLength(0)
    s.counts.Alert = 1; tracker.update(s); tracker.update(s)
    expect(messages).toHaveLength(1)
    s.counts.Alert = 100; tracker.update(s)
    expect(messages).toHaveLength(1)
  })
  it('deduplicates source incidents and low-disk warnings, with recovery rearming both', () => {
    const messages: ScanNotification[] = []
    const tracker = new NotificationTracker(() => notificationSettings({ enabled: true }), n => messages.push(n))
    const s = run(); tracker.update(s)
    s.sourceHealth = [{ path: '/secret-source', status: 'timeout', checkedAt: 'now' }]
    tracker.update(s); tracker.update(s)
    expect(messages).toHaveLength(1)
    expect(messages[0].body).not.toContain('/secret-source')
    s.sourceHealth[0].status = 'available'; tracker.update(s)
    s.sourceHealth[0].status = 'changed'; tracker.update(s)
    expect(messages).toHaveLength(2)
    tracker.disk('volume', undefined, s)
    tracker.disk('volume', 1024, s); tracker.disk('volume', 1000, s)
    expect(messages).toHaveLength(3)
    tracker.disk('volume', 20 * 1024 ** 3, s); tracker.disk('volume', 1000, s)
    expect(messages).toHaveLength(4)
  })
  it('honors preferences and does not notify about intentional cancellation', () => {
    const messages: ScanNotification[] = []
    let preferences = notificationSettings()
    const tracker = new NotificationTracker(() => preferences, n => messages.push(n))
    const s = run(); tracker.update(s); s.state = 'Completed'; tracker.update(s)
    expect(messages).toHaveLength(0)
    preferences = notificationSettings({ enabled: true, showHostnames: true })
    s.state = 'Running'; tracker.update(s); s.state = 'Cancelled'; tracker.update(s)
    expect(messages).toHaveLength(0)
    s.state = 'Running'; tracker.update(s); s.state = 'Failed'; tracker.update(s)
    expect(messages[0].body).toContain('SECRET-HOST')
  })
})
