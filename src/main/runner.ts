import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import type { FindingRow, IssueRow, RunConfig, RunState, RunSummary, Settings, Severity } from '../shared/types'
import { buildArgs, redactedCommand, runPaths } from './args'
import { classify } from './events'
import { findBinary } from './thor'
import { JsonlTailer } from './tailer'
import { idleProgress, markStale } from './progress'

const ACTIVE: RunState[] = ['Starting', 'Running', 'Finalizing', 'Cancelling']
const SEV_ORDER: Record<Severity, number> = { Alert: 0, Warning: 1, Notice: 2 }

interface Handle {
  summary: RunSummary
  findings: FindingRow[]
  issues: IssueRow[]
  tailer?: JsonlTailer
  child?: ChildProcess
  timer?: NodeJS.Timeout
  watcher?: fs.FSWatcher
  seq: number
  issueSeq: number
  /** THOR's final "Thor Scan finished" message was seen in the log (verified on 11.0.0-dev.260609). */
  sawFinished?: boolean
  killTimer?: NodeJS.Timeout
}

export interface FindingQuery {
  search?: string
  severity?: Severity | 'all'
  offset: number
  limit: number
}

export class RunManager extends EventEmitter {
  private runs = new Map<string, Handle>()
  private queue: string[] = []

  constructor(private getSettings: () => Settings) {
    super()
  }

  list(): RunSummary[] {
    return [...this.runs.values()].map((h) => h.summary).sort((a, b) => b.config.createdAt.localeCompare(a.config.createdAt))
  }

  get(id: string) {
    return this.runs.get(id)?.summary
  }

  command(id: string): string | undefined {
    const h = this.runs.get(id)
    if (!h) return
    return redactedCommand(findBinary(this.getSettings().thorDir) ?? 'thor', h.summary.config)
  }

  activeCount() {
    return [...this.runs.values()].filter((h) => ACTIVE.includes(h.summary.state)).length
  }

  /** Reload persisted runs; anything that was active when the app closed is Interrupted. */
  async restore(dirs: string[]) {
    for (const d of dirs) {
      try {
        const { extraIssues = [], ...s }: RunSummary & { extraIssues?: IssueRow[] } = JSON.parse(fs.readFileSync(path.join(d, 'run.json'), 'utf8'))
        // Counts and log-derived issues are rebuilt from the persisted log; only process/launcher issues are stored.
        s.counts = { Alert: 0, Warning: 0, Notice: 0 }
        s.issueCount = 0
        if (ACTIVE.includes(s.state) || s.state === 'Queued') {
          s.state = 'Interrupted'
          s.partial = true
        }
        s.progress = { ...idleProgress(), stale: true }
        const h = this.newHandle(s)
        for (const i of extraIssues) this.addIssue(h, i)
        await this.replay(h)
        this.persist(h)
      } catch {
        /* skip unreadable manifests */
      }
    }
  }

  private newHandle(summary: RunSummary): Handle {
    const h: Handle = { summary, findings: [], issues: [], seq: 0, issueSeq: 0 }
    this.runs.set(summary.config.id, h)
    return h
  }

  private async replay(h: Handle) {
    const t = this.makeTailer(h)
    await t.poll()
    this.recount(h)
  }

  enqueue(cfg: RunConfig): RunSummary {
    buildArgs(cfg) // throws on invalid scope before anything is created
    fs.mkdirSync(cfg.outputDir, { recursive: true })
    const summary: RunSummary = {
      config: cfg,
      state: 'Queued',
      counts: { Alert: 0, Warning: 0, Notice: 0 },
      issueCount: 0,
      partial: false,
      progress: idleProgress(),
      jsonPath: runPaths(cfg).jsonl
    }
    const h = this.newHandle(summary)
    this.queue.push(cfg.id)
    this.persist(h)
    this.pump()
    return summary
  }

  private threadsInUse() {
    return [...this.runs.values()].filter((h) => ACTIVE.includes(h.summary.state)).reduce((n, h) => n + h.summary.config.threads, 0)
  }

