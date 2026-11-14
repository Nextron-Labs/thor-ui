import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { PreparedScan } from '../../src/main/scanPrepare'
import { parseRoot } from '../../src/shared/scanForm'
import type { ScanService } from '../../src/main/workflows/engine'
import type { IssueRow, RunConfig, RunState, RunSummary, ScanDraft, ScanOrigin } from '../../src/shared/types'

// SIMULATED scans for workflow tests: a scan "runs" for a few milliseconds, writes thor.html and thor.jsonl into its results folder and
// ends in the state the test chose. Like the real scan queue it announces every state, the terminal one after the results are written.

export interface ScanPlan {
  state: RunState
  ms?: number
  partial?: boolean
  error?: string
}

const TERMINAL: RunState[] = ['Completed', 'Completed with issues', 'Failed', 'Cancelled', 'Interrupted']

export class FakeScans implements ScanService {
  scans = new Map<string, RunSummary>()
  enqueued: RunConfig[] = []
  private listeners = new Set<(s: RunSummary) => void>()
  private timers = new Map<string, NodeJS.Timeout>()
  private issueRows = new Map<string, IssueRow[]>()
  /** What the next scans do, in order; then `fallback`. */
  plans: ScanPlan[] = []
  fallback: ScanPlan = { state: 'Completed', ms: 30 }
  /** Replies of prepare(), in order: a wait, or issues. */
  prepareReplies: Partial<Pick<PreparedScan, 'wait' | 'issues'>>[] = []

  constructor(private results: string) {}

  async prepare(draft: ScanDraft, origin: ScanOrigin): Promise<PreparedScan> {
    const id = crypto.randomBytes(4).toString('hex')
    const reply = this.prepareReplies.shift() ?? {}
    // Like prepareScan: THOR's :NOWALK suffix is kept apart from the directory, which has to exist.
    const roots = draft.roots.map(parseRoot)
    const missing = roots.filter((r) => !fs.existsSync(r.path)).map((r) => ({ field: 'roots' as const, message: `Source unavailable: ${r.path}.` }))
    const config: RunConfig = {
      id,
      mode: 'lab',
      evidenceLabel: draft.sourceHostname,
      sourceHostname: draft.sourceHostname,
      roots,
      mappings: draft.mappings,
      targetOs: draft.targetOs,
      threads: 1,
      excludePaths: draft.excludePaths,
      auditTrail: false,
      outputDir: path.join(this.results, `${draft.sourceHostname.replace(/[^\w.-]+/g, '_')}_${id}`),
      createdAt: new Date().toISOString(),
      origin
    }
    return { config, issues: reply.issues ?? (reply.wait ? [{ field: 'license', message: reply.wait }] : missing), ...(reply.wait ? { wait: reply.wait } : {}) }
  }

  enqueue(cfg: RunConfig): RunSummary {
    fs.mkdirSync(cfg.outputDir, { recursive: true })
    this.enqueued.push(cfg)
    const plan = this.plans.shift() ?? this.fallback
    const s: RunSummary = {
      config: cfg,
      state: 'Queued',
      counts: { Alert: 0, Warning: 0, Notice: 0 },
      issueCount: 0,
      issueErrors: 0,
      infoAssessments: 0,
      partial: false,
      progress: { stale: false },
      jsonPath: path.join(cfg.outputDir, 'thor.jsonl')
    }
    this.scans.set(cfg.id, s)
    this.emit(s)
    this.timers.set(
      cfg.id,
      setTimeout(() => {
        s.state = 'Running'
        s.startedAt = new Date().toISOString()
        s.launch = { binary: 'thor', args: [] }
        this.emit(s)
        this.timers.set(
          cfg.id,
          setTimeout(() => {
            fs.writeFileSync(path.join(cfg.outputDir, 'thor.html'), `<html>${cfg.sourceHostname}</html>`)
            fs.writeFileSync(path.join(cfg.outputDir, 'thor.jsonl'), '{}\n')
            s.reportPath = path.join(cfg.outputDir, 'thor.html')
            s.counts = { Alert: 2, Warning: 1, Notice: 0 }
            s.partial = !!plan.partial
            if (plan.error) this.issueRows.set(cfg.id, [{ seq: 1, origin: 'launcher', level: 'Error', message: plan.error, time: new Date().toISOString() }])
            this.finish(s, plan.state)
          }, plan.ms ?? 30)
        )
      }, 5)
    )
    return s
  }

  private finish(s: RunSummary, state: RunState) {
    s.state = 'Finalizing'
    this.emit(s)
    s.state = state
    s.endedAt = new Date().toISOString()
    this.emit(s)
  }

  get(id: string) {
    return this.scans.get(id)
  }

  issues(id: string) {
    return this.issueRows.get(id) ?? []
  }

  cancel(id: string) {
    const s = this.scans.get(id)
    if (!s || TERMINAL.includes(s.state)) return
    clearTimeout(this.timers.get(id))
    s.state = 'Cancelling'
    this.emit(s)
    setTimeout(() => this.finish(s, 'Cancelled'), 10)
  }

  /** A scan that ends without the workflow asking, e.g. cancelled on the Scans page. */
  cancelFromOutside(id: string) {
    this.cancel(id)
  }

  subscribe(listener: (s: RunSummary) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(s: RunSummary) {
    for (const l of this.listeners) l({ ...s })
  }

  stopAll() {
    for (const t of this.timers.values()) clearTimeout(t)
  }
}
