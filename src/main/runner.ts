import type { ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { showFlags, thorSaid } from '../shared/customFlags'
import type { FilterSet } from '../shared/filterSet'
import { checkRule, MAX_RULES_OFF, parseRuleKey, ruleKey, ruleOf } from '../shared/rules'
import { filterKey, MAX_FILTERS, searchTerms } from '../shared/triage'
import { formatBytes, formatDuration } from '../shared/format'
import { ALREADY_RUNNING, runsAlone } from '../shared/mode'
import { autoThreads, clampThreads, cpuCeiling, scansTogether } from '../shared/resources'
import { toLevels } from '../shared/workers'
import type {
  AddFilterResult,
  DeactivatedRule,
  CrossScanQuery,
  CrossScanResult,
  ExclusionFilter,
  FilterImportPreview,
  FilterImportResult,
  NoteState,
  FindingDetail,
  FindingPage,
  FindingQuery,
  IssueRow,
  ProgressDetail,
  ReasonsPage,
  RuleChangeResult,
  RuleDetail,
  RuleList,
  RunActionResult,
  RunConfig,
  RunDiagnostics,
  RunResources,
  RunState,
  RunSummary,
  UnreadableScan,
  Settings,
  SkipResult,
  SourceHealth,
  TriageState,
  UsageSeries,
  WorkersSnapshot
} from '../shared/types'
import { buildArgs, expandedValues, formatCommand, formatPowerShell, redactedCommand, runPaths } from './args'
import { affectedPaths, groupIssues, type IssueGroup } from '../shared/issues'
import { CommandChannel } from './command/channel'
import { detectProtocol } from './command/protocol'
import { buildDetail, buildReasons, readRecordText, RecordCache, RecordMismatch } from './detail'
import { classify, isScanModule } from './events'
import { FindingStore, keyHash, recordKey } from './findings'
import { applyProgress, idleProgress, markStale, ProgressReader } from './progress'
import { compareSource, sourceAvailable, sourceProbe } from './sourceHealth'
import { NotesStore } from './notes'
import type { Handover } from './handover'
import { localPathFor } from './localpath'
import { checkManifest, writeManifest } from './manifest'
import { logArgOf, processExists, thorStillRuns } from './thorProcess'
import { JsonlTailer } from './tailer'
import { MAX_MARKS, newId, readTriage, writeProblem, writeTriage } from './triage'
import { commandLineProblem, findBinary, startThor, supportsCommandPipe, supportsProgressOutput } from './thor'
import { literalEnv } from './thorEnv'
import { elementName, entriesOf, snapshotFromProgress, snapshotFromStatus } from './workers'
import { cpuCores, formatUsageLine, loadUsage, platformSampler, sampleIntervalMs, UsageHistory, type ProcessUsage, type UsageSampler } from './usage'

const ACTIVE: RunState[] = ['Starting', 'Running', 'Finalizing', 'Cancelling']
/** Scan issues listed in a handover; the number of the others is given (100,000 issues made a 35 MB file). */
const HANDOVER_ISSUES = 1000
/** Occurrences per issue group sent to the page (it shows 50 and says how many more there are). */
const ISSUE_ITEMS_SHOWN = 50
/** The start of a record for a scan issue, copied: a slice would keep the whole line in memory with it. */
const excerpt = (raw: string) => Buffer.from(raw.slice(0, 500), 'utf8').toString('utf8')
const totalOf = (c?: Partial<Record<'Alert' | 'Warning' | 'Notice', number>>) => (c?.Alert ?? 0) + (c?.Warning ?? 0) + (c?.Notice ?? 0)
/** Issues this application recorded itself (not read from THOR's log), which have to be stored with the run. */
const isOwnIssue = (i: IssueRow) => i.origin === 'process' || i.origin === 'launcher' || i.origin === 'user'

/** Bytes in a folder and everything below it (symbolic links are counted, not followed). Undefined when it cannot be read. */
async function folderSize(dir: string): Promise<number | undefined> {
  const size = async (p: string): Promise<number> => {
    const st = await fs.promises.lstat(p)
    if (!st.isDirectory()) return st.size
    let sum = 0
    for (const e of await fs.promises.readdir(p)) sum += await size(path.join(p, e)).catch(() => 0)
    return sum
  }
  return size(dir).catch(() => undefined)
}

interface Handle {
  summary: RunSummary
  store: FindingStore
  issues: IssueRow[]
  tailer?: JsonlTailer
  progress?: ProgressReader
  child?: ChildProcess
  timer?: NodeJS.Timeout
  watcher?: fs.FSWatcher
  issueSeq: number
  /** THOR's final "Thor Scan finished" message was seen in the log (verified on 11.0.0-dev.260609). */
  sawFinished?: boolean
  /**
   * The end of what THOR printed itself (not its log), kept in memory. A usage error, which is how THOR says it does not accept its flags, is
   * printed and never logged, so this is the only place it can be read for the message of a scan that did not start.
   */
  outputTail?: string
  /** The user asked for this run to stop; THOR's SIGINT messages are then expected, not scan issues. */
  cancelRequested?: boolean
  killTimer?: NodeJS.Timeout
  /** Live command channel to THOR (CPU limit, stop). Absent when this THOR build has none or it could not be set up. */
  channel?: CommandChannel
  /** Samples of this scan while it runs; afterwards they are read from usage.jsonl. */
  usage: UsageHistory
  usageOut?: fs.WriteStream
  lastUsage?: { at: number; cpuSeconds: number }
  /** Tasks this application asked THOR to skip (id -> time), so they can be shown as "Skipping" and not be asked for twice. */
  skipRequested: Map<string, number>
  /** Why the saved triage decisions of this scan could not be used (see triage.ts), and why the last attempt to save them failed. */
  triageProblem?: string
  triageSaveError?: string
  /** The saved decisions exist and could not be read: they are not written over (see StoredTriage.locked). */
  triageLocked?: boolean
  sourceCheck?: Promise<boolean>
  notes?: NotesStore
  /** Why run.json could not be written the last time (reported once as a scan issue, until a write succeeds again). */
  persistError?: string
  /** Levels of findings this version does not know, each reported once (see events.ts). */
  unknownLevels?: Set<string>
  /** Failed source checks in a row, per evidence directory, and the directories reported as lost (see checkSources). */
  sourceMisses: Map<string, number>
  sourceLost: Set<string>
  /** The grouped issues as last asked for (see issueGroups). */
  groups?: { seq: number; length: number; value: IssueGroup[] }
  /** The last error reading the log, so that a log that stays unreadable is one issue, not one per poll. */
  readError?: string
  /** The end of a scan whose THOR kept running after THOR UI closed is being recorded (see endDetached). */
  ending?: boolean
}

export interface RunManagerOptions {
  /** Logical CPU cores. Defaults to the cores of this computer. */
  cores?: number
  /** Measures THOR's CPU and memory. Defaults to the sampler of this platform. */
  sampler?: UsageSampler
  sampleMs?: number
  /** false runs scans without the live command channel. */
  command?: boolean
  sourceCheck?: (path: string) => Promise<SourceHealth>
  sourceCheckMs?: number
  /**
   * The THOR folder is in use by something that must not have THOR started beside it (thor-util replacing the program and signatures):
   * queued scans wait, and are started when settingsChanged() is called after it has finished.
   */
  folderBusy?: () => boolean
  /** How often the log of a scan whose THOR kept running after THOR UI closed is read, and THOR is looked for. */
  followMs?: number
  /** How long after such a THOR has gone its record is read: the window that started it records the end within 3 s of THOR's exit. */
  followGraceMs?: number
}

export class RunManager extends EventEmitter {
  private runs = new Map<string, Handle>()
  /** THOR UI is closing: no scan starts any more (audit M-44: one started after "Cancel scans and exit" kept it open). */
  private closing = false
  /** Scan folders found at the start whose run.json could not be used, with the reason. They are listed, never written to. */
  private unreadableScans: UnreadableScan[] = []
  private queue: string[] = []
  private records = new RecordCache()

  private cores: number
  private sampler: UsageSampler

  constructor(
    private getSettings: () => Settings,
    private opts: RunManagerOptions = {}
  ) {
    super()
    this.cores = Math.max(1, opts.cores ?? cpuCores())
    this.sampler = opts.sampler ?? platformSampler()
  }

  /** The CPU budget in threads, within what this computer has. */
  budget() {
    return clampThreads(this.getSettings().threadBudget, this.cores)
  }

  /** The CPU limit (percent of the whole computer) that the budget stands for. */
  ceiling() {
    return cpuCeiling(this.budget(), this.cores)
  }

  list(): RunSummary[] {
    return [...this.runs.values()].map((h) => h.summary).sort((a, b) => b.config.createdAt.localeCompare(a.config.createdAt))
  }

  get(id: string) {
    return this.runs.get(id)?.summary
  }

  /** Scan folders whose run.json could not be used at the start, so the page can say so instead of leaving them out without a word. */
  unreadable(): UnreadableScan[] {
    return this.unreadableScans.map((u) => ({ ...u }))
  }

  /** The command THOR was started with (a preview while the scan is queued); `powershell`: written for PowerShell (see formatPowerShell). */
  command(id: string, form: 'shell' | 'powershell' = 'shell'): string | undefined {
    const h = this.runs.get(id)
    if (!h) return
    const launch = h.summary.launch
    if (launch?.binary && launch.args) return form === 'powershell' ? formatPowerShell(launch.binary, launch.args) : formatCommand(launch.binary, launch.args, process.platform, launch.env)
    // A queued scan has only a preview. Older manifests did not save their executable, so do not claim they ran today's THOR.
    const binary = h.summary.state === 'Queued' ? findBinary(this.getSettings().thorDir) ?? 'thor' : 'thor'
    return redactedCommand(binary, h.summary.config, { progressOutput: h.summary.progressFile, ...launch }, form)
  }

  activeCount() {
    return [...this.runs.values()].filter((h) => ACTIVE.includes(h.summary.state)).length
  }

  /**
   * Reload persisted runs; anything that was active when the app closed is Interrupted. A run.json that is damaged, belongs to another
   * program or was written by a newer version is listed as unreadable (see unreadable()) and never written to. A record is written back
   * only when its state changed; everything else here is derived from the folder again at every start.
   */
  async restore(dirs: string[], onProgress?: (done: number, total: number) => void) {
    let done = 0
    for (const d of dirs) {
      if (done > 0) onProgress?.(done, dirs.length)
      done++
      let text: string
      try {
        text = fs.readFileSync(path.join(d, 'run.json'), 'utf8')
      } catch (e: any) {
        this.unreadableScans.push({ dir: d, reason: `its run.json cannot be read (${e?.code ?? e?.message ?? e})` })
        continue
      }
      const checked = checkManifest(text)
      if (!checked.ok) {
        this.unreadableScans.push({ dir: d, reason: checked.reason })
        continue
      }
      const listed = this.runs.get(checked.run.config.id)
      if (listed) {
        // A copy of a scan folder in the same results folder: both stay on disk, the first one found is listed.
        this.unreadableScans.push({ dir: d, reason: `it has the same scan id (${checked.run.config.id}) as ${path.basename(listed.summary.config.outputDir)}, which is listed. A copy of a scan folder is not listed twice; move one of them to another results folder` })
        continue
      }
      let registered = false
      try {
        const { extraIssues = [], ...s } = checked.run
        const stateBefore = s.state
        // The results folder may have moved (a lab drive with a new letter or mount point): trust where the manifest was found.
        s.config.outputDir = d
        s.jsonPath = runPaths(s.config).jsonl
        // Also for a scan that THOR finished while the app was closed: the report is there, so the link is.
        s.reportPath = fs.existsSync(runPaths(s.config).html) ? runPaths(s.config).html : undefined
        // What the record says the log held, for when the log is gone or cut (see checkRestoredLog).
        const recorded = { counts: s.counts, infoAssessments: s.infoAssessments, logBytes: s.logBytes, state: s.state }
        // Counts and log-derived issues are rebuilt from the persisted log; only process/launcher issues are stored.
        s.counts = { Alert: 0, Warning: 0, Notice: 0 }
        s.issueCount = 0
        s.issueErrors = 0
        s.infoAssessments = 0
        const wasActive = ACTIVE.includes(s.state)
        // THOR keeps scanning when THOR UI is killed or crashes. While it does, the scan is not interrupted: it is followed (see follow()).
        const live = wasActive && !!s.launch && (await thorStillRuns(s.thorPid, logArgOf(s.launch.args)))
        if (live) s.detached = true
        else if (wasActive || s.state === 'Queued') {
          s.state = 'Interrupted'
          s.partial = true
          // No end time was recorded. The last write to the log is the last known sign of life, so elapsed time stops there.
          if (s.startedAt && !s.endedAt) {
            try {
              s.endedAt = fs.statSync(s.jsonPath).mtime.toISOString()
            } catch {
              s.endedAt = fs.statSync(path.join(d, 'run.json')).mtime.toISOString()
            }
          }
        }
        // Keep the last reported coverage of a finished run ("reached 80 of 115 files"); it is no longer live.
        s.progress = { ...(s.progress ?? idleProgress()), stale: true }
        // Nothing measured is live any more. What the scan used at its highest is kept; for a scan that was running when the app
        // closed, the manifest may predate its peak, so that is read back from the samples.
        if (s.resources) s.resources = { control: 'none', cpuLimit: s.resources.cpuLimit, peakMemoryMiB: s.resources.peakMemoryMiB, sampledAt: s.resources.sampledAt }
        if (wasActive) {
          const peak = loadUsage(runPaths(s.config).usage).reduce((max, p) => Math.max(max, p.mem), s.resources?.peakMemoryMiB ?? 0)
          if (peak > 0) s.resources = { ...(s.resources ?? { control: 'none' }), peakMemoryMiB: peak }
        }
        const h = this.newHandle(s)
        registered = true
        h.cancelRequested = s.state === 'Cancelled'
        for (const i of extraIssues) this.addIssue(h, i)
        // The reader's decisions come first, so that every finding meets them as the log is read.
        this.loadTriage(h)
        let readError: string | undefined
        try {
          await this.replay(h)
        } catch (e: any) {
          readError = e?.code ?? e?.message ?? String(e)
        }
        if (live) h.cancelRequested = s.state === 'Cancelling'
        else this.checkRestoredLog(h, recorded, readError)
        // THOR keeps running when the app is killed or crashes. If its own completion message is in the log, it finished the scan by itself.
        if (wasActive && h.sawFinished) {
          s.partial = !!s.sourceCoverageUncertain
          s.state = h.issues.length > 0 ? 'Completed with issues' : 'Completed'
        }
        s.diskBytes = await folderSize(d)
        // The manifest only holds progress from the last state change; the progress file has the last report (an interrupted run keeps its coverage).
        const progressFile = runPaths(s.config).progress
        if (fs.existsSync(progressFile)) {
          await new ProgressReader(progressFile, (d) => applyProgress(h.summary.progress, d)).poll().catch(() => undefined)
          h.summary.progress.stale = true
        }
        if (live) this.follow(h)
        else if (s.state !== stateBefore) this.persist(h)
      } catch (e: any) {
        const h = registered ? this.runs.get(checked.run.config.id) : undefined
        // 'parser': derived again at every start, so it is not stored with the scan.
        if (h) this.addIssue(h, { origin: 'parser', level: 'Error', message: `The scan could not be loaded completely: ${e?.message ?? e}`, time: new Date().toISOString() })
        else this.unreadableScans.push({ dir: d, reason: `it could not be loaded (${e?.message ?? e})` })
      }
    }
    onProgress?.(dirs.length, dirs.length)
  }

  /**
   * A scan whose THOR kept running after THOR UI closed (killed, crashed): its log and progress are read as THOR writes them, and the end
   * is noticed when THOR is gone. It counts as running (the concurrency limit, the one-at-a-time rule, delete and archive all see that), and
   * Cancel stops THOR by its process id. What THOR UI cannot do without the process it started: the live command channel (CPU limit,
   * skipping an element) and THOR's exit code.
   */
  private follow(h: Handle) {
    const pid = h.summary.thorPid
    const progressFile = runPaths(h.summary.config).progress
    h.progress = new ProgressReader(progressFile, (d) => applyProgress(h.summary.progress, d))
    h.summary.progress.stale = false
    const tick = async () => {
      await Promise.all([h.tailer?.poll().catch(() => undefined), h.progress?.poll().catch(() => undefined)])
      this.markDirty(h)
      if (!processExists(pid)) await this.endDetached(h)
    }
    h.timer = setInterval(() => void tick(), this.opts.followMs ?? 2000)
    h.timer.unref?.()
  }

  private async endDetached(h: Handle) {
    if (h.ending) return
    h.ending = true
    if (h.timer) clearInterval(h.timer)
    h.timer = undefined
    if (h.killTimer) clearTimeout(h.killTimer)
    await new Promise((r) => setTimeout(r, this.opts.followGraceMs ?? 4000))
    await Promise.all([h.tailer?.poll().catch(() => undefined), h.progress?.poll().catch(() => undefined)])
    const s = h.summary
    s.detached = undefined
    s.progress = { ...s.progress, stale: true }
    if (fs.existsSync(runPaths(s.config).html)) s.reportPath = runPaths(s.config).html
    const now = new Date().toISOString()
    if (h.tailer?.partial.trim()) this.addIssue(h, { origin: 'parser', level: 'Warning', message: 'Log ends with an incomplete record', detail: excerpt(h.tailer.partial), time: now })
    // Another window of THOR UI (one with its own settings folder) may have started this scan and recorded its end: that record has what
    // this one cannot know, THOR's exit code and the issues of its process. It is taken over instead of written over.
    let recorded: ReturnType<typeof checkManifest> | undefined
    try {
      recorded = checkManifest(fs.readFileSync(path.join(s.config.outputDir, 'run.json'), 'utf8'))
    } catch {
      /* gone: then this window records the end */
    }
    if (recorded?.ok && !ACTIVE.includes(recorded.run.state)) {
      const r = recorded.run
      Object.assign(s, { state: r.state, endedAt: r.endedAt, exitCode: r.exitCode, signal: r.signal, partial: s.partial || r.partial })
      for (const i of r.extraIssues ?? []) if (!h.issues.some((x) => x.message === i.message && x.time === i.time)) this.addIssue(h, i)
      this.emit('update', s)
    } else {
      s.endedAt = now
      if (h.cancelRequested) {
        s.partial = true
        this.setState(h, 'Cancelled')
      } else if (h.sawFinished) {
        s.partial = !!s.sourceCoverageUncertain
        this.setState(h, h.issues.length > 0 ? 'Completed with issues' : 'Completed')
      } else {
        s.partial = true
        this.addIssue(h, { origin: 'process', level: 'Warning', message: 'THOR ended while THOR UI was not the program that had started it. Its log has no completion message, so the scan did not finish.', time: now })
        this.setState(h, 'Interrupted')
      }
    }
    void this.measureFolder(h)
    this.pump()
  }

  /** Cancel for a scan whose THOR kept running after THOR UI closed: THOR is asked to stop by its process id, as cancel() does otherwise. */
  private stopDetached(h: Handle) {
    const pid = h.summary.thorPid
    if (!pid || !['Starting', 'Running'].includes(h.summary.state)) return
    h.cancelRequested = true
    this.setState(h, 'Cancelling')
    const signal = (sig?: NodeJS.Signals) => {
      try {
        process.kill(pid, sig)
      } catch {
        /* already gone */
      }
    }
    // Windows has no graceful signal for another process and the command channel ended with the THOR UI that started the scan.
    signal(process.platform === 'win32' ? undefined : 'SIGINT')
    h.killTimer = setTimeout(() => {
      if (!processExists(pid)) return
      signal('SIGTERM')
      h.killTimer = setTimeout(() => {
        if (!processExists(pid)) return
        this.addIssue(h, { origin: 'process', level: 'Warning', message: 'THOR did not respond to cancellation and had to be force-terminated. Partial results may be incomplete.', time: new Date().toISOString() })
        signal('SIGKILL')
      }, 5000)
    }, 15_000)
  }

  /**
   * After the log of a scan from an earlier session has been read: a log that is missing, cannot be read or is shorter than when the
   * record was last written must not make the scan look clean. The scan gets an Error issue that says so and is marked partial, and the
   * counts its record holds are kept (they are the last that is known; zeros would be a false all clear). A log that ends in the middle of
   * a record (THOR stopped while it wrote) is reported as well.
   */
  private checkRestoredLog(h: Handle, recorded: { counts?: RunSummary['counts']; infoAssessments?: number; logBytes?: number; state: RunState }, readError?: string) {
    const s = h.summary
    let size: number | undefined
    try {
      size = fs.statSync(s.jsonPath).size
    } catch {
      /* missing */
    }
    // THOR writes a log whenever it scans; a scan that completed, had findings or whose record counted log bytes had one.
    const expected = (recorded.logBytes ?? 0) > 0 || totalOf(recorded.counts) > 0 || (recorded.infoAssessments ?? 0) > 0 || recorded.state.startsWith('Completed')
    const problem = readError
      ? `THOR's log of this scan cannot be read (${readError})`
      : size === undefined
        ? expected
          ? "THOR's log of this scan is missing"
          : undefined
        : recorded.logBytes && size < recorded.logBytes
          ? `THOR's log of this scan is shorter than when the scan was last recorded (${formatBytes(size)} of ${formatBytes(recorded.logBytes)})`
          : undefined
    const now = new Date().toISOString()
    if (!problem) {
      const rest = h.tailer?.partial ?? ''
      if (rest.trim()) this.addIssue(h, { origin: 'parser', level: 'Warning', message: 'Log ends with an incomplete record', detail: excerpt(rest), time: now })
      return
    }
    const known = recorded.counts && totalOf(recorded.counts) > totalOf(s.counts) ? recorded.counts : undefined
    if (known) {
      s.counts = { Alert: known.Alert ?? 0, Warning: known.Warning ?? 0, Notice: known.Notice ?? 0 }
      s.infoAssessments = Math.max(s.infoAssessments, recorded.infoAssessments ?? 0)
    }
    s.partial = true
    const counted = known ? `When the scan was last recorded it had ${known.Alert ?? 0} Alerts, ${known.Warning ?? 0} Warnings and ${known.Notice ?? 0} Notices; those numbers are shown, but findings that are not in the log cannot be listed. ` : ''
    this.addIssue(h, {
      origin: 'parser',
      level: 'Error',
      module: 'Results folder',
      message: problem,
      detail: `${counted}Do not take this scan as clean. If the results folder was moved or copied, copy thor.jsonl again from the original; a virus scanner may also have quarantined it. ${s.jsonPath}`,
      time: now
    })
  }

  private newHandle(summary: RunSummary): Handle {
    const h: Handle = { summary, store: new FindingStore(), issues: [], issueSeq: 0, usage: new UsageHistory(), skipRequested: new Map(), sourceMisses: new Map(), sourceLost: new Set() }
    this.runs.set(summary.config.id, h)
    return h
  }

  private async replay(h: Handle) {
    await this.makeTailer(h).poll()
  }

  enqueue(cfg: RunConfig): RunSummary {
    if (this.closing) throw new Error('THOR UI is closing: no new scan starts.')
    buildArgs(cfg) // throws on invalid scope before anything is created
    // Ids are random; one that is taken (a one in four billion coincidence) would hide the other scan.
    if (this.runs.has(cfg.id)) throw new Error('A scan with the same id exists already. Start the scan again.')
    try {
      fs.mkdirSync(cfg.outputDir, { recursive: true })
    } catch (e: any) {
      // A results folder on a drive that is gone, or one this user may not write to. Said so that the page can show it as it is.
      throw new Error(`The folder for this scan’s results could not be created (${e?.code ?? e?.message ?? e}): ${cfg.outputDir}. Check the results folder in Settings.`)
    }
    const summary: RunSummary = {
      config: cfg,
      state: 'Queued',
      counts: { Alert: 0, Warning: 0, Notice: 0 },
      issueCount: 0,
      issueErrors: 0,
      infoAssessments: 0,
      partial: false,
      progress: idleProgress(),
      jsonPath: runPaths(cfg).jsonl
    }
    const h = this.newHandle(summary)
    this.queue.push(cfg.id)
    this.persist(h)
    // Announce the run right away: a scan that has to queue would otherwise be unknown to the UI.
    this.emit('update', summary)
    this.pump()
    return summary
  }

  /**
   * Admit queued runs while the concurrency limit allows. Threads do not limit admission: running scans share the CPU budget
   * (every scan gets the same CPU limit), so a further scan slows the others down instead of having to wait.
   */
  private pump() {
    const s = this.getSettings()
    if (this.opts.folderBusy?.()) return
    while (this.queue.length) {
      const id = this.queue[0]
      const h = this.runs.get(id)
      if (!h || h.summary.state !== 'Queued') {
        this.queue.shift()
        continue
      }
      // Without lab mode THOR runs one scan at a time (it refuses to start a second instance), so such a scan waits until nothing else
      // runs, and nothing starts while it runs. Lab scans share the computer up to the concurrency limit.
      const active = this.activeCount()
      const alone = runsAlone(h.summary.config) || [...this.runs.values()].some((x) => ACTIVE.includes(x.summary.state) && runsAlone(x.summary.config))
      if (alone ? active > 0 : active >= Math.max(1, s.maxConcurrent)) break
      this.queue.shift()
      this.start(h).catch((e) => this.fail(h, `Could not start the scan: ${e?.message ?? e}`))
    }
  }

  private makeTailer(h: Handle) {
    h.tailer = new JsonlTailer(h.summary.jsonPath, {
      onRecord: (obj, raw, offset, length) => {
        try {
          this.onRecord(h, obj, raw, offset, length)
        } catch (e: any) {
          // One record that cannot be handled must not stop the reading of every record after it.
          this.addIssue(h, { origin: 'parser', level: 'Warning', message: `A record at byte ${offset} could not be processed: ${e?.message ?? e}`, detail: excerpt(raw), time: new Date().toISOString() })
        }
      },
      onMalformed: (raw, off) => this.addIssue(h, { origin: 'parser', level: 'Warning', message: `Malformed JSON record at byte ${off}`, detail: excerpt(raw), time: new Date().toISOString() }),
      onReset: () => {
        h.summary.logBytes = 0
        // The log was replaced or truncated: drop what was derived from the old content so nothing is counted twice.
        h.store.clear()
        this.records.clear()
        h.issues = h.issues.filter(isOwnIssue)
        h.summary.counts = { Alert: 0, Warning: 0, Notice: 0 }
        h.summary.infoAssessments = 0
        this.recountIssues(h)
        this.markDirty(h)
      }
    })
    return h.tailer
  }

  private onRecord(h: Handle, obj: unknown, raw: string, offset: number, length: number) {
    const ev = classify(obj)
    const s = h.summary
    if (ev.kind === 'finding') {
      if (ev.unknownLevel && !h.unknownLevels?.has(ev.unknownLevel)) {
        ;(h.unknownLevels ??= new Set()).add(ev.unknownLevel)
        this.addIssue(h, {
          origin: 'parser',
          level: 'Warning',
          module: ev.row.module,
          message: `Findings with a level this version does not know ("${ev.unknownLevel.slice(0, 40)}") are listed as Alerts`,
          detail: 'THOR reported findings at a level that this version of THOR UI does not know (a newer THOR?). They are shown as Alerts so that they are not overlooked; the record in Raw JSON has the level THOR gave.',
          time: ev.row.time || new Date().toISOString()
        })
      }
      h.store.add(ev.row, ev.searchText, offset, length, recordKey(raw), ev.hashText, ev.rules)
      s.counts[ev.row.severity]++
      if (isScanModule(ev.row.module) && !s.progress.reporting) s.progress.phase = ev.row.module
    } else if (ev.kind === 'infoAssessment') {
      s.infoAssessments++
    } else if (ev.kind === 'issue') {
      if (ev.row.module === 'CommandListener' && /command pipe/i.test(ev.row.message)) {
        // THOR could not set up the live connection: a build that speaks a version of the channel this application does not know, or
        // that was started with something it cannot use, logs "Failed to initialize command pipe". That limits what can be changed
        // while the scan runs, not the scan, so it is a note on the controls and not a scan issue.
        this.channelUnavailable(h, ev.row.message)
      } else if (!(ev.row.module === 'SignalHandler' && h.cancelRequested)) {
        // On SIGINT THOR logs messages from SignalHandler. When the user asked for the cancel they are expected.
        this.addIssue(h, ev.row)
      }
    } else if (ev.kind === 'info') {
      if (ev.module === 'Report' && ev.message === 'Thor Scan finished') h.sawFinished = true
      if (ev.module === 'Filescan' && ev.message === 'Finished module') this.checkScanned(h, ev.fields?.scanned_elements, String((obj as { meta?: { time?: unknown } })?.meta?.time ?? new Date().toISOString()))
      if (ev.versions?.thor) {
        s.thorVersion = ev.versions.thor
        s.thorBuild = ev.versions.build
        s.signatureVersion = ev.versions.signatures
        s.sigmaVersion = ev.versions.sigma
      } else if (ev.module === 'Startup') {
        const m = /^Thor Version:\s*(.+)$/.exec(ev.message)
        if (m && !s.thorVersion) s.thorVersion = m[1]
      }
      if (isScanModule(ev.module) && !s.progress.reporting) s.progress.phase = ev.module
    }
    this.markDirty(h)
  }

  /**
   * A Filescan that looked at no more than the evidence directories themselves says nothing about the evidence, however empty the findings
   * are. THOR does not complain: it logs "Finished module" with SCANNED_ELEMENTS 0 (or 1, the directory) and reports a clean end. The usual
   * cause is an exclusion that matches the path of the evidence directory, because THOR matches exclusions against the whole path on this
   * computer (src/shared/excludes.ts); an empty or unreadable directory does the same.
   */
  private checkScanned(h: Handle, scanned: unknown, time: string) {
    const c = h.summary.config
    if (typeof scanned !== 'number' || scanned > c.roots.length) return
    const what = c.roots.length === 1 ? 'the evidence directory' : 'the evidence directories'
    const patterns = c.excludePaths.length > 0 ? ` This scan had ${c.excludePaths.length === 1 ? 'an exclusion' : `${c.excludePaths.length} exclusions`}: ${c.excludePaths.join('  ')}.` : ''
    this.addIssue(h, {
      origin: 'thor',
      level: 'Warning',
      module: 'Filescan',
      message: 'Nothing in the evidence was scanned',
      detail: `THOR's file scan looked at ${scanned === 0 ? 'nothing' : `${scanned} ${scanned === 1 ? 'element' : 'elements'}`}, no more than ${what} itself. Having no findings then says nothing about the evidence. Usual causes: an exclusion that matches the path of ${what} (THOR matches exclusions against the whole path on this computer, not the original location), an empty directory, or missing access rights (on macOS, Full Disk Access).${patterns}`,
      time
    })
  }

  private addIssue(h: Handle, row: Omit<IssueRow, 'seq'>) {
    h.issues.push({ ...row, seq: h.issueSeq++ })
    // Counted as they come: counting the whole list for every new issue made 200,000 THOR warnings take 22 s of the main process.
    h.summary.issueCount = h.issues.length
    if (row.level === 'Error') h.summary.issueErrors++
    this.markDirty(h)
  }

  /**
   * The issues of a scan grouped as the Scan issues tab shows them (shared/issues.ts), with at most 50 occurrences per group: a whole list
   * of 200,000 THOR warnings was about 58 MB per answer, sent again whenever one more arrived. Counts stay complete. Kept until the next issue.
   */
  issueGroups(id: string): IssueGroup[] {
    const h = this.runs.get(id)
    if (!h) return []
    if (h.groups?.seq === h.issueSeq && h.groups.length === h.issues.length) return h.groups.value
    const value = groupIssues(h.issues).map((g) => (g.items.length > ISSUE_ITEMS_SHOWN ? { ...g, items: g.items.slice(0, ISSUE_ITEMS_SHOWN) } : g))
    h.groups = { seq: h.issueSeq, length: h.issues.length, value }
    return value
  }

  /** Every distinct path that the issues of one group name (Scan issues → Show all, Copy all paths; audit M-36). */
  issuePaths(id: string, key: string): string[] {
    const h = this.runs.get(id)
    return h ? affectedPaths(h.issues, key) : []
  }

  private recountIssues(h: Handle) {
    h.summary.issueCount = h.issues.length
    h.summary.issueErrors = h.issues.filter((i) => i.level === 'Error').length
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

  /**
   * Writes run.json (in full under another name, then moved into place: see manifest.ts). Returns why it could not be written. Most callers
   * carry on regardless; the first failure is recorded as a scan issue, so a full or read-only results folder does not go unnoticed.
   */
  private persist(h: Handle): string | undefined {
    try {
      // The memory trail is for small charts while the scan is shown; the samples themselves are in usage.jsonl. The size of the folder is
      // measured at every start, and would make the manifest change whenever anything else in the folder does.
      const resources = h.summary.resources ? { ...h.summary.resources, trail: undefined } : undefined
      const read = h.tailer?.bytesRead ?? 0
      if (read > (h.summary.logBytes ?? 0)) h.summary.logBytes = read
      writeManifest(path.join(h.summary.config.outputDir, 'run.json'), { ...h.summary, resources, diskBytes: undefined, detached: undefined, extraIssues: h.issues.filter(isOwnIssue) })
      h.persistError = undefined
    } catch (e: any) {
      const why = e?.code ?? e?.message ?? String(e)
      if (h.persistError !== why && fs.existsSync(h.summary.config.outputDir)) {
        h.persistError = why
        this.addIssue(h, {
          origin: 'launcher',
          level: 'Error',
          module: 'Results folder',
          message: `This scan's run.json could not be written (${why})`,
          detail: `What the record of this scan says now (its state, the archive mark, its issues) may be lost when the application is restarted. Check the free space and the permissions of the results folder: ${h.summary.config.outputDir}`,
          time: new Date().toISOString()
        })
      }
      return why
    }
  }

  /** Cancelled while still starting, before THOR was launched. */
  private cancelBeforeLaunch(h: Handle) {
    h.summary.endedAt = new Date().toISOString()
    this.setState(h, 'Cancelled')
    this.pump()
  }

  private checkSources(h: Handle, beforeLaunch = false): Promise<boolean> {
    if (h.sourceCheck) return h.sourceCheck
    const work = async () => {
      const baseline = h.summary.config.sourceBaseline
      const previous = h.summary.sourceHealth ?? []
      const checked = await Promise.all(h.summary.config.roots.map(async (r) =>
        compareSource(await (this.opts.sourceCheck ?? ((p) => sourceProbe.check(p)))(r.path), baseline?.find((s) => s.path === r.path))))
      h.summary.sourceHealth = checked
      if (!baseline && checked.every(sourceAvailable)) h.summary.config.sourceBaseline = checked
      for (const source of checked) {
        const old = previous.find((s) => s.path === source.path)
        if (!sourceAvailable(source)) {
          // While THOR scans, one check that fails can be a slow moment of a busy disk: a source counts as lost when the next check fails
          // as well. Before THOR starts, one failure is enough to hold the scan back.
          const misses = (h.sourceMisses.get(source.path) ?? 0) + 1
          h.sourceMisses.set(source.path, misses)
          if (!beforeLaunch && misses < 2) continue
          h.summary.sourceCoverageUncertain = true
          h.summary.partial = true
          if (!h.sourceLost.has(source.path) || old?.status !== source.status) this.addIssue(h, {
            origin: 'launcher', level: 'Warning', module: 'Source health',
            message: `Evidence source ${source.status}: ${source.path}`,
            detail: `${source.detail ?? ''} ${beforeLaunch ? 'THOR was not started.' : 'Coverage may be incomplete. Reconnecting does not recover files already missed. You can cancel this scan; automatic resume is not available.'}`,
            time: source.checkedAt
          })
          h.sourceLost.add(source.path)
        } else if (h.sourceMisses.delete(source.path) && h.sourceLost.delete(source.path)) {
          this.addIssue(h, { origin: 'launcher', level: 'Warning', module: 'Source health', message: `Evidence source available again: ${source.path}`,
            detail: 'Earlier source problems still limit confidence in scan coverage. This scan was not resumed or restarted.', time: source.checkedAt })
        }
      }
      this.persist(h)
      this.markDirty(h)
      return checked.every(sourceAvailable)
    }
    h.sourceCheck = work().finally(() => { h.sourceCheck = undefined })
    return h.sourceCheck
  }

  /**
   * A scan with automatic threads gets its share of the CPU budget, decided just before THOR starts (it cannot change later): the
   * budget divided by the scans that will run with it. It counts itself, the scans running, those waiting to start, and the items its
   * workflow runs at once, up to the limit of scans at a time.
   */
  private shareThreads(h: Handle) {
    const cfg = h.summary.config
    if (!cfg.threadsAuto) return
    const waitingScans = this.queue.map((id) => this.runs.get(id)).filter((q): q is Handle => !!q && q !== h && q.summary.state === 'Queued' && !runsAlone(q.summary.config))
    const runningScans = [...this.runs.values()].filter((x) => ACTIVE.includes(x.summary.state))
    const run = cfg.origin?.workflowRunId
    const batch = run ? [...runningScans, ...waitingScans].filter((x) => x.summary.config.origin?.workflowRunId === run).length : 1
    const together = scansTogether({ running: runningScans.length, waiting: waitingScans.length, maxConcurrent: this.getSettings().maxConcurrent, hint: cfg.origin?.together, batch, alone: runsAlone(cfg) })
    cfg.threads = autoThreads(this.budget(), this.cores, together)
    cfg.threadsShared = together > 1 ? together : undefined
    this.persist(h)
    this.markDirty(h)
  }

  private async start(h: Handle) {
    const cfg = h.summary.config
    const thorDir = this.getSettings().thorDir
    const bin = findBinary(thorDir)
    h.summary.startedAt = new Date().toISOString()
    this.setState(h, 'Starting')
    if (!bin) return this.fail(h, 'THOR executable not found. Check the THOR folder in Settings.')
    const sourcesReady = await this.checkSources(h, true)
    if (h.cancelRequested) return this.cancelBeforeLaunch(h)
    if (!sourcesReady) return this.fail(h, 'Evidence sources could not be verified. Check Scan issues before starting a new scan.')
    // The progress stream and the command channel are hidden flags: they are used only when this build understands them,
    // otherwise the scan runs without them.
    const [useProgress, useCommand] = await Promise.all([
      supportsProgressOutput(bin, thorDir).catch(() => false),
      this.opts.command === false ? false : supportsCommandPipe(bin, thorDir).catch(() => false)
    ])
    if (h.cancelRequested) return this.cancelBeforeLaunch(h)
    let channel: CommandChannel | undefined
    let controlNote = useCommand ? undefined : 'This THOR build has no command channel, so the CPU limit is fixed when the scan starts.'
    if (useCommand) {
      try {
        // Which version of the channel this THOR build speaks decides who listens and what it is given (see command/protocol.ts).
        channel = await CommandChannel.open({ protocol: await detectProtocol(bin).catch(() => undefined) })
      } catch (e: any) {
        controlNote = `The command channel could not be set up (${e?.message ?? e}), so the CPU limit is fixed when the scan starts.`
      }
      if (h.cancelRequested) {
        void channel?.close()
        return this.cancelBeforeLaunch(h)
      }
    }
    h.summary.progressFile = useProgress ? runPaths(cfg).progress : undefined
    // The thread count is decided as late as possible: scans started together have all reached this point or are waiting for it.
    this.shareThreads(h)
    // THOR starts with the CPU limit the budget stands for, so it is right from the first second; the channel changes it later.
    const launch = { commandPipe: channel?.path, cpuLimit: this.ceiling() }
    const args = buildArgs(cfg, { progressOutput: h.summary.progressFile, ...launch })
    // THOR expands $NAME in paths and names; these variables make it leave them as they are (see thorEnv.ts).
    const env = channel ? { ...process.env, ...channel.env } : process.env
    const literal = literalEnv(expandedValues(cfg), env)
    if (literal.refused.length) {
      void channel?.close()
      return this.fail(h, `THOR would not get ${literal.refused[0].value} as it is: it ${literal.refused[0].why}.`)
    }
    h.summary.launch = { ...launch, binary: bin, args, cwd: thorDir, ...(Object.keys(literal.env).length ? { env: literal.env } : {}) }
    h.summary.resources = { control: channel ? 'connecting' : 'none', cpuLimit: launch.cpuLimit, ...(controlNote ? { controlNote } : {}) }
    this.persist(h)
    const out = fs.createWriteStream(runPaths(cfg).stdout, { flags: 'a' })
    let child: ChildProcess
    out.on('error', (e) => {
      // A failed output file must not leave either pipe paused or turn a disk problem into an uncaught main-process error.
      child?.stdout?.unpipe(out)
      child?.stderr?.unpipe(out)
      child?.stdout?.resume()
      child?.stderr?.resume()
      this.addIssue(h, { origin: 'launcher', level: 'Error', message: `Could not save THOR's process output: ${e.message}`, time: new Date().toISOString() })
      // The last buffered write can fail after the process and log have already been finalized.
      if (h.summary.state === 'Completed') this.setState(h, 'Completed with issues')
      else this.persist(h)
    })
    try {
      child = startThor(bin, args, {
        cwd: thorDir,
        // On Windows a console program started by a window program gets a console window of its own for as long as it runs; closing it would end the scan.
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        // The key and certificate for the command channel go to THOR in its environment, as the ThorCommand library does.
        env: { ...env, ...literal.env }
      })
    } catch (e: any) {
      void channel?.close()
      return this.fail(h, `Could not launch THOR: ${e.message}`)
    }
    h.child = child
    // Saved with the scan (at the state change that follows): after a crash of THOR UI it finds THOR again (see restore).
    if (child.pid) h.summary.thorPid = child.pid
    if (channel) this.attachChannel(h, channel)
    h.usageOut = fs.createWriteStream(runPaths(cfg).usage, { flags: 'a' })
    h.usageOut.on('error', () => undefined)
    this.startMonitor()
    // Always drain both pipes, including during startup and cancellation.
    child.stdout?.pipe(out, { end: false })
    child.stderr?.pipe(out, { end: false })
    const keepTail = (d: Buffer) => {
      h.outputTail = ((h.outputTail ?? '') + d.toString('utf8')).slice(-16_384)
    }
    child.stdout?.on('data', keepTail)
    child.stderr?.on('data', keepTail)
    const tailer = this.makeTailer(h)
    const poll = () =>
      tailer.poll().then(
        () => {
          h.readError = undefined
        },
        (e) => {
          if (h.readError === e.message) return
          h.readError = e.message
          this.addIssue(h, { origin: 'parser', level: 'Warning', message: `Log read error: ${e.message}`, time: new Date().toISOString() })
        }
      )
    // Progress is best effort and independent of the process state and of the finding log: a problem here never fails a scan.
    h.progress = h.summary.progressFile ? new ProgressReader(h.summary.progressFile, (d) => this.onProgress(h, d)) : undefined
    const pollProgress = () => (h.progress ? h.progress.poll().catch(() => undefined) : Promise.resolve())
    let ticks = 0
    let lastSourceCheck = Date.now()
    h.timer = setInterval(() => {
      poll()
      if (Date.now() - lastSourceCheck >= (this.opts.sourceCheckMs ?? 15000)) {
        lastSourceCheck = Date.now()
        void this.checkSources(h).catch(() => undefined)
      }
      void pollProgress()
      if (markStale(h.summary.progress)) this.markDirty(h)
      // The results folder grows while THOR writes; a few files, so a look every 5 seconds costs nothing.
      if (ticks++ % 5 === 0) void this.measureFolder(h)
    }, 1000)
    try {
      h.watcher = fs.watch(cfg.outputDir, () => {
        poll()
        void pollProgress()
      }) // hint only; the timer reconciles
      h.watcher.on('error', () => { h.watcher?.close(); h.watcher = undefined })
    } catch {
      /* optional */
    }
    child.once('spawn', () => {
      if (h.summary.state === 'Starting') this.setState(h, 'Running')
    })
    child.once('error', (e) => this.addIssue(h, { origin: 'launcher', level: 'Error', message: `Process error: ${e.message}`, time: new Date().toISOString() }))
    // The run finishes on 'close' (all output read). A helper process that keeps THOR's pipes open would delay that
    // indefinitely, so a short time after the process itself has exited the run is finished anyway.
    let finished = false
    const finish = async (code: number | null, signal: NodeJS.Signals | null) => {
      if (finished) return
      finished = true
      this.endUsage(h)
      child.stdout?.destroy()
      child.stderr?.destroy()

      out.end()
      if (h.timer) clearInterval(h.timer)
      h.watcher?.close()
      if (h.killTimer) clearTimeout(h.killTimer)
      const wasCancelling = !!h.cancelRequested
      this.setState(h, 'Finalizing')
      await Promise.all([poll(), pollProgress(), this.checkSources(h)])
      // A source whose last check failed once is checked once more: there is no later check during the scan to confirm it.
      if ([...h.sourceMisses.values()].some((n) => n === 1)) {
        await new Promise((r) => setTimeout(r, 2000))
        await this.checkSources(h)
      }
      if (tailer.partial.trim()) {
        this.addIssue(h, { origin: 'parser', level: 'Warning', message: 'Log ends with an incomplete record', detail: tailer.partial.slice(0, 500), time: new Date().toISOString() })
      }
      h.child = undefined
      h.summary.exitCode = code
      h.summary.signal = signal
      h.summary.endedAt = new Date().toISOString()
      if (fs.existsSync(runPaths(cfg).html)) h.summary.reportPath = runPaths(cfg).html
      h.summary.progress = { ...h.summary.progress, stale: true }
      const hardIssues = h.issues.some((i) => i.level === 'Error' || i.origin !== 'thor')
      if (wasCancelling) {
        h.summary.partial = true
        this.setState(h, 'Cancelled')
      } else if (code !== 0) {
        h.summary.partial = h.store.size > 0
        if (h.issues.some((i) => ALREADY_RUNNING.test(i.message))) {
          // THOR's own message says only that. Without lab mode it runs one scan at a time, so the other instance is probably a scan
          // started outside this application.
          this.addIssue(h, {
            origin: 'launcher',
            level: 'Error',
            message: 'Another THOR scan is running on this computer, so this one could not start.',
            detail: 'Without a Forensic Lab license THOR runs one scan at a time. This application starts its scans one after the other; the other scan was started elsewhere. Wait until it has finished, then start this scan again.',
            time: new Date().toISOString()
          })
        }
        if (h.issues.length === 0) this.addIssue(h, this.exitIssue(h, code, signal))
        this.setState(h, 'Failed')
      } else {
        if (!h.sawFinished) {
          this.addIssue(h, { origin: 'process', level: 'Warning', message: 'THOR exited normally but its log has no completion message; results may be incomplete.', time: new Date().toISOString() })
        }
        this.setState(h, h.issues.length > 0 || hardIssues ? 'Completed with issues' : 'Completed')
      }
      void this.measureFolder(h)
      this.pump()
    }
    child.once('exit', (code, signal) => {
      const t = setTimeout(() => void finish(code, signal), 3000)
      t.unref?.()
    })
    child.once('close', (code, signal) => void finish(code, signal))
  }

  /**
   * What to say about a scan that THOR left with an error and no message in its log. THOR that does not accept the flags it was given
   * stops before it logs anything and says so in its output: that sentence is the explanation, and for custom flags, a pointer to where to
   * correct them. Anything else gets the exit code and a pointer to the process output.
   */
  private exitIssue(h: Handle, code: number | null, signal: NodeJS.Signals | null): Omit<IssueRow, 'seq'> {
    const time = new Date().toISOString()
    const problem = commandLineProblem(h.outputTail ?? '')
    if (!problem) return { origin: 'process', level: 'Error', message: `THOR exited with code ${code ?? signal}. See Diagnostics for the process output.`, time }
    // Only when THOR's words name one of them: the problem can as well be a flag of this application that this THOR does not know.
    const custom = h.summary.config.customFlags?.some((a) => a !== '' && problem.includes(a.split('=')[0])) ? h.summary.config.customFlags : undefined
    return {
      origin: 'process',
      level: 'Error',
      message: `THOR did not accept its command line. ${thorSaid(problem)}`,
      detail: custom?.length
        ? `This scan was started with the custom flags of Settings → Advanced (${showFlags(custom)}). Correct them there; scans started afterwards use what is saved.`
        : 'See Diagnostics for the process output.',
      time
    }
  }

  private onProgress(h: Handle, d: ProgressDetail) {
    applyProgress(h.summary.progress, d)
    this.markDirty(h)
  }

  private attachChannel(h: Handle, channel: CommandChannel) {
    h.channel = channel
    channel.on('connected', () => {
      this.setControl(h, 'connected')
      void this.pushLimit(h)
    })
    channel.on('disconnected', () => {
      if (h.child) this.setControl(h, 'connecting')
    })
    // A connection that is not THOR (or a failed attempt) is dropped by the channel; THOR dials again if it was THOR.
    channel.on('problem', () => undefined)
  }

  /** THOR reported that it cannot use the command channel: stop waiting for it and say why the controls are fixed. */
  private channelUnavailable(h: Handle, why: string) {
    const channel = h.channel
    h.channel = undefined
    void channel?.close().catch(() => undefined)
    const r = (h.summary.resources ??= { control: 'none' })
    r.control = 'none'
    r.controlNote = `THOR could not set up the live connection (“${why}”), so the CPU limit is fixed when the scan starts.`
    this.markDirty(h)
  }

  private setControl(h: Handle, control: RunResources['control']) {
    const r = h.summary.resources
    if (!r || r.control === control) return
    r.control = control
    this.markDirty(h)
  }

  /** Tells THOR the CPU limit the budget stands for right now. */
  private async pushLimit(h: Handle) {
    const channel = h.channel
    if (!channel) return
    const limit = this.ceiling()
    try {
      await channel.setCpuLimit(limit)
      if (h.summary.resources) {
        h.summary.resources.cpuLimit = limit
        this.markDirty(h)
      }
    } catch {
      /* THOR keeps the limit it has; the next change tries again */
    }
  }

  /** The CPU budget changed: every running scan that can be reached gets the new limit at once. Scans still starting get it when they connect. */
  applyBudget() {
    for (const h of this.runs.values()) if (ACTIVE.includes(h.summary.state) && h.channel?.connected) void this.pushLimit(h)
  }

  /**
   * The settings were saved. The budget reaches the running scans, and a higher concurrency limit admits waiting scans now: the queue
   * is otherwise only looked at when a scan is added or ends, so scans would wait for a slot that was already free.
   */
  settingsChanged() {
    this.applyBudget()
    this.pump()
  }

  private monitor?: NodeJS.Timeout
  private sampling = false
  private samplerFailures = 0

  private startMonitor() {
    if (this.monitor) return
    this.samplerFailures = 0
    this.monitor = setInterval(() => void this.sampleAll(), this.opts.sampleMs ?? sampleIntervalMs())
    // The first sample comes soon, so the graph starts with the scan.
    setTimeout(() => void this.sampleAll(), 400)
  }

  private stopMonitor() {
    if (this.monitor) clearInterval(this.monitor)
    this.monitor = undefined
  }

  private async sampleAll() {
    if (this.sampling) return
    const live = [...this.runs.values()].filter((h) => h.child?.pid && ACTIVE.includes(h.summary.state))
    if (live.length === 0) return this.stopMonitor()
    this.sampling = true
    try {
      const got = await this.sampler(live.map((h) => h.child!.pid!))
      this.samplerFailures = 0
      const now = Date.now()
      for (const h of live) {
        const u = h.child?.pid ? got.get(h.child.pid) : undefined
        if (u && h.usageOut) this.recordUsage(h, u, now) // not after the scan has ended while the sample was being taken
      }
    } catch {
      // The system calls this relies on failed. Scans are unaffected; they just have no figures.
      if (++this.samplerFailures >= 3) {
        this.stopMonitor()
        for (const h of live) {
          if (h.summary.resources) h.summary.resources.samplingFailed = true
          this.markDirty(h)
        }
      }
    } finally {
      this.sampling = false
    }
  }

  private recordUsage(h: Handle, u: ProcessUsage, now: number) {
    const r = (h.summary.resources ??= { control: 'none' })
    const prev = h.lastUsage
    let cpu: number | undefined
    if (prev && now > prev.at && u.cpuSeconds >= prev.cpuSeconds) cpu = (u.cpuSeconds - prev.cpuSeconds) / ((now - prev.at) / 1000)
    h.lastUsage = { at: now, cpuSeconds: u.cpuSeconds }
    const point = { t: now, mem: Math.round((u.rssKiB / 1024) * 10) / 10, cpu: cpu === undefined ? undefined : Math.round(cpu * 100) / 100, limit: r.cpuLimit }
    h.usage.add(point)
    h.usageOut?.write(formatUsageLine(point) + '\n')
    r.memoryMiB = point.mem
    r.cpuCores = point.cpu
    r.peakMemoryMiB = Math.max(r.peakMemoryMiB ?? 0, point.mem)
    r.sampledAt = new Date(now).toISOString()
    r.trail = h.usage.trail()
    this.markDirty(h)
    // The manifest is otherwise written on state changes only; keep the peak current in case the app is killed.
    if (h.usage.samples % 20 === 0) this.persist(h)
  }

  /** The scan ended: stop measuring, close the channel and drop what is only meaningful while it runs. */
  private endUsage(h: Handle) {
    h.usageOut?.end()
    h.usageOut = undefined
    const channel = h.channel
    h.channel = undefined
    void channel?.close().catch(() => undefined)
    const r = h.summary.resources
    if (r) {
      r.control = 'none'
      delete r.cpuCores
      delete r.memoryMiB
      delete r.trail
    }
    h.usage = new UsageHistory() // everything is in usage.jsonl
    h.lastUsage = undefined
    if (![...this.runs.values()].some((x) => x !== h && x.child && ACTIVE.includes(x.summary.state))) this.stopMonitor()
  }

  /** CPU and memory of a scan over time: from memory while it runs, from usage.jsonl afterwards. */
  usage(id: string): UsageSeries | undefined {
    const h = this.runs.get(id)
    if (!h) return
    if (h.usage.samples > 0) return h.usage.series(this.cores)
    return UsageHistory.from(loadUsage(runPaths(h.summary.config).usage)).series(this.cores)
  }

  /**
   * What each busy worker is doing. Taken from THOR's command channel when it is connected, because that knows the id of every task
   * (needed to skip one); otherwise from the progress file, which can only be looked at.
   */
  async workers(id: string): Promise<WorkersSnapshot | undefined> {
    const h = this.runs.get(id)
    if (!h || (h.summary.state !== 'Running' && h.summary.state !== 'Starting')) return undefined
    const progress = h.progress?.detail
    if (h.channel?.connected) {
      try {
        return snapshotFromStatus(await h.channel.status(), progress, new Set(h.skipRequested.keys()))
      } catch {
        /* THOR did not answer in time: show what the progress file says */
      }
    }
    const reason = h.channel
      ? 'THOR has not opened the live connection yet. It does that a few seconds after the scan starts.'
      : (h.summary.resources?.controlNote ?? 'This scan has no live connection to THOR.')
    return snapshotFromProgress(progress, reason)
  }

  /**
   * Skips one element a worker is stuck on (and everything inside it) without stopping the scan. The scan carries on with the rest,
   * so what was skipped is a gap in coverage. THOR does not log a skipped task, so it is recorded here, as a scan issue and in
   * skipped-elements.jsonl, at the moment THOR accepts the request.
   */
  async skipElement(id: string, taskId: string): Promise<SkipResult> {
    const h = this.runs.get(id)
    if (h && (h.summary.state === 'Queued' || h.summary.state === 'Starting')) return { ok: false, error: 'The scan is still starting up.' }
    if (!h || h.summary.state !== 'Running') return { ok: false, error: 'This scan is not running.' }
    const channel = h.channel
    if (!channel?.connected) return { ok: false, error: 'There is no live connection to THOR for this scan, so elements cannot be skipped.' }
    let status
    try {
      status = await channel.status()
    } catch (e: any) {
      return { ok: false, error: `THOR did not answer: ${e?.message ?? e}` }
    }
    // Look the task up again: a stale id must not skip something else, and the record needs what THOR knows right now.
    const stack = status.workerTasks.find((s) => s.some((t) => t.id === taskId))
    if (!stack) return { ok: false, error: 'THOR has already finished with this element.' }
    // A task with no element is THOR's own work (the walk through the directory tree, collecting information on a file, checking a
    // batch of files). Cancelling it does not skip a file: cancelling the walk, for instance, ends it, and the files it had not
    // reached are never scanned. The panel does not offer it; this is the same rule for any other caller.
    if (elementName(stack.find((t) => t.id === taskId)?.element) === undefined) {
      return { ok: false, error: 'That is a task of THOR’s own (reading the directory tree, collecting information on files), not an element. Cancelling it could end the scan early, so it cannot be skipped.' }
    }
    const levels = toLevels(entriesOf(stack))
    const index = levels.findIndex((l) => l.taskId === taskId)
    if (index < 0) return { ok: false, error: 'That is a step on an element, not an element.' }
    if (levels.slice(0, index + 1).some((l) => l.taskId && h.skipRequested.has(l.taskId))) return { ok: false, error: 'This element is already being skipped.' }
    try {
      await channel.cancelTask(taskId)
    } catch (e: any) {
      return { ok: false, error: e?.grpcStatus === 5 ? 'THOR has already finished with this element.' : `THOR could not skip it: ${e?.message ?? e}` }
    }
    h.skipRequested.set(taskId, Date.now())
    this.recordSkip(h, taskId, levels, index)
    return { ok: true }
  }

  private recordSkip(h: Handle, taskId: string, levels: ReturnType<typeof toLevels>, index: number) {
    const now = Date.now()
    const level = levels[index]
    const runningFor = Math.max(0, now - Date.parse(level.startedAt))
    const inside = levels.slice(index + 1)
    const detail = [
      `Element: ${level.element}`,
      `Skipped by the user after ${formatDuration(runningFor)} of work on it. The scan continued with the rest.`,
      inside.length > 0 ? `Everything inside it was skipped as well: ${inside.map((l) => l.element).join(' › ')}` : undefined,
      index > 0 ? `It was inside ${levels[index - 1].element}, which THOR continued with.` : undefined,
      'THOR does not log a skipped element. It was not scanned, or only partly, so this is a gap in coverage.'
    ]
      .filter(Boolean)
      .join('\n')
    this.addIssue(h, { origin: 'user', level: 'Warning', module: 'Skip', message: `Element skipped by the user: ${level.element}`, detail, time: new Date(now).toISOString() })
    const record = {
      time: new Date(now).toISOString(),
      scan: h.summary.config.id,
      element: level.element,
      startedAt: level.startedAt,
      runningForMs: runningFor,
      container: index > 0 ? levels[index - 1].element : undefined,
      skippedInside: inside.map((l) => l.element),
      taskId
    }
    // Written now, not at the end of the scan, and before the caller is told it worked: a record of a gap must survive a crash.
    try {
      fs.appendFileSync(runPaths(h.summary.config).skipped, JSON.stringify(record) + '\n')
    } catch {
      /* the issue below and the manifest still hold it */
    }
    this.persist(h)
  }

  /** The latest full progress record (including the files in progress) for the Diagnostics view. */
  progressDetail(id: string): ProgressDetail | undefined {
    return this.runs.get(id)?.progress?.detail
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
      this.setState(h, 'Cancelled')
      // A scan that waited behind this one may be able to start now.
      return this.pump()
    }
    if (h.summary.detached) return this.stopDetached(h)
    if (h.summary.state === 'Starting' && !h.child) {
      h.cancelRequested = true // honoured as soon as the start sequence reaches the point of launching THOR
      return
    }
    if (!h.child || !['Starting', 'Running'].includes(h.summary.state)) return
    // THOR has already exited and the scan is being finished (its output is read for up to 3 s): there is nothing left to cancel, and a
    // scan that ended by itself must not be recorded as cancelled.
    if (h.child.exitCode !== null || h.child.signalCode !== null) return
    h.cancelRequested = true
    this.setState(h, 'Cancelling')
    // SIGINT is THOR's graceful path on unix (it finalises the log). Windows has no equivalent for child processes, so there THOR
    // is asked to stop over the command channel, and only terminated when that is not possible; escalate on timeout everywhere.
    const child = h.child
    if (process.platform === 'win32' && h.channel?.connected) {
      void h.channel.stop().then((stopping) => {
        if (!stopping) child.kill()
      })
    } else child.kill(process.platform === 'win32' ? undefined : 'SIGINT')
    const stillRunning = () => h.child === child && child.exitCode === null && child.signalCode === null
    h.killTimer = setTimeout(() => {
      if (!stillRunning()) return
      child.kill('SIGTERM')
      h.killTimer = setTimeout(() => {
        if (!stillRunning()) return
        this.addIssue(h, { origin: 'process', level: 'Warning', message: 'THOR did not respond to cancellation and had to be force-terminated. Partial results may be incomplete.', time: new Date().toISOString() })
        child.kill('SIGKILL')
      }, 5000)
    }, 15_000)
  }

  /** Cancels every scan, queued or running. With `closing`, THOR UI is on its way out and no scan starts afterwards. */
  cancelAll(closing = false) {
    if (closing) this.closing = true
    for (const id of this.runs.keys()) this.cancel(id)
  }

  /**
   * Ends every THOR process of this application at once (Exit now, while scans were still being cancelled): the steps that would have
   * escalated later do not happen once the application is gone.
   */
  killAll() {
    for (const h of this.runs.values()) {
      const child = h.child
      if (!child || child.exitCode !== null || child.signalCode !== null) continue
      try {
        child.kill(process.platform === 'win32' ? undefined : 'SIGKILL')
      } catch {
        /* it has ended */
      }
    }
  }

  // ---- Archiving and deleting scans that have ended ----

  private ended(h: Handle) {
    return h.summary.state !== 'Queued' && !ACTIVE.includes(h.summary.state)
  }

  /** Moves a scan that has ended into the archive, or back. The mark is kept in its run.json, so the scan stays archived after a restart. */
  archive(id: string, on: boolean): RunActionResult {
    const h = this.runs.get(id)
    if (!h) return { ok: false, error: 'This scan is not available.' }
    if (on && !this.ended(h)) return { ok: false, error: 'Only a scan that has ended can be archived.' }
    const before = h.summary.archivedAt
    h.summary.archivedAt = on ? new Date().toISOString() : undefined
    const error = this.persist(h)
    if (error) {
      h.summary.archivedAt = before
      return { ok: false, error: `The scan could not be ${on ? 'archived' : 'taken out of the archive'}: its run.json could not be written (${error}).` }
    }
    this.emit('update', h.summary)
    return { ok: true }
  }

  /**
   * The folder that deleting a scan removes for good. Only a scan that has ended, and only a folder that holds this scan's own run.json: a manifest
   * that names some other folder (the results folder, the top of a drive) is never followed. `gone` when the folder no longer exists.
   */
  removableFolder(id: string): { dir: string; gone?: boolean } | { error: string } {
    const h = this.runs.get(id)
    if (!h) return { error: 'This scan is not available.' }
    if (!this.ended(h)) return { error: 'This scan has not ended. Cancel it first.' }
    const dir = path.resolve(h.summary.config.outputDir)
    if (!fs.existsSync(dir)) return { dir, gone: true }
    if (path.dirname(dir) === dir || dir === path.resolve(this.getSettings().resultsDir)) return { error: `${dir} is not the folder of one scan, so it is not deleted.` }
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'))
      if (m?.config?.id !== id) return { error: `${dir} holds the results of another scan, so it is not deleted.` }
    } catch (e: any) {
      return { error: `The results folder could not be checked (${e?.code ?? e?.message ?? e}), so it is not deleted: ${dir}` }
    }
    return { dir }
  }

  /** Bytes in the results folder of a scan, measured now (for the question before it is deleted). Undefined when the folder cannot be read. */
  async folderBytes(id: string): Promise<number | undefined> {
    const h = this.runs.get(id)
    return h && folderSize(h.summary.config.outputDir)
  }

  /** Measures the results folder of a scan again, for the Size column, and announces a change. */
  private async measureFolder(h: Handle) {
    const bytes = await folderSize(h.summary.config.outputDir)
    // A scan deleted while it was being measured is not brought back.
    if (bytes === undefined || bytes === h.summary.diskBytes || this.runs.get(h.summary.config.id) !== h) return
    h.summary.diskBytes = bytes
    this.markDirty(h)
  }

  /**
   * Deletes the results folder of a scan that has ended, for good, and drops the scan. Its run.json goes last: a deletion that stops half
   * way (a file in use, no permission) leaves the scan listed with what is left, and trying again finds its manifest and finishes the job.
   */
  async remove(id: string): Promise<RunActionResult> {
    const target = this.removableFolder(id)
    if ('error' in target) return { ok: false, error: target.error }
    if (!target.gone) {
      try {
        for (const e of await fs.promises.readdir(target.dir)) if (e !== 'run.json') await fs.promises.rm(path.join(target.dir, e), { recursive: true, force: true })
        await fs.promises.rm(target.dir, { recursive: true, force: true })
      } catch (e: any) {
        const h = this.runs.get(id)
        if (h) void this.measureFolder(h)
        return { ok: false, error: `The folder could not be deleted completely (${e?.code ?? e?.message ?? e}). What is left is still listed, and you can try again: ${target.dir}` }
      }
    }
    this.forget(id)
    return { ok: true }
  }

  /** Scans that are queued or under way: while there are any, the results folder stays as it is (see reload). */
  busyCount(): number {
    return [...this.runs.values()].filter((h) => h.summary.state === 'Queued' || ACTIVE.includes(h.summary.state)).length
  }

  /**
   * Another results folder: the list is read again from `dirs`, the scan folders found there (audit M-14). It used to stay as it was until
   * the next start, which then dropped every earlier scan without a word. Refused while scans are queued or under way: a queued scan would
   * start in the old folder, a running one would vanish from the list. The scans of the old folder stay on disk and are listed again when
   * that folder is chosen again.
   */
  async reload(dirs: string[], onProgress?: (done: number, total: number) => void) {
    const busy = this.busyCount()
    if (busy) throw new Error(`${busy === 1 ? 'A scan is' : `${busy} scans are`} queued or running. The results folder can be changed when ${busy === 1 ? 'it has' : 'they have'} finished or ${busy === 1 ? 'was' : 'were'} cancelled.`)
    for (const h of this.runs.values()) {
      if (h.timer) clearInterval(h.timer)
      h.watcher?.close()
    }
    this.runs.clear()
    this.unreadableScans = []
    this.queue = []
    this.dirty.clear()
    this.records.clear()
    await this.restore(dirs, onProgress)
  }

  /** Drops a scan whose folder has been deleted. Nothing of it is written afterwards. */
  forget(id: string) {
    const h = this.runs.get(id)
    if (!h) return
    this.runs.delete(id)
    this.dirty.delete(h)
    this.records.clear()
  }

  findings(id: string, q: FindingQuery): FindingPage {
    const h = this.runs.get(id)
    if (!h) return { rows: [], filtered: 0, snapshotTotal: 0, latest: 0, modules: [], relevant: 0, hidden: 0, rev: 0 }
    return h.store.query(q)
  }

  private searchGeneration = 0

  async search(q: CrossScanQuery): Promise<CrossScanResult> {
    if (!q || typeof q.text !== 'string' || q.text.trim().length < 2 || q.text.length > 512) throw new Error('Enter between 2 and 512 characters.')
    if (q.runIds !== undefined && (!Array.isArray(q.runIds) || q.runIds.length === 0 || q.runIds.length > 10000 || q.runIds.some(id => typeof id !== 'string'))) throw new Error('Select at least one scan.')
    if (q.severity && !['all', 'Alert', 'Warning', 'Notice'].includes(q.severity)) throw new Error('Unknown severity.')
    const generation = ++this.searchGeneration
    const terms = searchTerms(q.text)
    if (!terms.length) throw new Error('Enter search text.')
    const ids = q.runIds ? new Set(q.runIds) : undefined
    const selected = [...this.runs.values()].filter(h => (!ids || ids.has(h.summary.config.id)) && (q.includeArchived || !h.summary.archivedAt))
      .sort((a, b) => b.summary.config.createdAt.localeCompare(a.summary.config.createdAt))
      .map(h => ({ h, upTo: h.store.size, rev: h.store.rev, state: h.summary.state }))
    const result: CrossScanResult = { rows: [], matched: 0, scansSearched: selected.length, truncated: false, searchedAt: new Date().toISOString(), query: structuredClone(q) }
    for (const { h, upTo, rev, state } of selected) {
      for (let offset = 0; offset < upTo; offset += 1000) {
        // Yield between chunks so cancellation, live log processing and other IPC calls remain responsive.
        await new Promise<void>(resolve => setImmediate(resolve))
        if (generation !== this.searchGeneration) throw new Error('Search superseded by a newer request.')
        if (this.runs.get(h.summary.config.id) !== h || h.store.rev !== rev) throw new Error('Scans or triage decisions changed during the search. Search again.')
        const matches = h.store.searchChunk(terms, q.severity ?? 'all', q.includeHidden !== false, offset, Math.min(upTo, offset + 1000))
        result.matched += matches.length
        for (const hit of matches) {
          if (result.rows.length >= 5000) break
          result.rows.push({ runId: h.summary.config.id, hostname: h.summary.config.sourceHostname, state, archived: !!h.summary.archivedAt, key: hit.key, hidden: hit.hidden, finding: structuredClone(hit.row), ...(hit.matchedHash ? { matchedHash: hit.matchedHash } : {}) })
        }
      }
    }
    result.truncated = result.matched > result.rows.length
    return result
  }

  // ---- What the reader decided about the findings of a scan (see triage.ts) ----

  private loadTriage(h: Handle) {
    const stored = readTriage(runPaths(h.summary.config).triage)
    h.triageProblem = stored.problem
    h.triageLocked = stored.locked
    h.store.loadTriage(stored.filters, stored.marks, stored.rules)
    // Which findings have a note: the list marks them and can show only them.
    h.store.setNoted(this.notes(h).keys())
  }

  /** Tries again to save the decisions that could not be saved (the folder was read-only, the disk full). */
  retryTriage(id: string): TriageState | undefined {
    const h = this.runs.get(id)
    if (!h) return undefined
    if (h.triageSaveError) this.saveTriage(h, true)
    return this.triageState(h)
  }

  /** Saved after every decision: the file is small, and a decision must not be lost to a crash or a closed window. */
  private saveTriage(h: Handle, retry = false) {
    const file = runPaths(h.summary.config).triage
    if (h.triageLocked) {
      const stored = retry ? readTriage(file) : undefined
      if (!stored || stored.locked) {
        // Whatever is in the file may be everything that was decided before: it is not replaced by what is known now.
        h.triageSaveError = `Nothing you decide now is saved: ${path.basename(file)} could not be read, and saving would replace it.`
        return
      }
      // It can be read now (a share that was offline, a lock released): what is in it is taken in together with what was decided
      // since, so that nothing in it is lost when it is written.
      const now = h.store.snapshot()
      const filters = [...stored.filters]
      for (const f of now.filters) if (!filters.some((g) => filterKey(g.text) === filterKey(f.text))) filters.push(f)
      const rules = [...stored.rules]
      for (const r of now.rules) if (!rules.some((g) => ruleKey(g.kind, g.name) === ruleKey(r.kind, r.name))) rules.push(r)
      h.store.loadTriage(filters.slice(0, MAX_FILTERS), new Map([...stored.marks, ...now.marks]), rules.slice(0, MAX_RULES_OFF))
      h.triageLocked = false
      h.triageProblem = stored.problem
    }
    const { filters, marks, rules } = h.store.snapshot()
    // A scan nobody made a decision about has no such file; one that had decisions and has none now keeps its (empty) file.
    if (filters.length === 0 && marks.size === 0 && rules.length === 0 && !fs.existsSync(file) && !h.triageSaveError) return
    try {
      writeTriage(file, h.summary.config.id, filters, marks, rules)
      h.triageSaveError = undefined
    } catch (e: any) {
      h.triageSaveError = `The decisions could not be saved to ${path.basename(file)}: ${writeProblem(e)}.`
    }
  }

  private triageState(h: Handle): TriageState {
    const notes = this.notes(h)
    return {
      ...h.store.state(),
      file: runPaths(h.summary.config).triage,
      problem: h.triageProblem,
      saveError: h.triageSaveError,
      ...(notes.problem ? { notesProblem: notes.problem } : {}),
      ...(notes.locked ? { notesLocked: true } : {})
    }
  }

  triage(id: string): TriageState | undefined {
    const h = this.runs.get(id)
    return h && this.triageState(h)
  }

  /** Hides every finding that contains the text, the ones that are there and the ones that arrive. */
  addFilter(id: string, text: string): AddFilterResult {
    const h = this.runs.get(id)
    if (!h) return { ok: false, error: 'This scan is not available.' }
    const r = h.store.addFilter(text, newId(), new Date().toISOString())
    if (!r.ok) return r
    if (!r.duplicate) this.saveTriage(h)
    return { ...r, state: this.triageState(h) }
  }

  removeFilter(id: string, filterId: string): TriageState | undefined {
    const h = this.runs.get(id)
    if (!h) return undefined
    if (h.store.removeFilter(filterId)) this.saveTriage(h)
    return this.triageState(h)
  }

  clearFilters(id: string): TriageState | undefined {
    const h = this.runs.get(id)
    if (!h) return undefined
    if (h.store.clearFilters() > 0) this.saveTriage(h)
    return this.triageState(h)
  }

  /** Removes several filters at once, and saves once: the Undo of an import. */
  removeFilters(id: string, ids: string[]): TriageState | undefined {
    const h = this.runs.get(id)
    if (!h) return undefined
    if (h.store.removeFilters(ids) > 0) this.saveTriage(h)
    return this.triageState(h)
  }

  /** The filters and deactivated rules of a scan as they are saved, for an export, and the scan they belong to. */
  filtersOf(id: string): { filters: ExclusionFilter[]; rules: DeactivatedRule[]; config: RunConfig } | undefined {
    const h = this.runs.get(id)
    if (!h) return undefined
    const { filters, rules } = h.store.snapshot()
    return { filters, rules, config: h.summary.config }
  }

  // ---- The rules that matched the findings of a scan (the Matching rules tab) ----

  rules(id: string): RuleList | undefined {
    return this.runs.get(id)?.store.ruleList()
  }

  ruleDetail(id: string, key: string): RuleDetail | undefined {
    return this.runs.get(id)?.store.ruleDetail(key)
  }

  /**
   * Deactivates rules (named by key, as the page has them): a finding is hidden when every rule that matched it is deactivated. All of
   * them or none; saved once. `createdAt` is given back by an Undo, so a rule keeps the time it was first deactivated.
   */
  deactivateRules(id: string, list: { key: string; createdAt?: string }[]): RuleChangeResult {
    const h = this.runs.get(id)
    if (!h) return { ok: false, error: 'This scan is not available.' }
    const now = new Date().toISOString()
    const rules: DeactivatedRule[] = []
    for (const item of list) {
      const id = parseRuleKey(item.key)
      const checked = id && checkRule(id.name, id.kind)
      if (!checked || !checked.ok) return { ok: false, error: 'That is not a rule of THOR’s log.', state: this.triageState(h) }
      rules.push({ name: checked.name, kind: checked.kind, createdAt: item.createdAt && !Number.isNaN(Date.parse(item.createdAt)) ? item.createdAt : now })
    }
    const r = h.store.setRulesOff(rules)
    if (!r.ok) return { ok: false, error: r.error, state: this.triageState(h) }
    if (r.changed.length > 0) this.saveTriage(h)
    return { ok: true, changed: r.changed, findings: r.findings, bySeverity: r.bySeverity, shared: r.shared, partial: r.partial, kept: r.kept, state: this.triageState(h) }
  }

  /** Activates deactivated rules again: their findings are listed again, unless a filter hides them. Saved once. */
  activateRules(id: string, keys: string[]): RuleChangeResult {
    const h = this.runs.get(id)
    if (!h) return { ok: false, error: 'This scan is not available.' }
    const r = h.store.setRulesOn(keys)
    if (r.changed.length > 0) this.saveTriage(h)
    return { ok: true, changed: r.changed, findings: r.findings, bySeverity: r.bySeverity, state: this.triageState(h) }
  }

  /** Filter sets that were read and previewed, waiting for Import or Cancel. Import applies exactly what was shown. */
  private pendingImports = new Map<string, { runId: string; set: FilterSet; file: string }>()

  /**
   * What a filter set that was read and checked would do in this scan: shown before anything is applied. The set is kept under a token
   * until it is imported (or another one is read).
   */
  previewFilterImport(id: string, set: FilterSet, file: string): FilterImportPreview | undefined {
    const h = this.runs.get(id)
    if (!h) return undefined
    const token = crypto.randomBytes(12).toString('hex')
    // A preview that was never answered is forgotten after a few others: one person reads one file at a time.
    while (this.pendingImports.size >= 8) this.pendingImports.delete(this.pendingImports.keys().next().value as string)
    this.pendingImports.set(token, { runId: id, set, file })
    const p = h.store.previewFilters(
      set.filters.map((f) => f.text),
      set.rules
    )
    return {
      ...p,
      token,
      file,
      ...(set.name ? { name: set.name } : {}),
      ...(set.description ? { description: set.description } : {}),
      ...(set.appVersion ? { appVersion: set.appVersion } : {}),
      ...(set.exportedAt ? { exportedAt: set.exportedAt } : {}),
      total: set.filters.length,
      totalRules: set.rules.length,
      repeated: set.repeated
    }
  }

  /** Drops a previewed set that will not be imported. */
  cancelFilterImport(token: string) {
    this.pendingImports.delete(token)
  }

  /**
   * Adds the filters of a previewed set to the scan, in one step: merged with the filters it has (never replacing them), each text once,
   * saved once. The findings are counted again here: a running scan has more of them than when the preview was made.
   */
  importFilters(id: string, token: string): FilterImportResult {
    const pending = this.pendingImports.get(token)
    const h = this.runs.get(id)
    if (!pending || pending.runId !== id) return { ok: false, error: 'This import is not available any more. Choose Import again.' }
    if (!h) return { ok: false, error: 'This scan is not available.' }
    const now = new Date().toISOString()
    // A filter or a rule keeps the time it was first made, when the file says it: it is the same decision, used again in another case.
    // The rules first: when the filters are then refused (too many), the rules are taken back, so that nothing of the set is applied.
    const rules = h.store.setRulesOff(pending.set.rules.map((r) => ({ name: r.name, kind: r.kind, createdAt: r.createdAt ?? now })))
    if (!rules.ok) return { ok: false, error: rules.error, file: pending.file, state: this.triageState(h) }
    const r = h.store.addFilters(pending.set.filters.map((f) => ({ text: f.text, id: newId(), createdAt: f.createdAt ?? now })))
    if (!r.ok) {
      h.store.setRulesOn(rules.changed)
      return { ok: false, error: r.error, file: pending.file, state: this.triageState(h) }
    }
    this.pendingImports.delete(token)
    if (r.added.length > 0 || rules.changed.length > 0) this.saveTriage(h)
    const bySeverity = { ...r.newlyHiddenBySeverity }
    for (const k of ['Alert', 'Warning', 'Notice'] as const) bySeverity[k] += rules.bySeverity[k]
    return {
      ok: true,
      added: r.added.map((f) => f.id),
      addedRules: rules.changed,
      skipped: r.skipped + rules.skipped,
      newlyHidden: r.newlyHidden + rules.findings,
      newlyHiddenBySeverity: bySeverity,
      kept: r.kept + rules.kept,
      file: pending.file,
      state: this.triageState(h)
    }
  }

  /** The Undo of an import: removes the filters it added and activates the rules it deactivated, in one step, saved once. */
  undoImport(id: string, filterIds: string[], ruleKeys: string[]): TriageState | undefined {
    const h = this.runs.get(id)
    if (!h) return undefined
    const removed = h.store.removeFilters(filterIds)
    const on = h.store.setRulesOn(ruleKeys)
    if (removed > 0 || on.changed.length > 0) this.saveTriage(h)
    return this.triageState(h)
  }

  /**
   * Marks a finding relevant, or takes the mark off. The finding is named by its number in this scan and its identity (the key the page
   * read with the row): a number that names another finding now is refused, and so is a mark beyond the most a scan can keep.
   */
  setRelevant(id: string, seq: number, on: boolean, key?: string): TriageState | undefined {
    const h = this.runs.get(id)
    if (!h || !Number.isInteger(seq) || seq < 0) return undefined
    const before = h.store.rev
    const r = h.store.setRelevant(seq, on, new Date().toISOString(), key)
    if (r === 'missing') return undefined
    if (r === 'changed') return { ...this.triageState(h), refused: 'That finding is not the one you saw any more: the scan log was read again. Nothing was marked.' }
    if (r === 'full') return { ...this.triageState(h), refused: `A scan can hold at most ${MAX_MARKS.toLocaleString('en-US')} relevant findings. Take the mark off some first.` }
    if (h.store.rev !== before) this.saveTriage(h)
    return this.triageState(h)
  }

  private notes(h: Handle) {
    return h.notes ??= new NotesStore(path.join(h.summary.config.outputDir, 'analyst-notes.json'))
  }

  note(id: string, seq: number): NoteState {
    const h = this.runs.get(id)
    const key = Number.isInteger(seq) && seq >= 0 ? h?.store.key(seq) : undefined
    if (!h || !key) throw new Error('Finding not found')
    const notes = this.notes(h)
    return { key, note: notes.get(key), ...(notes.locked ? { problem: notes.problem } : notes.problem ? { notice: notes.problem } : {}) }
  }

  setNote(id: string, seq: number, key: string, text: string, expectedAt?: string): NoteState {
    const h = this.runs.get(id)
    if (!h || h.store.key(seq) !== key) throw new Error('The finding changed. Reopen it before saving your note.')
    const note = this.notes(h).set(key, text, expectedAt)
    h.store.setNoted(key, !!note)
    return { key, note }
  }

  /**
   * What a handover of this scan has to say about itself: decisions or notes that were not saved, or not read. The export is not refused
   * for them (it may be the only way to keep the decisions); the report states them.
   */
  private handoverCaveats(h: Handle): string[] {
    const notes = this.notes(h)
    const out: string[] = []
    if (h.triageSaveError) out.push(`The relevant marks in this handover were not saved with the scan. ${h.triageSaveError} This handover may be the only record of them.`)
    if (h.triageProblem) out.push(`Decisions saved earlier for this scan could not be used: ${h.triageProblem} This handover holds the findings marked relevant since.`)
    if (notes.problem) out.push(notes.locked ? `Analyst notes could not be read: ${notes.problem} This handover has no notes from that file.` : notes.problem)
    return out
  }

  /**
   * The findings marked relevant, with every reason and the notes, and, when asked, the findings that have a note but are not marked
   * relevant (after the relevant ones, in the list's order).
   */
  async handover(id: string, opts: { includeNoted?: boolean } = {}): Promise<Handover> {
    const h = this.runs.get(id)
    if (!h) throw new Error('Scan not found')
    const relevant = h.store.query({ relevantOnly: true, offset: 0, limit: 5001, upTo: h.store.size })
    const noted = opts.includeNoted ? h.store.query({ withNotes: true, offset: 0, limit: 5001, upTo: h.store.size }).rows.filter((r) => !r.relevant) : []
    const rows = [...relevant.rows, ...noted]
    if (rows.length === 0) throw new Error(opts.includeNoted ? 'Mark the findings you want to hand over as relevant, or write a note on them, first.' : 'Mark the findings you want to hand over as relevant first.')
    if (relevant.filtered + noted.length > 5000) throw new Error('Export at most 5,000 findings at a time.')
    const selected = rows.map(row => ({ row: structuredClone(row), key: h.store.key(row.seq)!, note: this.notes(h).get(h.store.key(row.seq)!) }))
    const caveats = this.handoverCaveats(h)
    const selection = noted.length > 0
      ? `All findings marked relevant at export time, and the ${noted.length === 1 ? 'finding' : `${noted.length} findings`} with an analyst note that ${noted.length === 1 ? 'is' : 'are'} not marked relevant, regardless of list filters.`
      : 'All findings marked relevant at export time, regardless of list filters.'
    const data: Handover = { version: 1, exportedAt: new Date().toISOString(), selection, scan: structuredClone(h.summary), issues: structuredClone(h.issues.slice(0, HANDOVER_ISSUES)), ...(h.issues.length > HANDOVER_ISSUES ? { issuesOmitted: h.issues.length - HANDOVER_ISSUES } : {}), ...(caveats.length ? { caveats } : {}), findings: [] }
    // Read the original records, including every reason, rather than the abbreviated details shown in the UI.
    let bytes = 0
    for (const item of selected) {
      if (h.store.key(item.row.seq) !== item.key) throw new Error('The scan log changed during export. Try again.')
      const loc = h.store.location(item.row.seq)!
      bytes += loc.length + Buffer.byteLength(item.note?.text ?? '')
      if (bytes > 64 * 1024 * 1024) throw new Error('The selected findings exceed the 64 MB export limit.')
      const text = await readRecordText(h.summary.jsonPath, loc.offset, loc.length)
      if (recordKey(text) !== keyHash(item.key)) throw new Error('The scan log changed during export. Try again.')
      data.findings.push({ ...item, record: JSON.parse(text) })
    }
    return data
  }

  /**
   * The record of a finding, read from THOR's log where the list found it. The text read there must be the record the list was made from
   * (its key): a log that was changed or replaced since would otherwise show another record under the row.
   */
  private async record(id: string, seq: number) {
    const h = this.runs.get(id)
    const loc = h?.store.location(seq)
    const key = h?.store.key(seq)
    if (!h || !loc || !key) throw new Error('Finding not found')
    const cacheKey = `${id}:${seq}:${key}`
    let rec: { text: string; obj: any }
    try {
      rec = await this.records.load(cacheKey, h.summary.jsonPath, loc.offset, loc.length, (text) => recordKey(text) === keyHash(key))
    } catch (e: any) {
      if (e?.code === 'ENOENT') throw new Error(`THOR's log of this scan (${path.basename(h.summary.jsonPath)}) is not in the scan's folder any more: the details of a finding cannot be read.`)
      if (e?.code === 'EACCES' || e?.code === 'EPERM') throw new Error(`THOR's log of this scan (${path.basename(h.summary.jsonPath)}) cannot be read: no permission.`)
      if (e instanceof RecordMismatch || e instanceof SyntaxError) throw new Error('THOR’s log of this scan changed after it was read: this finding’s record is not where it was. Restart THOR UI to read the log again.')
      throw e
    }
    return { h, rec, loc }
  }

  async finding(id: string, seq: number): Promise<FindingDetail> {
    const { h, rec, loc } = await this.record(id, seq)
    const row = h.store.row(seq)!
    const hiddenBy = h.store.hiddenBy(seq)
    return {
      ...buildDetail(rec.obj, row, loc.length),
      recordKey: h.store.key(seq),
      localPath: row.path ? localPathFor(row.path, h.summary.config.mappings) : undefined,
      ...(hiddenBy > 0 ? { hiddenBy } : {}),
      ...(h.store.hiddenByRules(seq) ? { hiddenByRules: true } : {})
    }
  }

  async reasons(id: string, seq: number, q: { search?: string; offset: number; limit: number }): Promise<ReasonsPage> {
    const { h, rec } = await this.record(id, seq)
    const page = buildReasons(rec.obj, q)
    // Each reason with the rule behind it, so that the page can show its findings or deactivate it (and says when it is off).
    const reasons: any[] = Array.isArray(rec.obj?.reasons) ? rec.obj.reasons : []
    return {
      ...page,
      items: page.items.map((x) => {
        const rule = ruleOf(reasons[x.index])
        if (!rule) return x
        const key = ruleKey(rule.kind, rule.name)
        return { ...x, ruleKey: key, ...(h.store.isRuleOff(key) ? { ruleOff: true } : {}) }
      })
    }
  }

  /** Complete original record as pretty-printed JSON. */
  async raw(id: string, seq: number): Promise<string> {
    const { rec } = await this.record(id, seq)
    return JSON.stringify(rec.obj, null, 2)
  }

  issues(id: string): IssueRow[] {
    return this.runs.get(id)?.issues ?? []
  }

  diagnostics(id: string): RunDiagnostics | undefined {
    const h = this.runs.get(id)
    if (!h) return
    const cfg = h.summary.config
    const p = runPaths(cfg)
    const stat = (file: string) => {
      try {
        return { exists: true, size: fs.statSync(file).size }
      } catch {
        return { exists: false, size: undefined }
      }
    }
    const files = [
      { label: 'THOR log (JSON Lines)', path: p.jsonl },
      { label: 'Text log', path: p.text },
      { label: 'HTML report', path: p.html },
      { label: 'File hashes and scores (CSV)', path: p.csv },
      ...(cfg.auditTrail ? [{ label: 'Audit trail', path: p.audit }] : []),
      { label: 'Resource samples', path: p.usage },
      { label: 'Skipped elements', path: p.skipped },
      { label: 'Hidden and relevant findings (triage)', path: p.triage },
      { label: 'Analyst notes', path: path.join(cfg.outputDir, 'analyst-notes.json') },
      ...(h.summary.progressFile ? [{ label: 'Progress stream', path: h.summary.progressFile }] : []),
      { label: 'Process output', path: p.stdout },
      { label: 'Run manifest', path: path.join(cfg.outputDir, 'run.json') }
    ].map((f) => ({ ...f, ...stat(f.path) }))
    let stdoutTail = ''
    let stdoutBytes = 0
    try {
      // Only the end is shown: read from there, not the whole file (it can be large, and this runs in the main process).
      const fd = fs.openSync(p.stdout, 'r')
      try {
        stdoutBytes = fs.fstatSync(fd).size
        const length = Math.min(stdoutBytes, 16_384)
        const buf = Buffer.alloc(length)
        fs.readSync(fd, buf, 0, length, stdoutBytes - length)
        stdoutTail = buf.toString('utf8')
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      /* none captured */
    }
    return {
      command: this.command(id) ?? '',
      stdoutTail,
      stdoutBytes,
      files,
      logBytesRead: h.tailer?.bytesRead ?? 0,
      logResets: h.tailer?.resets ?? 0
    }
  }
}
