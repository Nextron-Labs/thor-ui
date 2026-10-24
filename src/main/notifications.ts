import { notificationSettings } from '../shared/notifications'
import type { NotificationSettings, RunSummary } from '../shared/types'

export interface ScanNotification { runId: string; title: string; body: string }
const active = (s: RunSummary) => ['Starting', 'Running', 'Finalizing', 'Cancelling'].includes(s.state)
const count = (s: RunSummary, level: NotificationSettings['findingLevel']) => level === 'off' ? 0 : s.counts.Alert + (level !== 'Alert' ? s.counts.Warning : 0) + (level === 'Notice' ? s.counts.Notice : 0)
type Previous = { active: boolean; state: RunSummary['state']; counts: RunSummary['counts']; sourceProblems: Set<string> }
const snapshot = (s: RunSummary): Previous => ({ active: active(s), state: s.state, counts: { ...s.counts }, sourceProblems: new Set(s.sourceHealth?.filter(p => !['available', 'empty'].includes(p.status)).map(p => p.path)) })

/** Tracks transitions, not repeated updates. Restored runs seed the state without announcing old findings. */
export class NotificationTracker {
  private previous = new Map<string, Previous>()
  private diskLow = new Set<string>()
  constructor(private settings: () => NotificationSettings | undefined, private send: (n: ScanNotification) => void) {}
  seed(runs: RunSummary[]) { for (const r of runs) this.previous.set(r.config.id, snapshot(r)) }
  forget(id: string) { this.previous.delete(id) }

  private emit(s: RunSummary, title: string, body: string, prefs: NotificationSettings) {
    const name = prefs.showHostnames ? s.config.sourceHostname : `Scan ${s.config.id}`
    this.send({ runId: s.config.id, title: `THOR UI - ${title}`, body: `${name}: ${body}` })
  }

  update(s: RunSummary) {
    const p = notificationSettings(this.settings())
    const old = this.previous.get(s.config.id)
    const now = snapshot(s)
    this.previous.set(s.config.id, now)
    if (!p.enabled) return
    if (old?.active && s.state !== old.state) {
      if (p.completed && s.state.startsWith('Completed')) this.emit(s, 'Scan completed', s.state === 'Completed' ? 'Scan finished.' : 'Scan finished with issues. Review coverage.', p)
      if (p.failed && s.state === 'Failed') this.emit(s, 'Scan failed', 'Open the scan to review the error.', p)
    }
    if (p.sources && active(s) && [...now.sourceProblems].some(path => !old?.sourceProblems.has(path))) this.emit(s, 'Evidence source problem', 'A source is unavailable or changed. Coverage may be incomplete.', p)
    const previousCount = old ? count({ ...s, counts: old.counts }, p.findingLevel) : 0
    if (p.findingLevel !== 'off' && active(s) && previousCount < p.findingCount && count(s, p.findingLevel) >= p.findingCount) {
      this.emit(s, 'Finding threshold reached', `${count(s, p.findingLevel)} findings at ${p.findingLevel} level or higher.`, p)
    }
  }

  disk(key: string, bytes: number | undefined, run: RunSummary) {
    if (bytes === undefined) return
    const p = notificationSettings(this.settings())
    const limit = p.lowDiskGiB * 1024 ** 3
    if (bytes >= limit * 1.2) this.diskLow.delete(key)
    if (!p.enabled || !p.lowDisk || bytes >= limit || this.diskLow.has(key)) return
    this.diskLow.add(key)
    this.emit(run, 'Results disk space is low', `Less than ${p.lowDiskGiB} GiB remains for scan results.`, p)
  }
}