  /** Admit queued runs while both the concurrency limit and the thread budget allow. */
  private pump() {
    const s = this.getSettings()
    while (this.queue.length) {
      const id = this.queue[0]
      const h = this.runs.get(id)
      if (!h || h.summary.state !== 'Queued') {
        this.queue.shift()
        continue
      }
      const fits = this.activeCount() < s.maxConcurrent && (this.activeCount() === 0 || this.threadsInUse() + h.summary.config.threads <= s.threadBudget)
      if (!fits) break
      this.queue.shift()
      this.start(h)
    }
  }

  private makeTailer(h: Handle) {
    h.tailer = new JsonlTailer(h.summary.jsonPath, {
      onRecord: (obj) => this.onRecord(h, obj),
      onMalformed: (raw, off) =>
        this.addIssue(h, { origin: 'parser', level: 'Warning', message: `Malformed JSON record at byte ${off}`, detail: raw.slice(0, 500), time: new Date().toISOString() })
    })
    return h.tailer
  }

  private onRecord(h: Handle, obj: unknown) {
    const ev = classify(obj)
    if (ev.kind === 'info' && ev.module === 'Report' && ev.message === 'Thor Scan finished') h.sawFinished = true
    // On SIGINT THOR logs an Error from SignalHandler. When the user asked for the cancel, it is expected, not a scan issue.
    if (ev.kind === 'issue' && ev.row.module === 'SignalHandler' && h.summary.state === 'Cancelling') return
    if (ev.kind === 'finding') {
      h.findings.push({ ...ev.row, seq: h.seq++ })
      h.summary.counts[ev.row.severity]++
    } else if (ev.kind === 'issue') {
      this.addIssue(h, ev.row)
    }
    this.markDirty(h)
  }

  private addIssue(h: Handle, row: Omit<IssueRow, 'seq'>) {
    h.issues.push({ ...row, seq: h.issueSeq++ })
    h.summary.issueCount = h.issues.length
    this.markDirty(h)
  }

  private recount(h: Handle) {
    h.summary.issueCount = h.issues.length
  }

  private dirty = new Set<Handle>()
  private flushTimer?: NodeJS.Timeout
  private markDirty(h: Handle) {
    this.dirty.add(h)
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      for (const d of this.dirty) this.emit('update', d.summary)
      this.dirty.clear()
    }, 250)
  }

  private setState(h: Handle, state: RunState) {
    h.summary.state = state
    this.persist(h)
    this.emit('update', h.summary)
  }

  private persist(h: Handle) {
    try {
      fs.writeFileSync(path.join(h.summary.config.outputDir, 'run.json'), JSON.stringify({ ...h.summary, extraIssues: h.issues.filter((i) => i.origin === 'process' || i.origin === 'launcher') }, null, 2))
    } catch {
      /* output dir may be gone */
    }
  }

  private start(h: Handle) {
    const cfg = h.summary.config
    const bin = findBinary(this.getSettings().thorDir)
    h.summary.startedAt = new Date().toISOString()
    this.setState(h, 'Starting')
    if (!bin) return this.fail(h, 'THOR executable not found. Check the THOR folder in Settings.')
    const out = fs.createWriteStream(runPaths(cfg).stdout, { flags: 'a' })
    let child: ChildProcess
    try {
      child = spawn(bin, buildArgs(cfg), { cwd: this.getSettings().thorDir, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e: any) {
      return this.fail(h, `Could not launch THOR: ${e.message}`)
    }
    h.child = child
    // Always drain both pipes, including during startup and cancellation.
    child.stdout?.pipe(out, { end: false })
    child.stderr?.pipe(out, { end: false })
    const tailer = this.makeTailer(h)
    const poll = () => tailer.poll().catch((e) => this.addIssue(h, { origin: 'parser', level: 'Warning', message: `Log read error: ${e.message}`, time: new Date().toISOString() }))
    h.timer = setInterval(() => {
      poll()
      markStale(h.summary.progress)
    }, 1000)
    try {
      h.watcher = fs.watch(cfg.outputDir, () => poll()) // hint only; the timer reconciles
    } catch {
      /* optional */
    }
    child.once('spawn', () => {
      if (h.summary.state === 'Starting') this.setState(h, 'Running')
    })
    child.once('error', (e) => this.addIssue(h, { origin: 'launcher', level: 'Error', message: `Process error: ${e.message}`, time: new Date().toISOString() }))
    child.once('close', async (code) => {
      out.end()
      if (h.timer) clearInterval(h.timer)
      h.watcher?.close()
      if (h.killTimer) clearTimeout(h.killTimer)
      const wasCancelling = h.summary.state === 'Cancelling'
      this.setState(h, 'Finalizing')
      await poll()
      if (tailer.partial.trim()) {
        this.addIssue(h, { origin: 'parser', level: 'Warning', message: 'Log ends with an incomplete record', detail: tailer.partial.slice(0, 500), time: new Date().toISOString() })
      }
      h.child = undefined
      h.summary.exitCode = code
      h.summary.endedAt = new Date().toISOString()
      if (fs.existsSync(runPaths(cfg).html)) h.summary.reportPath = runPaths(cfg).html
      h.summary.progress = { ...h.summary.progress, stale: true }
      const hardIssues = h.issues.some((i) => i.level === 'Error' || i.origin !== 'thor')
      if (wasCancelling) {
        h.summary.partial = true
        this.setState(h, 'Cancelled')
      } else if (code !== 0) {
        h.summary.partial = h.findings.length > 0
        if (h.issues.length === 0) {
          this.addIssue(h, { origin: 'process', level: 'Error', message: `THOR exited with code ${code}. See process-output.txt.`, time: new Date().toISOString() })
        }
        this.setState(h, 'Failed')
      } else {
        if (!h.sawFinished) {
          this.addIssue(h, { origin: 'process', level: 'Warning', message: 'THOR exited normally but its log has no completion message; results may be incomplete.', time: new Date().toISOString() })
        }
        this.setState(h, h.issues.length > 0 || hardIssues ? 'Completed with issues' : 'Completed')
      }
      this.pump()
    })
  }

  private fail(h: Handle, msg: string) {
    this.addIssue(h, { origin: 'launcher', level: 'Error', message: msg, time: new Date().toISOString() })
    h.summary.endedAt = new Date().toISOString()
    this.setState(h, 'Failed')
    this.pump()
  }

  /** Cancel one run. Queued runs are dropped; running ones get a graceful signal first. */
  cancel(id: string) {
    const h = this.runs.get(id)
    if (!h) return
    if (h.summary.state === 'Queued') {
      this.queue = this.queue.filter((q) => q !== id)
      h.summary.endedAt = new Date().toISOString()
      return this.setState(h, 'Cancelled')
    }
    if (!h.child || !['Starting', 'Running'].includes(h.summary.state)) return
    this.setState(h, 'Cancelling')
    // SIGINT is THOR's graceful path on unix (report finalisation unverified). Windows has no equivalent for child
    // processes, so kill() terminates; escalate on timeout everywhere.
    h.child.kill(process.platform === 'win32' ? undefined : 'SIGINT')
    h.killTimer = setTimeout(() => h.child?.kill('SIGTERM'), 15_000)
  }

  cancelAll() {
    for (const id of this.runs.keys()) this.cancel(id)
  }

  findings(id: string, q: FindingQuery): { rows: FindingRow[]; filtered: number } {
    const h = this.runs.get(id)
    if (!h) return { rows: [], filtered: 0 }
    const needle = q.search?.trim().toLowerCase()
    let rows = h.findings
    if (q.severity && q.severity !== 'all') rows = rows.filter((r) => r.severity === q.severity)
    if (needle) {
      rows = rows.filter((r) => `${r.message}\n${r.path ?? ''}\n${r.module}\n${r.ruleNames.join('\n')}`.toLowerCase().includes(needle))
    }
    const sorted = [...rows].sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || (b.score ?? -1) - (a.score ?? -1) || a.seq - b.seq)
    return { rows: sorted.slice(q.offset, q.offset + q.limit), filtered: sorted.length }
  }

  issues(id: string): IssueRow[] {
    return this.runs.get(id)?.issues ?? []
  }
}
