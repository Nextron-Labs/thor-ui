import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { plural } from '../../shared/format'
import { scanFormToDraft, type ScanForm } from '../../shared/scanForm'
import type { IssueRow, RunConfig, RunState, RunSummary, ScanDraft, ScanOrigin } from '../../shared/types'
import { parseTemplate, refName, resolveText, resolveValue, type Lookup, type Ref } from '../../shared/workflow/refs'
import { itemLabels } from '../../shared/workflow/labels'
import { checkDefinitionShape } from '../../shared/workflow/schema'
import { allExecs, deriveStatus, failedItemSteps, finalStatus, hasActiveWork, listEntry, loopOf, needsAttention, onlyCleanupLeft, outstanding, type RunView } from '../../shared/workflow/status'
import { clone, isCleanup, newId, placedSteps, SHELLS, templateFields } from '../../shared/workflow/steps'
import {
  isForEach,
  isLoopExec,
  type Attempt,
  type CleanupStep,
  type ExecTarget,
  type ForEachNode,
  type ItemRun,
  type LoopExec,
  type Outcome,
  type ParamValue,
  type RetryPlan,
  type RunListEntry,
  type SecretSpot,
  type ShellInfo,
  type Step,
  type StepExec,
  type WfRecord,
  type WfValue,
  type WorkflowActionResult,
  type WorkflowDefinition,
  type WorkflowIssue,
  type WorkflowRun
} from '../../shared/workflow/types'
import { errorsOf, validateDefinition } from '../../shared/workflow/validate'
import type { PreparedScan } from '../scanPrepare'
import { endAllNow, runScript } from './exec'
import { FindError, FindStopped, findFiles, findFolders } from './find'
import { parseOutputs } from './outputs'
import { publishReports } from './publish'
import { CONCEALED, MIN_SECRET_LENGTH, conceal, redact, reveal, secretsIn } from './redact'
import type { WorkflowStore } from './store'

/**
 * Runs workflows. Each run is driven from its record: whatever can start next (a step that runs once, more items of the For each, cleanup)
 * is started, and when it ends the run is looked at again. The record is written before anything is started, so after a crash it shows what
 * may have started. Scans go through the same checks and the same queue as any other scan, so the limits on concurrent scans, the CPU budget
 * and the license apply to them too.
 */

/** How the engine reaches the scans of the application. */
export interface ScanService {
  prepare(draft: ScanDraft, origin: ScanOrigin): Promise<PreparedScan>
  enqueue(cfg: RunConfig): RunSummary
  get(id: string): RunSummary | undefined
  issues(id: string): IssueRow[]
  cancel(id: string): void
  subscribe(listener: (s: RunSummary) => void): () => void
}

export interface EngineDeps {
  store: WorkflowStore
  scans: ScanService
  shells: () => ShellInfo[]
  /** Replaceable in tests. */
  exec?: typeof runScript
  /** How often a scan that has to wait (license check busy, thor-util at work) is tried again. */
  waitRecheckMs?: number
  /** Time a command gets to end before it is killed. */
  killGraceMs?: number
  /** Minutes stand for this many milliseconds (tests make time limits short). */
  minuteMs?: number
  /**
   * What would make every item fail, checked before a run starts (a workflow with a scan step and no THOR folder or no license): one refusal
   * at the start instead of the same refusal for each of 40 items (audit L-56).
   */
  preflight?: (def: WorkflowDefinition) => WorkflowIssue[]
}

type StepResult =
  | { kind: 'succeeded'; outputs: Record<string, WfValue> }
  | { kind: 'failed'; error: string; timedOut?: boolean; notLaunched?: boolean }
  | { kind: 'blocked'; reason: string }
  | { kind: 'cancelled'; reason?: string; external?: boolean }
  | { kind: 'uncertain'; reason: string }

const RESULT_KINDS: StepResult['kind'][] = ['succeeded', 'failed', 'blocked', 'cancelled', 'uncertain']

type ExecOutcome = 'succeeded' | 'failed' | 'blocked' | 'cancelled' | 'external-cancel' | 'uncertain'

interface Live {
  run: WorkflowRun
  secrets: Map<string, string>
  /** Regular work: Stop ends it. */
  controllers: Set<AbortController>
  /** Cleanup: Stop does not end it (Stop is what starts it). */
  cleanupControllers: Set<AbortController>
  /** The controller of each step that runs, so that one command can be ended on its own (End this command). */
  execControllers: Map<StepExec, AbortController>
  running: Set<StepExec>
  itemsInFlight: Set<number>
  kickScheduled: boolean
  cleaningUp: boolean
  saveTimer?: NodeJS.Timeout
  emitTimer?: NodeJS.Timeout
  saveError?: string
  /** The output of each command while it runs, by `<item or "run">:<step id>`; not saved (audit L-60: "No output." until it had ended). */
  outputs: Map<string, { tail: string; bytes: number }>
  outputTimer?: NodeJS.Timeout
}

const TERMINAL_SCAN: RunState[] = ['Completed', 'Completed with issues', 'Failed', 'Cancelled', 'Interrupted']
const DONE: StepExec['status'][] = ['succeeded', 'skipped', 'not-needed', 'cancelled', 'failed', 'blocked']
const FINAL_ITEM: ItemRun['status'][] = ['completed', 'failed', 'skipped', 'cancelled', 'not-run']

const now = () => new Date().toISOString()
const stampOf = (iso: string) => iso.replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
const isRecord = (v: WfValue | undefined): v is WfRecord => !!v && typeof v === 'object' && !Array.isArray(v)
const newExec = (stepId: string): StepExec => ({ stepId, status: 'pending', attempts: [] })
/** How a step ended, after "that step …". */
const ENDED_AS: Partial<Record<StepExec['status'], string>> = {
  pending: 'has not run',
  waiting: 'has not started yet',
  running: 'is still running',
  'retry-wait': 'waits to try again',
  failed: 'failed',
  blocked: 'could not start',
  skipped: 'was skipped',
  cancelled: 'was cancelled',
  uncertain: 'has an unknown outcome',
  'not-needed': 'did not run (not needed)'
}
/** The person's decisions about a step whose outcome was unknown, as the record of the run says them. */
const DECIDED: Record<'run-again' | 'treated-as-failed' | 'treated-as-done', string> = {
  'run-again': 'ran it again (its outcome was unknown)',
  'treated-as-failed': 'marked it as failed (its outcome was unknown)',
  'treated-as-done': 'marked it as done (its outcome was unknown)'
}
const CONTINUE_FIRST = 'Choose Continue first: THOR UI then asks for the secrets again, and you can decide about each step here.'
const CLOSING = 'THOR UI is closing: nothing new starts now.'
/** Why a command was ended: the person chose End this command (audit M-44), not Stop. */
const ENDED_BY_YOU = 'ended-by-you'
/** The last non-empty line of a command's (already concealed) output, shortened for a one-line reason. */
const lastLine = (tail: string) => {
  const line = tail.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() ?? ''
  return line.length > 200 ? `${line.slice(0, 199)}…` : line
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done)
  })
}

export class WorkflowEngine extends EventEmitter {
  private lives = new Map<string, Live>()
  private scanWaiters = new Map<string, (s: RunSummary) => void>()
  private unsubscribe: () => void
  /** THOR UI is closing (stopAll): no run starts or goes on from what the person does any more. */
  private closing = false

  constructor(private deps: EngineDeps) {
    super()
    this.unsubscribe = deps.scans.subscribe((s) => this.scanWaiters.get(s.config.id)?.(s))
  }

  dispose() {
    this.unsubscribe()
  }

  // ---- Loading and listing ----

  /** Loads the runs of the results folder. Run after the scans have been restored: a scan step is reconciled with its scan. */
  restore(): string[] {
    this.lives.clear()
    const { runs, problems } = this.deps.store.loadRuns()
    for (const run of runs) {
      try {
        const live = this.newLive(run, new Map())
        // A run paused by the person, or waiting for a decision, had nothing in progress: it stays as it was.
        const waiting = !hasActiveWork(run) && (run.control.pause?.reason === 'user' || needsAttention(run))
        if ((!run.endedAt && !waiting) || hasActiveWork(run)) this.reconcile(live)
        run.status = deriveStatus(run)
      } catch (e: any) {
        this.lives.delete(run.id)
        problems.push(`The workflow run ${run.id} (${run.definition?.name ?? 'unknown workflow'}) could not be loaded: ${e?.message ?? e}`)
      }
    }
    return problems
  }

  private newLive(run: WorkflowRun, secrets: Map<string, string>): Live {
    const live: Live = { run, secrets, controllers: new Set(), cleanupControllers: new Set(), execControllers: new Map(), running: new Set(), itemsInFlight: new Set(), kickScheduled: false, cleaningUp: false, outputs: new Map() }
    this.lives.set(run.id, live)
    return live
  }

  list(): RunListEntry[] {
    const out: RunListEntry[] = []
    for (const l of this.lives.values()) {
      // One run that cannot be summed up does not take the list of runs with it (audit M-48).
      try {
        out.push(listEntry(l.run))
      } catch (e: any) {
        console.error(`The workflow run ${l.run.id} could not be listed: ${e?.message ?? e}`)
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  get(id: string): RunView | undefined {
    const live = this.lives.get(id)
    if (!live) return
    // A work folder that was left in place and is gone now (removed by hand, or by a cleanup tried again) is no longer an open action (audit L-58).
    let gone = false
    for (const i of loopOf(live.run)?.items ?? []) {
      if (i.workDirLeft && !fs.existsSync(i.workDirLeft)) {
        i.workDirLeft = undefined
        gone = true
      }
    }
    if (gone) this.save(live)
    return {
      run: live.run,
      folder: this.deps.store.runFolder(live.run),
      outstanding: outstanding(live.run),
      saveError: live.saveError,
      missingSecrets: this.missingSecrets(live),
      ...(live.outputs.size ? { liveOutput: Object.fromEntries(live.outputs) } : {})
    }
  }

  /**
   * Work in progress, or a run that goes on by itself: one between two of its steps, and one that is stopping, until its end is recorded
   * (audit M-43: between the phases of a stop the count was 0 for a moment, and the quit guard left before the workflow cleanup had run).
   * Not: a run that waits for the person, one paused with nothing running, one that THOR UI's last end interrupted.
   */
  private isActive(l: Live): boolean {
    if (l.running.size > 0 || l.itemsInFlight.size > 0 || l.cleaningUp) return true
    const r = l.run
    if (r.interruptedAt) return false
    if (hasActiveWork(r)) return true
    if (r.endedAt) return false
    if (r.control.stop) return true
    return !r.control.pause && !needsAttention(r)
  }

  /** Runs at work (the quit guard asks before they are stopped, and waits until they have ended). */
  activeCount(): number {
    return [...this.lives.values()].filter((l) => this.isActive(l)).length
  }

  /**
   * The names of the runs that wait for the person (a decision, the choice of items). What they set up stays in place while they wait (a
   * mounted image, a connection), so closing THOR UI names them (audit L-59).
   */
  waiting(): string[] {
    return [...this.lives.values()].filter((l) => !this.isActive(l) && !l.run.endedAt && !l.run.interruptedAt && needsAttention(l.run)).map((l) => l.run.definition.name)
  }

  // ---- Starting ----

  start(def: WorkflowDefinition, params: Record<string, ParamValue>, secrets: Record<string, string>): { run: WorkflowRun } | { issues: WorkflowIssue[] } {
    if (this.closing) return { issues: [{ message: CLOSING, severity: 'error' }] }
    // The full shape first: a step of a kind this version does not know never starts (audit M-49).
    try {
      checkDefinitionShape(def)
    } catch (e: any) {
      return { issues: [{ message: e?.message ?? String(e), severity: 'error' }] }
    }
    // A workflow from a file starts once the person has looked at what it runs (audit M-47).
    if (def.imported && !def.imported.reviewedAt) return { issues: [{ message: `“${def.name}” was imported and has not been reviewed yet. Review the commands it runs and where it publishes first.`, severity: 'error' }] }
    const issues = [...errorsOf(validateDefinition(def, { shells: this.deps.shells() })), ...(this.deps.preflight?.(def) ?? [])]
    const values: WorkflowRun['params'] = {}
    const secretMap = new Map<string, string>()
    for (const p of def.parameters) {
      if (p.type === 'secret') {
        const v = secrets[p.name] ?? ''
        if (!v && p.required) issues.push({ message: `Enter the secret “${p.label || p.name}”.`, severity: 'error', field: `params.${p.name}` })
        else if (v && v.length < MIN_SECRET_LENGTH) issues.push({ message: `The secret “${p.label || p.name}” is too short to be concealed in output reliably. Use at least ${MIN_SECRET_LENGTH} characters.`, severity: 'error', field: `params.${p.name}` })
        if (v) {
          secretMap.set(p.name, v)
          values[p.name] = { secret: true }
        }
        continue
      }
      const v = params[p.name] ?? p.default
      const empty = v === undefined || (typeof v === 'string' ? !v.trim() : v.length === 0)
      if (empty && p.required) issues.push({ message: `Enter a value for “${p.label || p.name}”.`, severity: 'error', field: `params.${p.name}` })
      if (v === undefined) continue
      if (p.type === 'list' && !(Array.isArray(v) && v.every((x) => typeof x === 'string'))) issues.push({ message: `“${p.label || p.name}” must be a list.`, severity: 'error', field: `params.${p.name}` })
      if (p.type === 'table' && !(Array.isArray(v) && v.every((r) => Array.isArray(r) && r.length === (p.columns?.length ?? 0)))) issues.push({ message: `Every row of “${p.label || p.name}” needs a value for every column.`, severity: 'error', field: `params.${p.name}` })
      if ((p.type === 'text' || p.type === 'path') && typeof v !== 'string') issues.push({ message: `“${p.label || p.name}” must be a text.`, severity: 'error', field: `params.${p.name}` })
      values[p.name] = v
    }
    if (issues.length) return { issues }
    const run: WorkflowRun = {
      format: 'thor-ui-workflow-run',
      schema: 1,
      id: newId().slice(0, 8),
      definition: clone(def),
      params: values,
      status: 'running',
      createdAt: now(),
      control: {},
      nodes: def.steps.map((n) => (isForEach(n) ? { nodeId: n.id, status: 'pending', items: [] } : newExec(n.id))),
      cleanup: def.cleanup.map((s) => newExec(s.id)),
      actions: []
    }
    const live = this.newLive(run, secretMap)
    this.save(live, true)
    this.kick(live)
    return { run }
  }

  // ---- Values ----

  private stepById(run: WorkflowRun, id: string): Step | CleanupStep | undefined {
    return placedSteps(run.definition).find((p) => p.step.id === id)?.step
  }

  private loopNode(run: WorkflowRun): ForEachNode | undefined {
    return run.definition.steps.find(isForEach)
  }

  private paramValue(live: Live, name: string): WfValue | undefined {
    const p = live.run.definition.parameters.find((x) => x.name === name)
    if (!p) return
    if (p.type === 'secret') return live.secrets.get(name)
    const v = live.run.params[name]
    if (v === undefined || (typeof v === 'object' && !Array.isArray(v))) return
    if (p.type === 'table') return (v as string[][]).map((row) => Object.fromEntries((p.columns ?? []).map((c, i) => [c, row[i] ?? ''])))
    return v as WfValue
  }

  /** The execution of the step with this key, in the item first and then at the top level. */
  private execByKey(live: Live, key: string, item?: ItemRun): { exec?: StepExec; step?: Step | CleanupStep; loop?: LoopExec } {
    const run = live.run
    const def = run.definition
    const loopNode = this.loopNode(run)
    if (item && loopNode) {
      const i = loopNode.steps.findIndex((s) => s.key === key)
      if (i >= 0) return { exec: item.steps[i], step: loopNode.steps[i] }
    }
    const n = def.steps.findIndex((s) => s.key === key)
    if (n >= 0) {
      const node = def.steps[n]
      const exec = run.nodes[n]
      return isForEach(node) ? { loop: exec as LoopExec } : { exec: exec as StepExec, step: node }
    }
    return {}
  }

  /**
   * `cleanup`: values for a cleanup step. It also gets what a step that failed, timed out or was stopped reported before it ended (its last
   * attempt's outputs): a device that step attached has to be let go, and the cleanup used to get an empty DEVICE (audit M-37).
   */
  private lookupFor(live: Live, item?: ItemRun, locals: Record<string, string> = {}, cleanup = false): Lookup {
    const run = live.run
    return (p) => {
      const name = p.join('.')
      if (name in locals) return locals[name]
      const [root, a, b] = p
      if (root === 'params' && p.length === 2) return this.paramValue(live, a)
      if (root === 'run' && p.length === 2) return a === 'id' ? run.id : a === 'started' ? stampOf(run.createdAt) : undefined
      if (root === 'item' && item) {
        const value = this.itemValue(live, item)
        if (p.length === 1) return typeof value === 'string' ? value : undefined
        if (p.length === 2 && isRecord(value)) return value[a]
        return
      }
      if (root === 'steps' && p.length === 3) {
        const found = this.execByKey(live, a, item)
        if (found.loop) {
          const items = found.loop.items
          if (b === 'total') return String(items.length)
          if (b === 'completed') return String(items.filter((i) => i.status === 'completed').length)
          if (b === 'failed') return String(items.filter((i) => i.status === 'failed' || i.status === 'skipped').length)
          return
        }
        if (found.exec?.status === 'succeeded') return this.realOutput(live, found.exec, b)
        if (cleanup && found.exec) {
          const last = [...found.exec.attempts].reverse().find((x) => x.outputs)
          return last ? this.realOutput(live, last, b) : undefined
        }
        return undefined
      }
    }
  }

  /** Why a reference has no value, in words: the value and the step by name, the reference itself only as a hint. */
  private missingReason(live: Live, ref: Ref, item?: ItemRun): string {
    const [root, a, b] = ref.path
    const unknownSecret = (spots: SecretSpot[] | undefined) => {
      const name = secretsIn(spots).find((n) => !live.secrets.has(n))
      if (!name) return
      const p = live.run.definition.parameters.find((x) => x.name === name)
      return `Needs the secret “${p?.label || name}”, which is part of ${ref.raw} and is not known: secrets are not kept when THOR UI ends. ${live.run.interruptedAt ? 'Choose Continue' : 'Choose Retry'} to enter it again.`
    }
    if (root === 'item' && item) {
      const why = unknownSecret(item.valueSpots)
      if (why) return why
    }
    if (root === 'steps') {
      const found = this.execByKey(live, a, item)
      const spots = found.exec?.status === 'succeeded' ? found.exec.outputSpots : [...(found.exec?.attempts ?? [])].reverse().find((x) => x.outputs)?.outputSpots
      const why = unknownSecret(spots?.filter((s) => s.at?.[0] === b))
      if (why) return why
      if (found.exec && found.step) {
        const state = found.exec.status === 'succeeded' ? 'did not report it' : (ENDED_AS[found.exec.status] ?? found.exec.status)
        return `Needs the value “${b ?? a}” of “${found.step.title}”, but that step ${state}. (${ref.raw})`
      }
    }
    if (root === 'params') {
      const p = live.run.definition.parameters.find((x) => x.name === a)
      if (p?.type === 'secret') return `Needs the secret “${p.label || p.name}”, which is not known: secrets are not kept when THOR UI ends. ${live.run.interruptedAt ? 'Choose Continue' : 'Choose Retry'} to enter it again.`
      return `Needs the parameter “${p?.label || a}”, which was left empty when the run started.`
    }
    if (root === 'item') return a ? `Needs the field “${a}” of this item, which it does not have.` : 'Needs the item, which has no value.'
    return `Needs ${ref.raw}, which has no value.`
  }

  private resolveTextIn(live: Live, t: string, item?: ItemRun, locals?: Record<string, string>, cleanup = false): { value: string } | StepResult {
    const r = resolveText(t, this.lookupFor(live, item, locals, cleanup))
    if (r.missing.length) return { kind: 'blocked', reason: this.missingReason(live, r.missing[0], item) }
    if (r.problems.length) return { kind: 'failed', error: r.problems.join(' ') }
    return { value: r.value! }
  }

  private secretNames(live: Live) {
    return live.run.definition.parameters.filter((p) => p.type === 'secret').map((p) => p.name)
  }

  private secretValues(live: Live) {
    return [...live.secrets.values()]
  }

  /**
   * Outputs and items are kept with every secret in them concealed, and the steps that use them get the real values (audit L-10: a secret
   * that also appears in a path, such as "work" in every work folder, made the next step look for …/«secret»/mnt).
   */
  private concealed(live: Live, value: WfValue) {
    const r = conceal(value, Object.fromEntries(live.secrets))
    return { value: r.value, spots: r.spots.length ? r.spots : undefined }
  }

  /** Keeps the outputs of a step (or attempt) concealed, with where the secrets were. */
  private keepOutputs(live: Live, holder: { outputs?: Record<string, WfValue>; outputSpots?: SecretSpot[] }, outputs: Record<string, WfValue>) {
    const r = this.concealed(live, outputs as unknown as WfValue)
    holder.outputs = r.value as unknown as Record<string, WfValue>
    holder.outputSpots = r.spots
  }

  /** The real value of an output; undefined when it holds a secret that is not known now. */
  private realOutput(live: Live, holder: { outputs?: Record<string, WfValue>; outputSpots?: SecretSpot[] }, name: string): WfValue | undefined {
    const value = holder.outputs?.[name]
    if (value === undefined) return undefined
    const spots = holder.outputSpots?.filter((s) => s.at?.[0] === name).map((s) => ({ ...s, at: s.at.slice(1) }))
    return reveal(value, spots, Object.fromEntries(live.secrets))
  }

  /** The real value of an item; undefined when it holds a secret that is not known now. */
  private itemValue(live: Live, item: ItemRun): WfValue | undefined {
    return reveal(item.value, item.valueSpots, Object.fromEntries(live.secrets))
  }

  /** Secrets the run was started with that are not known now (they are not kept when THOR UI ends). */
  private missingSecrets(live: Live) {
    return this.secretNames(live).filter((n) => !live.secrets.has(n) && typeof live.run.params[n] === 'object' && !Array.isArray(live.run.params[n]))
  }

  /** Takes secrets entered to continue a run, held to the rules of the start. Returns why one is refused. */
  private takeSecrets(live: Live, secrets: Record<string, string>): string | undefined {
    const names = this.secretNames(live)
    for (const [k, v] of Object.entries(secrets)) {
      if (!names.includes(k) || !v) continue
      const label = live.run.definition.parameters.find((p) => p.name === k)?.label || k
      if (v.length < MIN_SECRET_LENGTH) return `The secret “${label}” is too short to be concealed in output reliably. Use at least ${MIN_SECRET_LENGTH} characters, as at the start.`
    }
    for (const [k, v] of Object.entries(secrets)) if (names.includes(k) && v) live.secrets.set(k, v)
  }

  /**
   * A decision that lets the run go on (skip an item, choose the items, decide about a step, run or let go of a cleanup) asks for the secrets
   * THOR UI does not know any more first, as Continue and Retry do (audit M-42: after a restart, Skip the item went on without them, and
   * every remaining item whose step needed one was blocked, or skipped within seconds). The secrets given with the decision are taken first.
   * `always`: also for a run that has ended (it starts items again).
   */
  private secretsFirst(live: Live, secrets: Record<string, string>, always = false): WorkflowActionResult | undefined {
    const refused = this.takeSecrets(live, secrets)
    if (refused) return { ok: false, error: refused }
    const missing = this.missingSecrets(live)
    if (missing.length && (always || !live.run.endedAt)) return { ok: false, needSecrets: missing }
  }

  private usesSecret(live: Live, t: string) {
    const secrets = this.secretNames(live)
    return parseTemplate(t).refs.some((r) => r.path[0] === 'params' && secrets.includes(r.path[1]))
  }

  // ---- Saving and announcing ----

  private save(live: Live, sync = false) {
    live.run.status = deriveStatus(live.run)
    const write = () => {
      live.saveTimer = undefined
      try {
        this.deps.store.saveRun(live.run, sync)
        live.saveError = undefined
      } catch (e: any) {
        live.saveError = `The run could not be saved (${e?.code ?? e?.message ?? e}). What it does is shown here, but would be lost if THOR UI ended.`
      }
    }
    if (sync) {
      if (live.saveTimer) clearTimeout(live.saveTimer)
      write()
    } else if (!live.saveTimer) live.saveTimer = setTimeout(write, 1000)
    this.announce(live)
  }

  /** The output of a command that runs, shown on the run page: told at most once a second, never saved. */
  private liveOutput(live: Live, key: string, tail: string, bytes: number) {
    live.outputs.set(key, { tail, bytes })
    if (live.outputTimer) return
    live.outputTimer = setTimeout(() => {
      live.outputTimer = undefined
      this.announce(live)
    }, 1000)
  }

  private announce(live: Live) {
    if (live.emitTimer) return
    live.emitTimer = setTimeout(() => {
      live.emitTimer = undefined
      live.run.status = deriveStatus(live.run)
      this.emit('update', listEntry(live.run))
    }, 50)
  }

  /** Writes everything that waits to be written (before the application ends, and in tests). */
  flush() {
    for (const live of this.lives.values()) {
      if (live.saveTimer) {
        clearTimeout(live.saveTimer)
        live.saveTimer = undefined
        try {
          this.deps.store.saveRun(live.run, true)
        } catch {
          /* reported while it ran */
        }
      }
    }
  }

  private act(live: Live, action: string, target?: string) {
    live.run.actions.push({ at: now(), action, ...(target ? { target } : {}) })
  }

  // ---- Driving a run ----

  private kick(live: Live) {
    if (live.kickScheduled) return
    live.kickScheduled = true
    setImmediate(() => {
      live.kickScheduled = false
      this.drive(live)
    })
  }

  private drive(live: Live) {
    const run = live.run
    if (run.interruptedAt) return
    const def = run.definition
    for (let i = 0; i < def.steps.length; i++) {
      const node = def.steps[i]
      if (isForEach(node)) {
        const loop = run.nodes[i] as LoopExec
        if (loop.status === 'done' || loop.status === 'skipped' || loop.status === 'failed') continue
        this.driveLoop(live, node, loop)
        return
      }
      const exec = run.nodes[i] as StepExec
      if (exec.attention || exec.status === 'uncertain') {
        // It waits for the person, unless the run was stopped: then what follows is skipped and cleanup runs.
        if (!run.control.stop) return
        continue
      }
      if (live.running.has(exec) || exec.status === 'running' || exec.status === 'waiting' || exec.status === 'retry-wait') return
      if (DONE.includes(exec.status)) continue
      if (run.control.stop) {
        this.skipRest(run, i, 'Not run: the run was stopped.')
        break
      }
      if (run.control.pause) return this.save(live)
      void this.runTopStep(live, node, exec)
      return
    }
    if (!run.cleanupDone) {
      void this.runWorkflowCleanup(live)
      return
    }
    if (!run.endedAt && !hasActiveWork(run) && !live.cleaningUp) {
      run.endedAt = now()
      // A pause has nothing left to hold back (audit L-59: the flag outlived the run).
      delete run.control.pause
      this.save(live, true)
    }
  }

  private skipRest(run: WorkflowRun, from: number, reason: string) {
    for (const exec of run.nodes.slice(from)) {
      if (exec.status !== 'pending') continue
      exec.status = 'skipped'
      exec.reason = reason
    }
  }

  private async runTopStep(live: Live, step: Step, exec: StepExec) {
    const outcome = await this.execute(live, step, exec)
    this.afterTopStep(live, step, exec, outcome)
  }

  private afterTopStep(live: Live, step: Step, exec: StepExec, outcome: ExecOutcome) {
    const run = live.run
    if (run.control.stop) {
      // Stopping: nothing waits for the person any more; cleanup follows.
    } else if (outcome === 'failed' || outcome === 'blocked') {
      if (step.onFailure === 'pause') {
        exec.attention = true
        run.control.pause = { at: now(), reason: 'attention' }
      } else this.requestStop(live, 'policy')
    } else if (outcome === 'external-cancel' || outcome === 'uncertain') {
      exec.attention = outcome === 'external-cancel'
    }
    this.save(live)
    this.kick(live)
  }

  private driveLoop(live: Live, node: ForEachNode, loop: LoopExec) {
    const run = live.run
    if (loop.status === 'pending') {
      if (run.control.stop) {
        loop.status = 'skipped'
        loop.reason = 'Not run: the run was stopped.'
        return this.kick(live)
      }
      if (run.control.pause) return this.save(live)
      const r = resolveValue(node.collection, this.lookupFor(live))
      const fail = (reason: string) => {
        loop.status = 'failed'
        loop.reason = reason
        this.requestStop(live, 'policy')
        this.save(live)
        this.kick(live)
      }
      if (r.missing.length) return fail(this.missingReason(live, r.missing[0]))
      if (!Array.isArray(r.value)) return fail(`${node.collection} is not a list.`)
      if (r.value.length > node.maxItems) return fail(`The list has ${r.value.length.toLocaleString('en')} items; this For each takes at most ${node.maxItems.toLocaleString('en')} (Most items). Narrow the selection or raise Most items in the workflow, then start it again.`)
      // Kept and named with secrets concealed; their steps get the real values (audit L-10).
      const kept = this.concealed(live, r.value)
      const shownValues = kept.value as WfValue[]
      const labels = itemLabels(shownValues, node.labelField)
      loop.items = shownValues.map((value, index): ItemRun => {
        const spots = kept.spots?.filter((s) => s.at[0] === index).map((s) => ({ ...s, at: s.at.slice(1) }))
        return {
          index,
          label: labels[index],
          value,
          ...(spots?.length ? { valueSpots: spots } : {}),
          status: 'pending',
          round: 1,
          steps: node.steps.map((s) => newExec(s.id)),
          cleanup: node.cleanup.map((s) => newExec(s.id)),
          history: []
        }
      })
      loop.collectedAt = now()
      loop.status = node.confirmItems && loop.items.length > 0 ? 'choosing' : 'running'
      this.save(live, true)
      if (loop.status === 'running') this.kick(live)
      return
    }
    if (loop.status === 'choosing') return
    if (run.control.stop) {
      for (const item of loop.items) {
        if (item.status === 'pending') {
          item.status = 'not-run'
          item.closing = undefined
        }
      }
    }
    // Items waiting for the person keep what they prepared (a mounted image), so they count against the limit.
    let busy = loop.items.filter((i) => i.status === 'active' || i.status === 'cleaning-up' || i.status === 'attention').length
    if (!run.control.stop && !run.control.pause) {
      for (const item of loop.items) {
        if (busy >= node.maxActive) break
        if (item.status !== 'pending') continue
        item.status = 'active'
        item.startedAt = now()
        busy++
      }
    }
    for (const item of loop.items) if ((item.status === 'active' || item.status === 'cleaning-up') && !live.itemsInFlight.has(item.index)) void this.advanceItem(live, node, item)
    if (loop.items.every((i) => FINAL_ITEM.includes(i.status))) {
      loop.status = 'done'
      this.kick(live)
    }
    this.save(live)
  }

  private async advanceItem(live: Live, node: ForEachNode, item: ItemRun) {
    if (live.itemsInFlight.has(item.index)) return
    live.itemsInFlight.add(item.index)
    const run = live.run
    try {
      for (;;) {
        if (item.status === 'active') {
          if (run.control.stop && !item.closing) this.closeItem(item, 'cancelled', 'Not run: the run was stopped.')
          if (!item.closing) {
            const idx = item.steps.findIndex((e) => e.status === 'pending')
            if (idx >= 0) {
              const outcome = await this.execute(live, node.steps[idx], item.steps[idx], item)
              if (outcome === 'succeeded') continue
              if (outcome === 'cancelled') {
                this.closeItem(item, 'cancelled', 'Not run: the run was stopped.')
                continue
              }
              if (outcome === 'uncertain' || outcome === 'external-cancel') {
                item.steps[idx].attention = outcome === 'external-cancel'
                if (this.toAttention(live, item)) return
                continue
              }
              if (this.applyItemFailure(live, node, item, idx)) return
              continue
            }
            if (item.steps.every((e) => e.status === 'succeeded')) {
              item.outcome = 'success'
              item.closing = 'completed'
            } else this.closeItem(item, 'skipped', 'Not run: an earlier step failed.')
          }
          item.status = 'cleaning-up'
          this.save(live)
        }
        if (item.status === 'cleaning-up') {
          await this.runCleanup(live, node.cleanup, item.cleanup, item.outcome ?? 'failure', item)
          item.status = item.closing ?? 'completed'
          item.endedAt = now()
          this.releaseWorkDir(live, item)
          this.clearAttentionPause(live)
          this.save(live, true)
          this.kick(live)
        }
        return
      }
    } catch (e: any) {
      // A fault of this application must not leave the item hanging without a word.
      const exec = item.steps.find((x) => x.status === 'running') ?? item.steps.find((x) => x.status === 'pending')
      if (exec) {
        exec.status = 'failed'
        exec.reason = `THOR UI could not run this step: ${e?.message ?? e}`
        exec.attention = true
      }
      if (!this.toAttention(live, item)) void Promise.resolve().then(() => this.advanceItem(live, node, item))
    } finally {
      live.itemsInFlight.delete(item.index)
    }
  }

  /** Applies the failure policy of a failed item step. True when the item now waits for the person. */
  private applyItemFailure(live: Live, node: ForEachNode, item: ItemRun, idx: number): boolean {
    const step = node.steps[idx]
    if (live.run.control.stop) {
      this.closeItem(item, 'cancelled', 'Not run: the run was stopped.')
      return false
    }
    if (step.onFailure === 'pause') {
      item.steps[idx].attention = true
      return this.toAttention(live, item)
    }
    this.closeItem(item, step.onFailure === 'skip-item' ? 'skipped' : 'failed', `Not run: “${step.title}” failed.`)
    if (step.onFailure === 'stop') this.requestStop(live, 'policy')
    return false
  }

  /** Ends the regular steps of an item: what has not run is skipped, and its cleanup follows. */
  private closeItem(item: ItemRun, closing: NonNullable<ItemRun['closing']>, reason: string) {
    for (const e of item.steps) {
      if (e.status === 'pending') {
        e.status = 'skipped'
        e.reason = reason
      }
    }
    item.closing = closing
    item.outcome = closing === 'cancelled' ? 'cancelled' : closing === 'completed' ? 'success' : 'failure'
  }

  /** The item waits for the person. Not while the run is stopping: then it is closed as stopped and its cleanup follows (false). */
  private toAttention(live: Live, item: ItemRun): boolean {
    if (live.run.control.stop) {
      for (const e of item.steps) e.attention = false
      this.closeItem(item, 'cancelled', 'Not run: the run was stopped.')
      item.status = 'active'
      return false
    }
    item.status = 'attention'
    live.run.control.pause ??= { at: now(), reason: 'attention' }
    this.save(live, true)
    this.kick(live)
    return true
  }

  private clearAttentionPause(live: Live) {
    const run = live.run
    const waiting = loopOf(run)?.items.some((i) => i.status === 'attention') || run.nodes.some((n) => !isLoopExec(n) && n.attention)
    if (run.control.pause?.reason === 'attention' && !waiting) delete run.control.pause
  }

  private requestStop(live: Live, reason: NonNullable<WorkflowRun['control']['stop']>['reason']) {
    const run = live.run
    if (!run.control.stop) run.control.stop = { at: now(), reason }
    delete run.control.pause
    for (const c of live.controllers) c.abort()
    const loop = loopOf(run)
    const node = this.loopNode(run)
    if (loop && node) {
      if (loop.status === 'choosing') {
        for (const i of loop.items) i.status = 'not-run'
        loop.status = 'running'
      }
      for (const item of loop.items) {
        if (item.status === 'attention') {
          for (const e of item.steps) e.attention = false
          this.closeItem(item, 'cancelled', 'Not run: the run was stopped.')
          item.status = 'cleaning-up'
        }
      }
    }
    for (const n of run.nodes) if (!isLoopExec(n)) n.attention = false
  }

  // ---- Executing one step ----

  private attemptNumber(exec: StepExec, item?: ItemRun) {
    const earlier = item ? item.history.reduce((n, h) => n + [...h.steps, ...h.cleanup].filter((e) => e.stepId === exec.stepId).reduce((m, e) => m + e.attempts.length, 0), 0) : 0
    return earlier + exec.attempts.length + 1
  }

  private scopeDir(live: Live, item?: ItemRun) {
    const folder = this.deps.store.runFolder(live.run)
    return item ? path.join(folder, 'items', String(item.index + 1).padStart(4, '0')) : folder
  }

  private attemptBase(live: Live, step: Step, n: number, item?: ItemRun) {
    const dir = path.join(this.scopeDir(live, item), item ? '' : 'steps', step.key)
    fs.mkdirSync(dir, { recursive: true })
    return path.join(dir, `attempt-${n}`)
  }

  private workDir(live: Live, item?: ItemRun) {
    const dir = path.join(this.scopeDir(live, item), 'work')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  /** The work folder is removed only when it is empty: it may hold a mount point, and nothing inside a mounted image is ever deleted. */
  private releaseWorkDir(live: Live, item: ItemRun) {
    const dir = path.join(this.scopeDir(live, item), 'work')
    try {
      fs.rmdirSync(dir)
      item.workDirLeft = undefined
    } catch (e: any) {
      if (e?.code !== 'ENOENT') item.workDirLeft = dir
      else item.workDirLeft = undefined
    }
  }

  private relative(live: Live, file: string) {
    return path.relative(this.deps.store.runFolder(live.run), file)
  }

  private async execute(live: Live, step: Step | CleanupStep, exec: StepExec, item?: ItemRun): Promise<ExecOutcome> {
    const cleanup = isCleanup(step)
    const ctrl = new AbortController()
    const set = cleanup ? live.cleanupControllers : live.controllers
    set.add(ctrl)
    live.execControllers.set(exec, ctrl)
    live.running.add(exec)
    const first = exec.attempts.length
    try {
      for (;;) {
        const attempt: Attempt = { n: this.attemptNumber(exec, item), phase: 'prepared', startedAt: now(), checks: [] }
        exec.attempts.push(attempt)
        exec.status = 'running'
        exec.reason = undefined
        // A decision about an attempt whose outcome was not known (run it again) is about that attempt: if this one ends the same way, the
        // cleanup that waits for it waits again (audit L-24).
        exec.resolution = undefined
        this.save(live, true)
        let r: StepResult
        try {
          r = await this.runKind(live, step, exec, attempt, ctrl.signal, item)
          // Every result is one the switch below knows: anything else would go round it for ever.
          if (!r || typeof r !== 'object' || !RESULT_KINDS.includes(r.kind)) throw new Error('the step gave no result')
        } catch (e: any) {
          r = { kind: 'failed', error: `THOR UI could not run this step: ${e?.message ?? e}` }
        }
        attempt.endedAt = now()
        attempt.durationMs = Date.parse(attempt.endedAt) - Date.parse(attempt.startedAt)
        attempt.phase = 'ended'
        attempt.waiting = undefined
        switch (r.kind) {
          case 'succeeded':
            attempt.outcome = 'succeeded'
            // Lists can be long: the attempt keeps how many there were, the step its result.
            if (!attempt.outputs && typeof r.outputs.count === 'string') attempt.outputs = { count: r.outputs.count }
            exec.status = 'succeeded'
            this.keepOutputs(live, exec, r.outputs)
            return 'succeeded'
          case 'blocked':
            attempt.outcome = 'not-launched'
            exec.status = 'blocked'
            exec.reason = r.reason
            return 'blocked'
          case 'cancelled':
            attempt.outcome = 'cancelled'
            exec.status = 'cancelled'
            exec.reason = r.reason ?? 'Stopped.'
            return r.external ? 'external-cancel' : 'cancelled'
          case 'uncertain':
            attempt.outcome = 'uncertain'
            attempt.terminationUnconfirmed = true
            exec.status = 'uncertain'
            exec.reason = r.reason
            return 'uncertain'
          case 'failed': {
            attempt.outcome = r.notLaunched ? 'not-launched' : r.timedOut ? 'timed-out' : 'failed'
            attempt.error = redact(r.error, this.secretValues(live))
            const tries = exec.attempts.length - first
            const stopping = !!live.run.control.stop && !cleanup
            if (stopping) {
              // The run is stopping: what ends now ends because of the stop, and no failure setting (pause, skip) applies.
              exec.status = 'cancelled'
              exec.reason = `Ended by Stop. ${attempt.error}`
              return 'cancelled'
            }
            if (tries <= step.retry.count && !ctrl.signal.aborted && !stopping) {
              exec.status = 'retry-wait'
              exec.reason = `Attempt ${attempt.n} failed: ${attempt.error} Next attempt in ${step.retry.delaySec} s.`
              this.save(live)
              await sleep(step.retry.delaySec * 1000, ctrl.signal)
              if (!ctrl.signal.aborted) continue
              if (live.run.control.stop && !cleanup) {
                exec.status = 'cancelled'
                exec.reason = `Ended by Stop while waiting to try again. ${attempt.error}`
                return 'cancelled'
              }
            }
            exec.status = 'failed'
            exec.reason = attempt.error
            return 'failed'
          }
        }
      }
    } finally {
      set.delete(ctrl)
      live.execControllers.delete(exec)
      live.running.delete(exec)
      this.save(live, true)
    }
  }

  private runKind(live: Live, step: Step, exec: StepExec, attempt: Attempt, signal: AbortSignal, item?: ItemRun): Promise<StepResult> {
    switch (step.kind) {
      case 'command':
        return this.runCommand(live, step, attempt, signal, item)
      case 'thor-scan':
        return this.runScan(live, step, exec, attempt, signal, item)
      case 'find-files':
      case 'find-folders':
        return this.runFind(live, step, attempt, signal, item)
      case 'input-list':
        return this.runInputList(live, step, item)
      case 'publish-reports':
        return this.runPublish(live, step, exec, attempt, signal, item)
      default:
        // Not reached with a checked definition; a step of a kind this version does not know fails instead of hanging the run (audit M-49).
        return Promise.resolve({ kind: 'failed', notLaunched: true, error: `THOR UI does not know steps of the kind “${(step as { kind: string }).kind}”.` })
    }
  }

  private async runCommand(live: Live, step: Extract<Step, { kind: 'command' }>, attempt: Attempt, signal: AbortSignal, item?: ItemRun): Promise<StepResult> {
    const c = step.config
    const shell = this.deps.shells().find((s) => s.kind === c.shell)
    if (!shell?.available || !shell.path) return { kind: 'failed', notLaunched: true, error: `${SHELLS[c.shell].label} is not available on this computer${shell?.note ? `: ${shell.note}` : ''}.` }
    const base = this.attemptBase(live, step, attempt.n, item)
    const env: Record<string, string> = {}
    const inputs: NonNullable<Attempt['preview']>['inputs'] = []
    const forCleanup = isCleanup(step)
    const lookup = this.lookupFor(live, item, {}, forCleanup)
    const secrets = this.secretValues(live)
    /** Files of list inputs that hold a secret: removed when the command has ended. */
    const secretFiles: string[] = []
    for (const input of c.inputs) {
      const r = resolveValue(input.value, lookup)
      if (r.missing.length) return { kind: 'blocked', reason: this.missingReason(live, r.missing[0], item) }
      if (r.problems.length) return { kind: 'failed', notLaunched: true, error: r.problems.join(' ') }
      const sensitive = this.usesSecret(live, input.value)
      if (Array.isArray(r.value)) {
        // A list goes into a file, one entry per line (a record as JSON): an environment variable has a size limit on Windows. Its name
        // cannot be that of the outputs file (audit L-63: an input OUTPUTS was emptied as the outputs file on Windows and macOS).
        const file = `${base}.input-${input.name}.txt`
        const text = r.value.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join('\n') + '\n'
        fs.writeFileSync(file, text, { mode: 0o600 })
        env[input.name] = file
        const holdsSecret = redact(text, secrets) !== text
        if (holdsSecret) secretFiles.push(file)
        inputs.push({ name: input.name, value: `${r.value.length} entries, one per line, in ${file}${holdsSecret ? ' (it holds a secret, so it is removed when the command has ended)' : ''}` })
      } else {
        const value = typeof r.value === 'string' ? r.value : JSON.stringify(r.value)
        env[input.name] = value
        // A value can hold a secret without naming it: an output or item in which one appears. What is kept shows it concealed.
        inputs.push({ name: input.name, value: sensitive ? CONCEALED : redact(value, secrets), ...(sensitive ? { sensitive: true } : {}) })
      }
    }
    let cwd: string | undefined
    if (c.workingDir?.trim()) {
      const r = this.resolveTextIn(live, c.workingDir, item, undefined, forCleanup)
      if (!('value' in r)) return r
      cwd = r.value
    }
    let mustExist: string | undefined
    if (c.checks.pathExists?.trim()) {
      const r = this.resolveTextIn(live, c.checks.pathExists, item, undefined, forCleanup)
      if (!('value' in r)) return r
      mustExist = r.value
    }
    const outputFile = `${base}.outputs.txt`
    fs.writeFileSync(outputFile, '', { mode: 0o600 })
    Object.assign(env, {
      THOR_UI_OUTPUT: outputFile,
      THOR_UI_WORK_DIR: this.workDir(live, item),
      THOR_UI_RUN_ID: live.run.id,
      THOR_UI_RUN_FOLDER: this.deps.store.runFolder(live.run),
      ...(item ? { THOR_UI_ITEM_INDEX: String(item.index + 1) } : {})
    })
    attempt.preview = { shell: c.shell, interpreter: shell.path, script: c.script, ...(cwd ? { workingDir: redact(cwd, secrets) } : {}), inputs }
    attempt.logFile = this.relative(live, `${base}.log`)
    attempt.phase = 'launching'
    this.save(live, true)
    // The record that it starts comes first: after a crash it tells what may have run (a mount that is still there). Without it, nothing
    // is started (audit L-24: a full disk let commands start unrecorded, and a retry mounted twice).
    if (live.saveError) {
      attempt.phase = 'prepared'
      return { kind: 'failed', notLaunched: true, error: `Not started: ${live.saveError} A command is started only once the run has recorded that it starts.` }
    }
    const exec = this.deps.exec ?? runScript
    const minute = this.deps.minuteMs ?? 60_000
    const outputKey = `${item?.index ?? 'run'}:${step.id}`
    const res = await exec({
      shell: c.shell,
      interpreter: shell.path,
      script: c.script,
      scriptBase: base,
      cwd,
      env,
      timeoutMs: c.timeoutMin > 0 ? c.timeoutMin * minute : undefined,
      logFile: `${base}.log`,
      secrets,
      expectText: c.checks.outputContains || undefined,
      signal,
      graceMs: this.deps.killGraceMs,
      onSpawn: (pid) => {
        attempt.pid = pid
        attempt.launchedAt = now()
        attempt.phase = 'running'
        this.save(live, true)
      },
      onOutput: (tail, bytes) => this.liveOutput(live, outputKey, tail, bytes)
    })
    live.outputs.delete(outputKey)
    try {
      return await this.commandResult(live, step, attempt, signal, { res, outputFile, mustExist, env, cwd, base, interpreter: shell.path, secrets })
    } finally {
      // Removed only now: the verification command gets the same inputs.
      for (const f of secretFiles) fs.rmSync(f, { force: true })
    }
  }

  /** What a command that has run comes to: its outputs, its checks, the verification command. */
  private async commandResult(
    live: Live,
    step: Extract<Step, { kind: 'command' }>,
    attempt: Attempt,
    signal: AbortSignal,
    o: { res: Awaited<ReturnType<typeof runScript>>; outputFile: string; mustExist?: string; env: Record<string, string>; cwd?: string; base: string; interpreter: string; secrets: string[] }
  ): Promise<StepResult> {
    const { res, outputFile, mustExist, env, cwd, base, secrets } = o
    const c = step.config
    const exec = this.deps.exec ?? runScript
    const minute = this.deps.minuteMs ?? 60_000
    attempt.exitCode = res.exitCode
    attempt.signal = res.signal
    attempt.timedOut = res.timedOut || undefined
    attempt.outputTail = res.outputTail
    attempt.outputBytes = res.outputBytes
    if (res.error && !attempt.launchedAt) return { kind: 'failed', notLaunched: true, error: res.error }
    // The outputs file as the command left it. One that removed it reported nothing (audit L-64: the raw ENOENT failed the step).
    const REMOVED = 'The command removed its outputs file (THOR_UI_OUTPUT), so no outputs were read from it.'
    const readOutputs = () => {
      try {
        return { ...parseOutputs(fs.readFileSync(outputFile), c.outputs), removed: false }
      } catch (e: any) {
        if (e?.code !== 'ENOENT') throw e
        const p = parseOutputs(Buffer.alloc(0), c.outputs)
        return { ...p, warnings: [...p.warnings, REMOVED], removed: true }
      }
    }
    // What it reported before it ended counts whatever happens next: its cleanup may need it (audit M-37).
    if (res.terminationUnconfirmed || res.cancelled) {
      try {
        const early = readOutputs().values
        if (Object.keys(early).length) this.keepOutputs(live, attempt, early)
      } catch {
        /* nothing to keep */
      }
    }
    if (res.terminationUnconfirmed) {
      return { kind: 'uncertain', reason: `The command was asked to end${res.timedOut ? ' at its time limit' : ''}, but processes it started are still running${attempt.pid ? ` (process group ${attempt.pid})` : ''}. What they hold may still be in use. Check, then decide how to go on.` }
    }
    if (res.cancelled) return this.endedResult(signal, attempt)
    const parsed = readOutputs()
    // The real values go on to the steps after it; the attempt keeps them concealed (audit L-10).
    const outputs = parsed.values
    this.keepOutputs(live, attempt, outputs)
    if (parsed.warnings.length) attempt.warnings = parsed.warnings.map((w) => redact(w, secrets))
    const checks = attempt.checks
    if (res.timedOut) checks.push({ label: 'Time limit', ok: false, detail: `It did not finish within ${c.timeoutMin} min and was ended.` })
    else {
      const code = res.exitCode
      checks.push({ label: 'Exit code', ok: code !== null && c.checks.exitCodes.includes(code), detail: code === null ? `It ended by signal ${res.signal ?? '?'}.` : `Exit code ${code}${c.checks.exitCodes.includes(code) ? '' : `; success is ${c.checks.exitCodes.join(', ')}`}.` })
    }
    if (c.checks.outputContains) checks.push({ label: 'Expected output', ok: res.sawText, detail: res.sawText ? `The output contains “${c.checks.outputContains}”.` : `The output does not contain “${c.checks.outputContains}”.` })
    if (c.outputs.some((o) => o.required)) {
      const how = parsed.removed ? REMOVED : `A command reports an output by appending a line like ${parsed.missing[0]}=value to the file named in THOR_UI_OUTPUT.`
      checks.push({ label: 'Required outputs', ok: parsed.missing.length === 0, detail: parsed.missing.length ? `Not reported: ${parsed.missing.join(', ')}. ${how}` : 'All reported.' })
    }
    if (mustExist !== undefined) {
      const ok = fs.existsSync(mustExist)
      const shown = redact(mustExist, secrets)
      checks.push({ label: 'Path exists', ok, detail: ok ? shown : `Not found: ${shown}` })
    }
    if (c.checks.verifyScript?.trim() && checks.every((x) => x.ok)) {
      const extra = Object.fromEntries(Object.entries(outputs).filter(([, v]) => typeof v === 'string').map(([k, v]) => [`OUT_${k.toUpperCase()}`, v as string]))
      const v = await exec({ shell: c.shell, interpreter: o.interpreter, script: c.checks.verifyScript, scriptBase: `${base}.verify`, cwd, env: { ...env, ...extra }, timeoutMs: 5 * minute, logFile: `${base}.verify.log`, secrets, signal, graceMs: this.deps.killGraceMs })
      if (v.terminationUnconfirmed) return { kind: 'uncertain', reason: 'The verification command was asked to end, but processes it started are still running.' }
      if (v.cancelled) return this.endedResult(signal, attempt)
      checks.push({ label: 'Verification command', ok: v.exitCode === 0, detail: v.error ?? (v.exitCode === 0 ? 'Exit code 0.' : `Exit code ${v.exitCode ?? v.signal}. ${v.outputTail.trim().split('\n').slice(-3).join(' ')}`.trim()) })
    }
    const failed = checks.find((x) => !x.ok)
    if (failed) {
      // The last line a command wrote usually says why it failed; it goes with the reason so the open actions show it.
      const what = failed.detail?.startsWith(failed.label) ? failed.detail : `${failed.label}: ${failed.detail}`
      const last = failed.label === 'Verification command' ? '' : lastLine(res.outputTail)
      return { kind: 'failed', timedOut: res.timedOut, error: last ? `${what} Last output: ${last}` : what }
    }
    return { kind: 'succeeded', outputs }
  }

  /**
   * A command that was ended: by Stop (it counts as stopped), or by the person with End this command, which counts as a failure, so that a
   * cleanup step stays in the open actions with Retry and Mark as handled (audit M-44).
   */
  private endedResult(signal: AbortSignal, attempt: Attempt): StepResult {
    if (signal.reason !== ENDED_BY_YOU) return { kind: 'cancelled', reason: 'Ended by Stop.' }
    const ran = Date.now() - Date.parse(attempt.startedAt)
    return { kind: 'failed', error: `Ended by you after ${ran < 60_000 ? `${Math.max(1, Math.round(ran / 1000))} s` : `${Math.round(ran / 60_000)} min`}. What it should have undone may still be in place: check it, then retry the cleanup or mark it as handled.` }
  }

  private async runScan(live: Live, step: Extract<Step, { kind: 'thor-scan' }>, exec: StepExec, attempt: Attempt, signal: AbortSignal, item?: ItemRun): Promise<StepResult> {
    const run = live.run
    const f = step.config.scan
    const text = (t: string) => this.resolveTextIn(live, t, item)
    const form: ScanForm = { ...clone(f) }
    for (const [key, value] of [['host', f.host], ['excludes', f.excludes]] as const) {
      const r = text(value)
      if (!('value' in r)) return r
      form[key] = r.value
    }
    for (let i = 0; i < f.roots.length; i++) {
      const r = text(f.roots[i])
      if (!('value' in r)) return r
      form.roots[i] = r.value
    }
    for (let i = 0; i < f.mappings.length; i++) {
      for (const side of ['current', 'original'] as const) {
        const r = text(f.mappings[i][side])
        if (!('value' in r)) return r
        form.mappings[i][side] = r.value
      }
    }
    // Original locations are sent as configured: when the license does not cover them, the scan is refused with that reason, never started without them.
    const draft = scanFormToDraft(form, { pathRemap: true })
    // Items of the loop that run at the same time take their share of the CPU budget each, also when their scans start a moment apart.
    const loopNode = this.loopNode(run)
    const together = item && loopNode ? Math.min(loopNode.maxActive, loopOf(run)!.items.filter((i) => i.status !== 'not-run').length) : 1
    const origin: ScanOrigin = {
      kind: 'workflow',
      workflowId: run.definition.id,
      workflowName: run.definition.name,
      workflowRunId: run.id,
      ...(item ? { itemIndex: item.index, itemLabel: item.label } : {}),
      stepKey: step.key,
      stepTitle: step.title,
      ...(together > 1 ? { together } : {})
    }
    let prepared: PreparedScan
    for (;;) {
      if (signal.aborted) return { kind: 'cancelled', reason: 'Stopped before the scan was started.' }
      prepared = await this.deps.scans.prepare(draft, origin)
      if (signal.aborted) return { kind: 'cancelled', reason: 'Stopped before the scan was started.' }
      if (!prepared.wait) break
      exec.status = 'waiting'
      attempt.waiting = `${prepared.wait} The scan starts as soon as that has passed.`
      this.save(live)
      await sleep(this.deps.waitRecheckMs ?? 10_000, signal)
      exec.status = 'running'
    }
    attempt.waiting = undefined
    if (prepared.issues.length) return { kind: 'failed', notLaunched: true, error: `The scan cannot start: ${prepared.issues.map((i) => i.message).join(' ')}` }
    const cfg = prepared.config
    const id = cfg.id
    attempt.scan = { id, hostname: cfg.sourceHostname, state: 'Queued', partial: false, counts: { Alert: 0, Warning: 0, Notice: 0 }, resultsFolder: cfg.outputDir }
    attempt.phase = 'launching'
    this.save(live, true)
    let ours = false
    let finish!: (s: RunSummary) => void
    const done = new Promise<RunSummary>((r) => (finish = r))
    const track = (s: RunSummary) => {
      attempt.scan = { id, hostname: s.config.sourceHostname, state: s.state, partial: s.partial, counts: { ...s.counts }, resultsFolder: s.config.outputDir }
      if (s.state === 'Queued') {
        exec.status = 'waiting'
        attempt.waiting = 'Waiting in the scan queue.'
      } else if (!TERMINAL_SCAN.includes(s.state)) {
        exec.status = 'running'
        attempt.waiting = undefined
      }
      this.save(live)
      if (TERMINAL_SCAN.includes(s.state)) finish(s)
    }
    // Listening starts before the scan is handed over: a scan that fails at once announces that before enqueue returns.
    this.scanWaiters.set(id, track)
    const onAbort = () => {
      ours = true
      this.deps.scans.cancel(id)
    }
    signal.addEventListener('abort', onAbort)
    try {
      let summary: RunSummary
      try {
        summary = this.deps.scans.enqueue(cfg)
      } catch (e: any) {
        return { kind: 'failed', notLaunched: true, error: e?.message ?? String(e) }
      }
      attempt.launchedAt = now()
      attempt.phase = 'running'
      track(this.deps.scans.get(id) ?? summary)
      if (signal.aborted) onAbort()
      const s = await done
      return this.scanResult(step, attempt, s, ours)
    } finally {
      this.scanWaiters.delete(id)
      signal.removeEventListener('abort', onAbort)
    }
  }

  private scanOutputs(s: RunSummary): Record<string, string> {
    const dir = s.config.outputDir
    const file = (name: string) => (fs.existsSync(path.join(dir, name)) ? path.join(dir, name) : '')
    return {
      scanId: s.config.id,
      hostname: s.config.sourceHostname,
      resultsFolder: dir,
      htmlReport: s.reportPath ?? file('thor.html'),
      jsonLog: s.jsonPath,
      textLog: file('thor.log'),
      csv: file('thor.csv'),
      state: s.state,
      coverage: s.partial || s.sourceCoverageUncertain ? 'incomplete' : 'complete',
      alerts: String(s.counts.Alert),
      warnings: String(s.counts.Warning),
      notices: String(s.counts.Notice)
    }
  }

  /** The outcome of a scan step. Findings never fail it; the scan's own state and, when the step asks for it, its coverage do. */
  private scanResult(step: Extract<Step, { kind: 'thor-scan' }>, attempt: Attempt, s: RunSummary, ours: boolean): StepResult {
    const outputs = this.scanOutputs(s)
    if (s.state === 'Completed' || s.state === 'Completed with issues') {
      const warnings: string[] = []
      const incomplete = outputs.coverage === 'incomplete'
      if (incomplete) warnings.push('The coverage of this scan is incomplete (an evidence source was lost or could not be read completely). See the scan for details.')
      if (s.state === 'Completed with issues') warnings.push('THOR reported scan issues. See Scan issues of the scan.')
      if (warnings.length) attempt.warnings = warnings
      if (incomplete && step.config.incompleteCoverage === 'fail') return { kind: 'failed', error: 'The coverage of the scan is incomplete, and this step requires complete coverage.' }
      return { kind: 'succeeded', outputs }
    }
    if (s.state === 'Cancelled') {
      return ours ? { kind: 'cancelled', reason: 'The scan was cancelled by Stop.' } : { kind: 'cancelled', external: true, reason: 'The scan was cancelled outside the workflow. Retry to run a new scan, skip the item, or stop the run.' }
    }
    const first = this.deps.scans.issues(s.config.id).find((i) => i.level === 'Error')
    return { kind: 'failed', error: `The THOR scan ended “${s.state}”${first ? `: ${first.message}` : '.'}` }
  }

  private async runFind(live: Live, step: Extract<Step, { kind: 'find-files' | 'find-folders' }>, attempt: Attempt, signal: AbortSignal, item?: ItemRun): Promise<StepResult> {
    const r = this.resolveTextIn(live, step.config.directory, item)
    if (!('value' in r)) return r
    const search = step.kind === 'find-files' ? findFiles(r.value, step.config, process.platform, signal) : findFolders(r.value, step.config as Extract<Step, { kind: 'find-folders' }>['config'], process.platform, signal)
    // Stop ends the step at once (audit L-39). A directory that does not answer (a share that is gone) holds up the search where it is; it
    // gives up at the next directory it would read.
    const stopped = new Promise<'stopped'>((resolve) => (signal.aborted ? resolve('stopped') : signal.addEventListener('abort', () => resolve('stopped'), { once: true })))
    search.catch(() => undefined)
    try {
      const found = await Promise.race([search, stopped])
      if (found === 'stopped') return { kind: 'cancelled', reason: 'Ended by Stop.' }
      if (found.warnings.length) attempt.warnings = found.warnings
      return { kind: 'succeeded', outputs: { [step.kind === 'find-files' ? 'files' : 'folders']: found.items, count: String(found.items.length) } }
    } catch (e: any) {
      if (e instanceof FindStopped) return { kind: 'cancelled', reason: 'Ended by Stop.' }
      return { kind: 'failed', error: e instanceof FindError ? e.message : `The search failed: ${e?.message ?? e}` }
    }
  }

  private async runInputList(live: Live, step: Extract<Step, { kind: 'input-list' }>, item?: ItemRun): Promise<StepResult> {
    const c = step.config
    let items: WfValue[]
    if (c.parameter) {
      const v = this.paramValue(live, c.parameter)
      if (!Array.isArray(v)) return { kind: 'blocked', reason: `The parameter “${c.parameter}” has no list.` }
      items = v
    } else {
      items = []
      for (const row of c.rows) {
        const cells: string[] = []
        for (const cell of row) {
          const r = this.resolveTextIn(live, cell, item)
          if (!('value' in r)) return r
          cells.push(r.value)
        }
        items.push(c.columns.length === 1 ? cells[0] : Object.fromEntries(c.columns.map((col, i) => [col, cells[i] ?? ''])))
      }
    }
    return { kind: 'succeeded', outputs: { items, count: String(items.length) } }
  }

  private async runPublish(live: Live, step: Extract<Step, { kind: 'publish-reports' }>, exec: StepExec, attempt: Attempt, signal: AbortSignal, item?: ItemRun): Promise<StepResult> {
    const c = step.config
    const found = this.execByKey(live, c.scanStep, item)
    if (!found.exec || found.exec.status !== 'succeeded') return { kind: 'blocked', reason: `Needs the scan of “${found.step?.title ?? c.scanStep}”, which did not complete.` }
    const scanId = String(found.exec.outputs?.scanId ?? '')
    const summary = this.deps.scans.get(scanId)
    if (!summary) return { kind: 'failed', error: `The scan ${scanId} is no longer there; it was deleted.` }
    const dest = this.resolveTextIn(live, c.destination, item)
    if (!('value' in dest)) return dest
    const locals = { 'scan.hostname': summary.config.sourceHostname, 'scan.id': scanId, 'scan.date': stampOf(summary.config.createdAt) }
    const previous = [...(item?.history.flatMap((h) => h.steps) ?? []), exec].filter((e) => e.stepId === exec.stepId).flatMap((e) => e.attempts.flatMap((a) => a.published ?? []))
    let nameError: StepResult | undefined
    const res = await publishReports({
      resultsFolder: summary.config.outputDir,
      reports: c.reports,
      destination: dest.value,
      nameFor: (file) => {
        const r = this.resolveTextIn(live, c.fileName, item, { ...locals, 'file.name': file.name, 'file.stem': file.stem, 'file.ext': file.ext })
        if ('value' in r) return r.value
        nameError = r
        throw new Error('name')
      },
      onCollision: c.onCollision,
      previous,
      onFile: (f) => {
        attempt.published = [...(attempt.published ?? []), f]
        this.save(live, true)
      },
      signal
    })
    if (nameError) return nameError
    attempt.published = res.files
    if (res.stopped) return signal.reason === ENDED_BY_YOU ? { kind: 'failed', error: 'Ended by you before every report was copied.' } : { kind: 'cancelled', reason: 'Ended by Stop.' }
    if (res.errors.length) return { kind: 'failed', error: res.errors.join(' ') }
    return { kind: 'succeeded', outputs: { published: res.files.map((f) => f.path), destination: dest.value } }
  }

  // ---- Cleanup ----

  private undoneExecs(live: Live, step: CleanupStep, item?: ItemRun): { exec: StepExec; step: Step | CleanupStep }[] {
    return step.undoes.map((k) => this.execByKey(live, k, item)).filter((x): x is { exec: StepExec; step: Step } => !!x.exec && !!x.step)
  }

  /**
   * What a cleanup step lets go of: the steps it says it undoes, and the commands whose values it uses (a cleanup that unmounts uses the
   * mount's folder whether or not it says that it undoes the mount). A retry runs a step that was let go of again before what needs it,
   * instead of scanning a folder that is empty now (audit M-38).
   */
  private releasedBy(live: Live, step: CleanupStep, item?: ItemRun): { exec: StepExec; step: Step | CleanupStep }[] {
    const keys = new Set(step.undoes)
    if (step.kind === 'command') {
      for (const k of this.depsOf(step)) {
        const d = this.execByKey(live, k, item)
        if (d.step && !isCleanup(d.step) && d.step.kind === 'command' && d.exec && this.launched(d.exec)) keys.add(k)
      }
    }
    return [...keys].map((k) => this.execByKey(live, k, item)).filter((x): x is { exec: StepExec; step: Step } => !!x.exec && !!x.step && !isCleanup(x.step))
  }

  /** Marks what a cleanup step let go of (see releasedBy): `undone` when it did, `unknown` when that is not known. */
  private markReleased(live: Live, step: CleanupStep, state: 'undone' | 'unknown', item?: ItemRun, handled?: boolean) {
    for (const u of this.releasedBy(live, step, item)) u.exec.effect = { state, by: step.id, at: now(), ...(handled ? { handled: true } : {}) }
  }

  private launched(exec: StepExec): boolean {
    return exec.attempts.some((a) => !!a.launchedAt || a.phase === 'launching' || a.phase === 'running' || a.outcome === 'uncertain')
  }

  /** Whether a cleanup step applies (see the rules in the plan of this feature: outcome, something to undo, confirmed ends, values present). */
  private cleanupVerdict(live: Live, step: CleanupStep, exec: StepExec, outcome: Outcome, item?: ItemRun): { kind: 'run' } | { kind: 'not-needed' | 'blocked'; reason: string } {
    const words: Record<Outcome, string> = { success: 'success', failure: 'a failure', cancelled: 'a stop' }
    if (!step.when.includes(outcome)) return { kind: 'not-needed', reason: `Runs only after ${step.when.map((w) => words[w]).join(' or ')}; the ${item ? 'item' : 'run'} ended with ${words[outcome]}.` }
    const undone = this.undoneExecs(live, step, item)
    if (step.undoes.length && !undone.some((u) => this.launched(u.exec) && u.exec.effect?.state !== 'undone')) return { kind: 'not-needed', reason: `Nothing to undo: ${undone.map((u) => `“${u.step.title}”`).join(', ') || 'the steps it undoes'} did not start.` }
    if (!exec.force) {
      // Anything of the item (its other cleanup steps too), or of the whole run for the workflow cleanup, that may still be running.
      const scope = item ? [...item.steps, ...item.cleanup] : allExecs(live.run).map((x) => x.exec)
      // By its last attempt: a retry that ended cleanly settles it, one that could not be confirmed again holds the cleanup back again (the
      // decision about the attempt before it does not carry over, audit L-24).
      const unconfirmed = scope.find((e) => e !== exec && !e.resolution && e.attempts.at(-1)?.terminationUnconfirmed)
      if (unconfirmed) {
        const a = unconfirmed.attempts.at(-1)!
        return { kind: 'blocked', reason: `“${this.stepById(live.run, unconfirmed.stepId)?.title}” could not be confirmed to have ended${a.pid ? ` (process ${a.pid})` : ''}, so cleanup waits. Check it, then choose Run cleanup anyway.` }
      }
    }
    for (const f of templateFields(step)) {
      if (!f.value) continue
      // Names that only exist while the step runs (a publication's {{ scan.hostname }}, {{ file.name }}) are not missing here, as the
      // validator knows (audit M-52: a Publish reports cleanup step with the default file name never ran).
      const locals = Object.fromEntries((f.locals ?? []).map((n) => [n, n]))
      const r = resolveValue(f.value, this.lookupFor(live, item, locals, true))
      if (r.missing.length) return { kind: 'blocked', reason: this.missingReason(live, r.missing[0], item) }
    }
    if (step.kind === 'publish-reports') {
      const scan = this.execByKey(live, step.config.scanStep, item)
      if (scan.exec?.status !== 'succeeded') return { kind: 'not-needed', reason: `Nothing to publish: “${scan.step?.title ?? step.config.scanStep}” did not complete.` }
    }
    return { kind: 'run' }
  }

  private async runOneCleanup(live: Live, step: CleanupStep, exec: StepExec, outcome: Outcome, item?: ItemRun) {
    const verdict = this.cleanupVerdict(live, step, exec, outcome, item)
    if (verdict.kind !== 'run') {
      exec.status = verdict.kind
      exec.reason = verdict.reason
      this.save(live)
      return
    }
    const result = await this.execute(live, step, exec, item)
    this.markReleased(live, step, result === 'succeeded' ? 'undone' : 'unknown', item)
  }

  private async runCleanup(live: Live, steps: CleanupStep[], execs: StepExec[], outcome: Outcome, item?: ItemRun) {
    for (let i = 0; i < steps.length; i++) {
      if (execs[i].status !== 'pending') continue
      await this.runOneCleanup(live, steps[i], execs[i], outcome, item)
    }
  }

  private workflowOutcome(run: WorkflowRun): Outcome {
    if (run.control.stop?.reason === 'user' || run.control.stop?.reason === 'app-quit') return 'cancelled'
    return finalStatus(run) === 'completed' ? 'success' : 'failure'
  }

  private async runWorkflowCleanup(live: Live) {
    if (live.cleaningUp) return
    live.cleaningUp = true
    try {
      await this.runCleanup(live, live.run.definition.cleanup, live.run.cleanup, this.workflowOutcome(live.run))
      live.run.cleanupDone = true
    } finally {
      live.cleaningUp = false
      this.save(live, true)
      this.kick(live)
    }
  }

  // ---- What the person does ----

  private liveOf(id: string): Live | undefined {
    return this.lives.get(id)
  }

  pause(id: string): WorkflowActionResult {
    const live = this.liveOf(id)
    if (!live) return { ok: false, error: 'This run is not available.' }
    if (live.run.endedAt || live.run.control.stop) return { ok: false, error: 'This run cannot be paused now.' }
    if (onlyCleanupLeft(live.run)) return { ok: false, error: 'Only the cleanup of this run is left, and it is not paused.' }
    live.run.control.pause = { at: now(), reason: 'user' }
    this.act(live, 'pause')
    this.save(live, true)
    return { ok: true }
  }

  /** Resume a paused run, or continue one that THOR UI's end interrupted. */
  resume(id: string, secrets: Record<string, string> = {}): WorkflowActionResult {
    const live = this.liveOf(id)
    if (!live) return { ok: false, error: 'This run is not available.' }
    if (this.closing) return { ok: false, error: CLOSING }
    const refused = this.takeSecrets(live, secrets)
    if (refused) return { ok: false, error: refused }
    const missing = this.missingSecrets(live)
    if (missing.length && !live.run.endedAt) return { ok: false, needSecrets: missing }
    const run = live.run
    if (run.interruptedAt) {
      // Continue after THOR UI ended: a pause the person had set stays; waiting for a decision stays while something waits.
      this.act(live, 'continue after interruption')
      delete run.interruptedAt
      this.clearAttentionPause(live)
    } else {
      this.act(live, 'resume')
      // An item that waits for a decision still holds the run back: the pause becomes that hold, so no new item starts (audit L-59).
      if (run.control.pause?.reason === 'user') run.control.pause = { at: now(), reason: 'attention' }
      this.clearAttentionPause(live)
    }
    this.save(live, true)
    this.kick(live)
    return { ok: true }
  }

  stop(id: string, reason: 'user' | 'app-quit' = 'user'): WorkflowActionResult {
    const live = this.liveOf(id)
    if (!live) return { ok: false, error: 'This run is not available.' }
    // A cleanup step tried again after the end does not reopen the run, and Stop does not end cleanup: it only relabelled the run "Stopped"
    // (audit L-57). That command is ended with End this command.
    if (live.run.endedAt) return { ok: false, error: 'This run has ended. A cleanup command that runs again can be ended in its step with End this command.' }
    // Only the workflow cleanup is left, which Stop does not end either.
    if (onlyCleanupLeft(live.run)) return { ok: false, error: 'Only the cleanup of this run is left, and Stop does not end it. A cleanup command that hangs can be ended in its step with End this command.' }
    this.act(live, reason === 'user' ? 'stop' : 'stop (THOR UI was closed)')
    delete live.run.interruptedAt
    this.requestStop(live, reason)
    this.save(live, true)
    this.kick(live)
    return { ok: true }
  }

  /**
   * THOR UI is closing: the runs at work are stopped, so that their cleanup runs before it ends, and with `waiting` the runs that wait for the
   * person too. A run that THOR UI's last end interrupted and that nobody continued stays as it is (audit L-59), to be continued or stopped
   * after the next start. Nothing new starts from now on.
   */
  stopAll(reason: 'app-quit', waiting = false) {
    this.closing = true
    for (const live of this.lives.values()) {
      const r = live.run
      // A run with only its cleanup left is waited for; there is nothing to stop.
      if (r.endedAt || r.interruptedAt || r.control.stop || onlyCleanupLeft(r)) continue
      if (this.isActive(live) || (waiting && needsAttention(r))) this.stop(r.id, reason)
    }
  }

  /**
   * Ends every command at once, cleanup included (the application is ending). What is left of them after a short wait is killed before this
   * returns: the application does not live long enough for the second signal of a normal end (audit L-39).
   */
  killAll() {
    for (const live of this.lives.values()) for (const c of [...live.controllers, ...live.cleanupControllers]) c.abort()
    endAllNow()
    this.flush()
  }

  /**
   * Ends one cleanup command that runs, with everything it started (one that hangs: an unmount of a share that is gone). Stop does not end
   * cleanup, so it could not be ended at all, and THOR UI could not be closed while it ran (audit M-44). It counts as failed: the step stays in
   * the open actions, with Retry cleanup and Mark as handled.
   */
  endCommand(id: string, t: ExecTarget): WorkflowActionResult {
    const live = this.liveOf(id)
    if (!live) return { ok: false, error: 'This run is not available.' }
    const found = this.locate(live, t)
    const ctrl = found && live.execControllers.get(found.exec)
    if (!found?.cleanup || !ctrl || found.exec.status !== 'running') return { ok: false, error: 'This cleanup step is not running.' }
    this.act(live, 'ended a cleanup command', found.step.title + (found.item ? ` (${found.item.label})` : ''))
    ctrl.abort(ENDED_BY_YOU)
    this.save(live, true)
    return { ok: true }
  }

  chooseItems(id: string, indexes: number[], secrets: Record<string, string> = {}): WorkflowActionResult {
    if (this.closing) return { ok: false, error: CLOSING }
    const live = this.liveOf(id)
    const loop = live && loopOf(live.run)
    if (!live || !loop || loop.status !== 'choosing') return { ok: false, error: 'The run does not wait for a choice of items.' }
    const asked = this.secretsFirst(live, secrets)
    if (asked) return asked
    const keep = new Set(indexes)
    for (const item of loop.items) {
      if (!keep.has(item.index)) {
        item.status = 'not-run'
        for (const e of item.steps) {
          e.status = 'skipped'
          e.reason = 'Not selected.'
        }
        for (const e of item.cleanup) {
          e.status = 'not-needed'
          e.reason = 'Not selected.'
        }
      }
    }
    loop.status = 'running'
    this.act(live, `chose ${keep.size} of ${loop.items.length} items`)
    this.save(live, true)
    this.kick(live)
    return { ok: true }
  }

  private locate(live: Live, t: ExecTarget): { exec: StepExec; step: Step | CleanupStep; item?: ItemRun; cleanup: boolean; index: number } | undefined {
    const run = live.run
    const step = this.stepById(run, t.stepId)
    if (!step) return
    if (t.item !== undefined) {
      const item = loopOf(run)?.items[t.item]
      const node = this.loopNode(run)
      if (!item || !node) return
      let index = node.steps.findIndex((s) => s.id === t.stepId)
      if (index >= 0) return { exec: item.steps[index], step, item, cleanup: false, index }
      index = node.cleanup.findIndex((s) => s.id === t.stepId)
      if (index >= 0) return { exec: item.cleanup[index], step, item, cleanup: true, index }
      return
    }
    let index = run.definition.steps.findIndex((n) => n.id === t.stepId)
    if (index >= 0) return { exec: run.nodes[index] as StepExec, step, cleanup: false, index }
    index = run.definition.cleanup.findIndex((s) => s.id === t.stepId)
    if (index >= 0) return { exec: run.cleanup[index], step, cleanup: true, index }
  }

  /** Keys a step uses values of. */
  private depsOf(step: Step | CleanupStep): string[] {
    const keys = new Set<string>()
    for (const f of templateFields(step)) for (const r of parseTemplate(f.value).refs) if (r.path[0] === 'steps' && r.path[1]) keys.add(r.path[1])
    if (step.kind === 'publish-reports' && step.config.scanStep) keys.add(step.config.scanStep)
    return [...keys]
  }

  /**
   * What a retry of a failed step would run. It runs alone (with what follows it) when every step it uses values of is still good: it
   * succeeded, no cleanup undid it, and its scan is still there. Otherwise those steps run again first, and steps that use their values too.
   */
  retryPlan(id: string, t: ExecTarget): RetryPlan {
    const live = this.liveOf(id)
    if (!live) return { ok: false, steps: [], reason: 'This run is not available.' }
    const found = this.locate(live, t)
    if (!found) return { ok: false, steps: [], reason: 'This step is not part of the run.' }
    const { exec, step, item, cleanup } = found
    // Nothing of an interrupted run moves before Continue, which also asks for the secrets again.
    if (live.run.interruptedAt) return { ok: false, steps: [], reason: CONTINUE_FIRST }
    const stop = live.run.control.stop
    if (stop && (hasActiveWork(live.run) || live.cleaningUp)) return { ok: false, steps: [], reason: 'The run is stopping. Wait until it has stopped.' }
    // While other work goes on, a cleanup step, a step that waits for the person and a step of an item that has ended can be retried.
    const allowedWhileBusy = cleanup || exec.attention || item?.status === 'attention' || (!!item && FINAL_ITEM.includes(item.status))
    if (hasActiveWork(live.run) && !allowedWhileBusy) return { ok: false, steps: [], reason: 'Wait until the work in progress has ended.' }
    if (live.running.has(exec)) return { ok: false, steps: [], reason: 'The step is running.' }
    if (cleanup) {
      if (!['failed', 'blocked', 'uncertain'].includes(exec.status)) return { ok: false, steps: [], reason: 'Only a cleanup step that failed or could not run can be retried.' }
      if (item && (item.status === 'cleaning-up' || live.itemsInFlight.has(item.index))) return { ok: false, steps: [], reason: 'Wait until the cleanup of this item has finished.' }
      return {
        ok: true,
        mode: 'direct',
        steps: [{ stepId: step.id, title: step.title, reason: `It runs again with the values of ${item ? item.label : 'the run'}.` }],
        notes: [
          'Nothing else runs.',
          ...(exec.status === 'uncertain' ? ['Its earlier attempt may still be running or may have done part of its work: running it again can do that twice. Check first.'] : [])
        ]
      }
    }
    if (!['failed', 'blocked', 'cancelled'].includes(exec.status)) return { ok: false, steps: [], reason: 'Only a step that failed, could not start or was cancelled can be retried.' }
    if (stop && stop.reason !== 'policy') return { ok: false, steps: [], reason: 'This run was stopped. Start the workflow again to process its items; its cleanup steps can still be retried.' }
    const loopNode = this.loopNode(live.run)
    if (!item && loopNode && loopOf(live.run)?.collectedAt && parseTemplate(loopNode.collection).refs.some((r) => r.path[1] === step.key)) {
      return { ok: false, steps: [], reason: 'The items were taken from this step’s result. Start the workflow again to use a new result.' }
    }
    const scopeSteps: (Step | CleanupStep)[] = item ? loopNode!.steps : live.run.definition.steps.filter((n): n is Step => !isForEach(n))
    const scopeExec = (key: string) => this.execByKey(live, key, item)
    const invalid = new Map<string, string>()
    const visit = (s: Step | CleanupStep, seen: Set<string>): string | undefined => {
      for (const key of this.depsOf(s)) {
        if (seen.has(key)) continue
        seen.add(key)
        const d = scopeExec(key)
        if (d.loop || !d.exec || !d.step) continue
        const inScope = scopeSteps.some((x) => x.key === key)
        let why: string | undefined
        if (d.exec.status === 'uncertain') return `It is not known what “${d.step.title}” did. Decide that first.`
        if (d.exec.status !== 'succeeded') why = `It did not complete.`
        else if (d.exec.effect?.state === 'undone') why = `Reversed by the cleanup step “${this.stepById(live.run, d.exec.effect.by)?.title}” at ${new Date(d.exec.effect.at).toLocaleTimeString()}, so it has to run again.`
        else if (d.exec.effect?.state === 'unknown') why = `Its cleanup “${this.stepById(live.run, d.exec.effect.by)?.title}” failed, so its state is not known.`
        else if (d.step.kind === 'thor-scan' && !this.deps.scans.get(String(d.exec.outputs?.scanId ?? ''))) why = 'Its scan was deleted.'
        // A step that is still good stands on its own (a finished scan does not need its mount any more). One that runs again needs
        // what it uses to be good as well.
        if (!why) continue
        if (!inScope) return `“${d.step.title}” runs once for the whole run and would have to run again. Start the workflow again.`
        invalid.set(d.step.id, why)
        const deeper = visit(d.step, seen)
        if (deeper) return deeper
      }
    }
    const blocker = visit(step, new Set())
    if (blocker) return { ok: false, steps: [], reason: blocker }
    // Steps that use a value of a step that runs again would hand on old values: they run again too.
    const rerun = new Set<string>([...invalid.keys(), step.id])
    const reasons = new Map<string, string>(invalid)
    for (const s of scopeSteps) {
      if (rerun.has(s.id)) continue
      const idx = scopeSteps.indexOf(s)
      if (idx > scopeSteps.indexOf(step)) continue
      const uses = this.depsOf(s).find((k) => [...rerun].some((r) => this.stepById(live.run, r)?.key === k))
      if (uses && this.isDepOf(live, step, s, item)) {
        rerun.add(s.id)
        reasons.set(s.id, `Uses a value of “${scopeSteps.find((x) => x.key === uses)?.title}”, which runs again.`)
      }
    }
    reasons.set(step.id, exec.status === 'blocked' ? 'It could not start.' : exec.status === 'cancelled' ? 'It was cancelled.' : 'It failed.')
    const ordered = scopeSteps.filter((s) => rerun.has(s.id)).map((s) => ({ stepId: s.id, title: s.title, reason: reasons.get(s.id) ?? '' }))
    return { ok: true, mode: rerun.size === 1 ? 'direct' : 'from', steps: ordered, notes: this.retryNotes(live, step as Step, item) }
  }

  /** What else a retry sets going, so that retrying one step never starts hours of other work by surprise. */
  private retryNotes(live: Live, step: Step, item?: ItemRun): string[] {
    const run = live.run
    const notes: string[] = []
    const loopNode = this.loopNode(run)
    const titles = (list: { title: string }[]) => list.map((x) => `“${x.title}”`).join(', ')
    if (item && loopNode) {
      const rest = loopNode.steps.slice(loopNode.steps.findIndex((s) => s.id === step.id) + 1)
      const cleanup = loopNode.cleanup.length ? `its cleanup (${titles(loopNode.cleanup)})` : ''
      if (rest.length) notes.push(`After it, ${item.label} goes on with ${titles(rest)}${cleanup ? `, then ${cleanup}` : ''}.`)
      else if (cleanup) notes.push(`After it, the cleanup of ${item.label} runs (${titles(loopNode.cleanup)}).`)
    }
    const loop = loopOf(run)
    const at = run.definition.steps.findIndex((n) => n.id === step.id || (n.kind === 'for-each' && n.steps.some((s) => s.id === step.id)))
    const later = run.definition.steps.filter((n, i) => i > at && run.nodes[i]?.status === 'skipped').map((n) => (n.kind === 'for-each' ? { title: `${n.title} (all its items)` } : n))
    if (run.control.stop?.reason === 'policy') {
      const waiting = (loop?.items ?? []).filter((i) => i.status === 'not-run' && i.steps.every((e) => e.status === 'pending')).length
      const stopped = (loop?.items ?? []).filter((i) => i.status === 'cancelled' && i !== item).length
      const parts = [
        stopped ? `${plural(stopped, 'item')} that the stop cancelled while in progress ${stopped === 1 ? 'starts' : 'start'} again from the first step` : '',
        waiting ? `${plural(waiting, 'item')} that had not started ${waiting === 1 ? 'is' : 'are'} processed` : '',
        later.length ? `${titles(later)} ${later.length === 1 ? 'runs' : 'run'}` : ''
      ].filter(Boolean)
      if (parts.length) notes.push(`The run then goes on where the stop left it: ${parts.join(', then ')}.`)
    } else if (!item && later.length) notes.push(`Then the steps it held up run: ${titles(later)}.`)
    if (run.endedAt && run.definition.cleanup.length) notes.push(`The run reopens. When it ends, its workflow cleanup is looked at again (${titles(run.definition.cleanup)}).`)
    return notes
  }

  /** `s` is one of the steps `target` uses values of, directly or through others. */
  private isDepOf(live: Live, target: Step | CleanupStep, s: Step | CleanupStep, item?: ItemRun): boolean {
    const seen = new Set<string>()
    const walk = (x: Step | CleanupStep): boolean =>
      this.depsOf(x).some((k) => {
        if (seen.has(k)) return false
        seen.add(k)
        if (k === s.key) return true
        const d = this.execByKey(live, k, item)
        return !!d.step && walk(d.step)
      })
    return walk(target)
  }

  retry(id: string, t: ExecTarget, secrets: Record<string, string> = {}): WorkflowActionResult {
    if (this.closing) return { ok: false, error: CLOSING }
    const live = this.liveOf(id)
    if (!live) return { ok: false, error: 'This run is not available.' }
    if (live.run.interruptedAt) return { ok: false, error: CONTINUE_FIRST }
    const refused = this.takeSecrets(live, secrets)
    if (refused) return { ok: false, error: refused }
    const plan = this.retryPlan(id, t)
    if (!plan.ok) return { ok: false, error: plan.reason }
    const found = this.locate(live, t)!
    const missing = this.missingSecrets(live)
    if (missing.length) return { ok: false, needSecrets: missing }
    const run = live.run
    const { item, cleanup, exec } = found
    this.act(live, plan.mode === 'from' ? `retry from ${plan.steps[0].title}` : 'retry', found.step.title + (item ? ` (${item.label})` : ''))
    if (cleanup) {
      // Choosing Retry for a cleanup step whose end was not confirmed is the person's decision that it may run again.
      exec.resolution = exec.status === 'uncertain' ? 'run-again' : undefined
      exec.status = 'pending'
      exec.reason = undefined
      this.save(live, true)
      void this.cleanupAction(live, found.step as CleanupStep, exec, item)
      return { ok: true }
    }
    const rerun = new Set(plan.steps.map((s) => s.stepId))
    delete run.interruptedAt
    this.reopenRun(live, item)
    if (item) {
      const node = this.loopNode(run)!
      const targetIndex = node.steps.findIndex((s) => s.id === t.stepId)
      if (FINAL_ITEM.includes(item.status)) {
        // A new round: what ran before is kept in the history; steps still good are carried over as they are.
        item.history.push({ round: item.round, steps: clone(item.steps), cleanup: clone(item.cleanup) })
        item.round++
        item.steps = item.steps.map((e, i) => (rerun.has(e.stepId) || (i > targetIndex && (e.status !== 'succeeded' || this.usesAny(live, node.steps[i], rerun))) ? newExec(e.stepId) : clone(e)))
        item.cleanup = item.cleanup.map((e) => newExec(e.stepId))
        item.endedAt = undefined
        item.workDirLeft = undefined
      } else {
        item.steps.forEach((e, i) => {
          if (rerun.has(e.stepId) || (i > targetIndex && e.status === 'skipped')) {
            e.status = 'pending'
            e.reason = undefined
            e.attention = false
          }
        })
      }
      item.closing = undefined
      item.outcome = undefined
      const loop = loopOf(run)!
      // An item that waits for the person still holds its place. One that had ended queues again, so the limit of items at a time holds.
      const reopened = item.status !== 'attention'
      item.status = reopened ? 'pending' : 'active'
      if (loop.status === 'done') loop.status = 'running'
      this.clearAttentionPause(live)
      this.save(live, true)
      if (reopened) this.kick(live)
      else void this.advanceItem(live, node, item)
      return { ok: true }
    }
    const targetIndex = run.definition.steps.findIndex((n) => n.id === t.stepId)
    run.nodes.forEach((e, i) => {
      if (isLoopExec(e)) {
        if (i > targetIndex && e.status === 'skipped') e.status = 'pending'
        return
      }
      if (rerun.has(e.stepId) || (i > targetIndex && e.status === 'skipped')) {
        e.status = 'pending'
        e.reason = undefined
        e.attention = false
        e.effect = undefined
      }
    })
    this.clearAttentionPause(live)
    this.save(live, true)
    this.kick(live)
    return { ok: true }
  }

  /**
   * The run goes on after it had stopped or ended: what a stop by the failure setting left out is open again (the items not started, the
   * steps after), items the stop cancelled start again from their first step (not `except`, which the caller takes care of), and the
   * workflow cleanup is looked at again at the new end.
   */
  private reopenRun(live: Live, except?: ItemRun) {
    const run = live.run
    if (run.control.stop) {
      // The failure setting of a step stopped the run: it goes on with what the stop left out (the items not started, the steps after).
      delete run.control.stop
      const loop = loopOf(run)
      for (const i of loop?.items ?? []) {
        if (i.status === 'not-run' && i.steps.every((e) => e.status === 'pending')) i.status = 'pending'
        // Items the stop cancelled while they were in progress start again from their first step: their cleanup has run, so what they had
        // prepared is gone (audit M-41: they stayed cancelled, listed nowhere).
        else if (i.status === 'cancelled' && i !== except) {
          i.history.push({ round: i.round, steps: clone(i.steps), cleanup: clone(i.cleanup) })
          i.round++
          i.steps = i.steps.map((e) => newExec(e.stepId))
          i.cleanup = i.cleanup.map((e) => newExec(e.stepId))
          i.endedAt = undefined
          i.workDirLeft = undefined
          i.closing = undefined
          i.outcome = undefined
          i.status = 'pending'
        }
      }
      if (loop?.status === 'done' && loop.items.some((i) => i.status === 'pending')) loop.status = 'running'
      // What the stop left out is open again, and no longer says why it did not run (audit L-57: a reopened For each kept it).
      for (const n of run.nodes) {
        if (n.status !== 'skipped' || n.reason !== 'Not run: the run was stopped.') continue
        n.status = 'pending'
        n.reason = undefined
      }
    }
    if (run.endedAt || run.cleanupDone) {
      // The run had ended: its workflow cleanup is looked at again at the new end. A cleanup step that undoes a step runs only when that step ran again.
      run.cleanupDone = false
      for (const e of run.cleanup) {
        e.status = 'pending'
        e.reason = undefined
      }
    }
    run.endedAt = undefined
  }

  private usesAny(live: Live, step: Step, ids: Set<string>) {
    const keys = [...ids].map((i) => this.stepById(live.run, i)?.key)
    return this.depsOf(step).some((k) => keys.includes(k))
  }

  skipItem(id: string, index: number, secrets: Record<string, string> = {}): WorkflowActionResult {
    if (this.closing) return { ok: false, error: CLOSING }
    const live = this.liveOf(id)
    const node = live && this.loopNode(live.run)
    const item = live && loopOf(live.run)?.items[index]
    if (!live || !node || !item) return { ok: false, error: 'This item is not available.' }
    if (live.run.interruptedAt) return { ok: false, error: CONTINUE_FIRST }
    if (item.status !== 'attention') return { ok: false, error: 'Only an item that waits for you can be skipped.' }
    const asked = this.secretsFirst(live, secrets)
    if (asked) return asked
    for (const e of item.steps) e.attention = false
    this.closeItem(item, 'skipped', `Not run: the item was skipped.`)
    item.status = 'cleaning-up'
    this.act(live, 'skip item', item.label)
    this.clearAttentionPause(live)
    this.save(live, true)
    void this.advanceItem(live, node, item)
    return { ok: true }
  }

  /**
   * What the items use of the steps that run once, when it is no longer there: the workflow cleanup at the end of the run undid it (a share
   * disconnected), or it did not complete. Items that start again would fail on it, so the workflow has to start again.
   */
  private loopDepsGone(live: Live, node: ForEachNode): string | undefined {
    for (const s of [...node.steps, ...node.cleanup]) {
      for (const key of this.depsOf(s)) {
        const d = this.execByKey(live, key)
        if (!d.exec || !d.step) continue
        const by = d.exec.effect && this.stepById(live.run, d.exec.effect.by)?.title
        if (d.exec.effect?.state === 'undone') return `The items use “${d.step.title}”, which runs once for the whole run and was undone at its end by the cleanup step “${by}”. Start the workflow again.`
        if (d.exec.effect?.state === 'unknown') return `The items use “${d.step.title}”, which runs once for the whole run; its cleanup “${by}” failed at the end of the run, so its state is not known. Start the workflow again.`
        if (d.exec.status !== 'succeeded') return `The items use “${d.step.title}”, which runs once for the whole run and did not complete. Start the workflow again.`
      }
    }
  }

  /**
   * A failed item stopped the run (its step is set to stop the workflow): the person skips it, and the run goes on with the items the stop left
   * out (audit M-50: only a retry of the same step could continue such a run, so one item that could not be fixed held back all the others).
   * The item's failure stays recorded; it counts as skipped.
   */
  skipAndContinue(id: string, index: number, secrets: Record<string, string> = {}): WorkflowActionResult {
    if (this.closing) return { ok: false, error: CLOSING }
    const live = this.liveOf(id)
    const node = live && this.loopNode(live.run)
    const item = live && loopOf(live.run)?.items[index]
    if (!live || !node || !item) return { ok: false, error: 'This item is not available.' }
    const run = live.run
    if (run.interruptedAt) return { ok: false, error: CONTINUE_FIRST }
    if (run.control.stop?.reason !== 'policy' || item.status !== 'failed') return { ok: false, error: 'Only an item whose failure stopped the run can be skipped to go on.' }
    if (hasActiveWork(run) || live.cleaningUp || !run.endedAt) return { ok: false, error: 'The run is stopping. Wait until it has stopped.' }
    const gone = this.loopDepsGone(live, node)
    if (gone) return { ok: false, error: gone }
    const asked = this.secretsFirst(live, secrets, true)
    if (asked) return asked
    this.act(live, 'skip item and continue', item.label)
    item.status = 'skipped'
    item.closing = 'skipped'
    this.reopenRun(live, item)
    this.clearAttentionPause(live)
    this.save(live, true)
    this.kick(live)
    return { ok: true }
  }

  /**
   * Retries every failed item at once, each from its step that failed (audit M-51: one at a time, and the Retry of the other items was gone
   * while one ran). Items that cannot be retried are named in the answer; the others start, as many at a time as the For each allows.
   */
  retryFailedItems(id: string, secrets: Record<string, string> = {}): WorkflowActionResult & { retried?: number; notes?: string[] } {
    if (this.closing) return { ok: false, error: CLOSING }
    const live = this.liveOf(id)
    const node = live && this.loopNode(live.run)
    const loop = live && loopOf(live.run)
    if (!live || !node || !loop) return { ok: false, error: 'This run has no items.' }
    if (live.run.interruptedAt) return { ok: false, error: CONTINUE_FIRST }
    const targets = failedItemSteps(live.run).map((f) => ({ item: loop.items[f.item], t: { stepId: f.stepId, item: f.item } }))
    if (!targets.length) return { ok: false, error: 'No item has a failed step to retry.' }
    const refused = this.takeSecrets(live, secrets)
    if (refused) return { ok: false, error: refused }
    const missing = this.missingSecrets(live)
    if (missing.length) return { ok: false, needSecrets: missing }
    const notes: string[] = []
    let retried = 0
    for (const { item, t } of targets) {
      const r = this.retry(id, t)
      if (r.ok) retried++
      else notes.push(`${item.label}: ${r.error ?? 'it cannot be retried.'}`)
    }
    if (!retried) return { ok: false, error: notes.join(' ') }
    return { ok: true, retried, ...(notes.length ? { notes } : {}) }
  }

  /** The person's decision about a step whose outcome is not known. */
  resolve(id: string, t: ExecTarget, decision: 'run-again' | 'treated-as-failed' | 'treated-as-done', secrets: Record<string, string> = {}): WorkflowActionResult {
    if (this.closing) return { ok: false, error: CLOSING }
    const live = this.liveOf(id)
    if (!live) return { ok: false, error: 'This run is not available.' }
    if (live.run.interruptedAt) return { ok: false, error: CONTINUE_FIRST }
    const found = this.locate(live, t)
    if (!found || found.exec.status !== 'uncertain') return { ok: false, error: 'This step does not wait for a decision.' }
    const { exec, step, item, cleanup, index } = found
    const closed = !!item && !cleanup && (!!item.closing || FINAL_ITEM.includes(item.status))
    const stoppedByPerson = !!live.run.control.stop && live.run.control.stop.reason !== 'policy'
    if (closed && decision === 'run-again') return { ok: false, error: `This item has ended. Treat the step as failed or as done${stoppedByPerson ? '' : '; a failed step can then be retried'}.` }
    if (decision === 'treated-as-done' && step.kind !== 'command') return { ok: false, error: 'Only a command can be treated as done: other steps produce values that cannot be made up.' }
    if (decision === 'treated-as-done' && step.kind === 'command' && step.config.outputs.some((o) => o.required)) return { ok: false, error: 'This command has required outputs, so it cannot be treated as done. Run it again or treat it as failed.' }
    const asked = this.secretsFirst(live, secrets)
    if (asked) return asked
    exec.resolution = decision
    this.act(live, DECIDED[decision], step.title + (item ? ` (${item.label})` : ''))
    const run = live.run
    if (decision === 'run-again') {
      exec.status = 'pending'
      exec.reason = undefined
    } else if (decision === 'treated-as-done') {
      exec.status = 'succeeded'
      exec.outputs = exec.attempts.at(-1)?.outputs ?? {}
      exec.outputSpots = exec.attempts.at(-1)?.outputSpots
      exec.reason = 'Treated as done by you.'
    } else {
      exec.status = 'failed'
      exec.reason = 'Treated as failed by you.'
    }
    if (cleanup || closed) {
      // Only "run it again" runs a cleanup step. Treated as done or as failed, it is not run: that is what the person decided, and the record
      // says so (audit M-45: the command ran a second time).
      const again = cleanup && decision === 'run-again'
      if (cleanup && !again) this.markReleased(live, step as CleanupStep, decision === 'treated-as-done' ? 'undone' : 'unknown', item, true)
      this.save(live, true)
      // A decision can let the cleanup that waited for it go on.
      void this.cleanupAction(live, again ? (step as CleanupStep) : undefined, again ? exec : undefined, item)
      return { ok: true }
    }
    if (item) {
      const node = this.loopNode(run)!
      if (decision === 'treated-as-failed') {
        item.status = 'active'
        if (!this.applyItemFailure(live, node, item, index)) void this.advanceItem(live, node, item)
      } else {
        item.status = 'active'
        void this.advanceItem(live, node, item)
      }
      this.clearAttentionPause(live)
      this.save(live, true)
      return { ok: true }
    }
    if (decision === 'treated-as-failed') this.afterTopStep(live, step as Step, exec, 'failed')
    this.save(live, true)
    this.kick(live)
    return { ok: true }
  }

  runCleanupAnyway(id: string, t: ExecTarget, secrets: Record<string, string> = {}): WorkflowActionResult {
    if (this.closing) return { ok: false, error: CLOSING }
    const live = this.liveOf(id)
    if (!live) return { ok: false, error: 'This run is not available.' }
    if (live.run.interruptedAt) return { ok: false, error: CONTINUE_FIRST }
    const found = this.locate(live, t)
    if (!found?.cleanup || found.exec.status !== 'blocked') return { ok: false, error: 'This cleanup step is not waiting.' }
    const asked = this.secretsFirst(live, secrets)
    if (asked) return asked
    found.exec.force = true
    found.exec.status = 'pending'
    this.act(live, 'ran a cleanup step anyway', found.step.title + (found.item ? ` (${found.item.label})` : ''))
    void this.cleanupAction(live, found.step as CleanupStep, found.exec, found.item)
    return { ok: true }
  }

  /**
   * The person has dealt with a cleanup step that failed or could not run (by hand, or it was not needed after all): it leaves the open
   * actions without running, the decision is recorded, and cleanup steps of the same scope that waited are looked at again.
   */
  markHandled(id: string, t: ExecTarget, secrets: Record<string, string> = {}): WorkflowActionResult {
    if (this.closing) return { ok: false, error: CLOSING }
    const live = this.liveOf(id)
    if (!live) return { ok: false, error: 'This run is not available.' }
    if (live.run.interruptedAt) return { ok: false, error: CONTINUE_FIRST }
    const found = this.locate(live, t)
    if (!found?.cleanup || !['failed', 'blocked'].includes(found.exec.status) || live.running.has(found.exec)) return { ok: false, error: 'Only a cleanup step that failed or could not run can be marked as handled.' }
    // The cleanup steps that waited for this one run next.
    const asked = this.secretsFirst(live, secrets)
    if (asked) return asked
    found.exec.status = 'skipped'
    found.exec.reason = `Marked as handled by you at ${new Date().toLocaleTimeString()}; THOR UI did not run it again.`
    // Handled by hand means let go of by hand: a retry prepares again what it needs (audit M-38).
    this.markReleased(live, found.step as CleanupStep, 'undone', found.item, true)
    this.act(live, 'marked a cleanup step as handled', found.step.title + (found.item ? ` (${found.item.label})` : ''))
    this.save(live, true)
    void this.cleanupAction(live, undefined, undefined, found.item)
    return { ok: true }
  }

  /**
   * Runs one cleanup step the person asked for (a retry, Run anyway, a decision), then looks again at the cleanup steps of the same scope that
   * waited (blocked) and at the run, so that nothing stays waiting for a wake-up that never comes.
   */
  private async cleanupAction(live: Live, step: CleanupStep | undefined, exec: StepExec | undefined, item?: ItemRun) {
    const run = live.run
    const outcome = item?.outcome ?? this.workflowOutcome(run)
    if (step && exec) await this.runOneCleanup(live, step, exec, outcome, item)
    const steps = item ? this.loopNode(run)!.cleanup : run.definition.cleanup
    const execs = item ? item.cleanup : run.cleanup
    const scopeDone = item ? FINAL_ITEM.includes(item.status) : run.cleanupDone
    if (scopeDone) {
      for (const e of execs) if (e.status === 'blocked') e.status = 'pending'
      await this.runCleanup(live, steps, execs, outcome, item)
      if (item) this.releaseWorkDir(live, item)
    }
    this.save(live, true)
    this.kick(live)
  }

  /**
   * The output file of an attempt, by the path the run recorded for it. Only recorded logs are handed out, only regular files, and only inside
   * the run folder as it really is (a link placed there by a command does not lead elsewhere).
   */
  runLog(id: string, rel: string): string | undefined {
    const live = this.liveOf(id)
    // The attempts of earlier rounds of an item too (audit L-58: their "Open full output" led nowhere).
    const earlier = (loopOf(live?.run as WorkflowRun)?.items ?? []).flatMap((i) => i.history.flatMap((h) => [...h.steps, ...h.cleanup]))
    if (!live || ![...allExecs(live.run).map((x) => x.exec), ...earlier].some((e) => e.attempts.some((a) => a.logFile === rel))) return
    const folder = this.deps.store.runFolder(live.run)
    try {
      const file = fs.realpathSync(path.resolve(folder, rel))
      const r = path.relative(fs.realpathSync(folder), file)
      if (!r || r.startsWith('..') || path.isAbsolute(r) || !fs.lstatSync(file).isFile()) return
      return file
    } catch {
      return undefined
    }
  }

  /** The run folder, or the work folder an item left in place. */
  runFolderOf(id: string, item?: number): string | undefined {
    const live = this.liveOf(id)
    if (!live) return
    if (item === undefined) return this.deps.store.runFolder(live.run)
    return loopOf(live.run)?.items[item]?.workDirLeft
  }

  /** Whether a path is one this run published (so it may be shown in its folder). */
  published(id: string, file: string): boolean {
    const live = this.liveOf(id)
    if (!live) return false
    return allExecs(live.run).some((x) => x.exec.attempts.some((a) => a.published?.some((p) => p.path === file)))
  }

  // ---- After a restart ----

  /** Marks what was in progress when THOR UI ended. Nothing whose outcome is not known is run again by itself. */
  private reconcile(live: Live) {
    const run = live.run
    for (const { exec, item } of allExecs(run)) {
      if (!['running', 'waiting', 'retry-wait'].includes(exec.status)) continue
      const step = this.stepById(run, exec.stepId)
      const a = exec.attempts.at(-1)
      const notLaunched = () => {
        if (a) {
          a.outcome = 'not-launched'
          a.phase = 'ended'
        }
        exec.status = 'pending'
      }
      if (exec.status === 'retry-wait') exec.status = 'pending'
      else if (!a || a.phase === 'prepared') notLaunched()
      else if (step?.kind === 'command') {
        a.outcome = 'uncertain'
        a.phase = 'ended'
        a.terminationUnconfirmed = true
        exec.status = 'uncertain'
        exec.reason = `THOR UI ended while this command was running${a.pid ? ` (process ${a.pid})` : ''}. It may have finished, failed or still be running. It is not run again by itself: check, then decide.`
        if (item && !isCleanup(step)) {
          item.status = 'attention'
          run.control.pause ??= { at: now(), reason: 'attention' }
        }
      } else if (step?.kind === 'thor-scan') {
        if (this.reconcileScan(exec, a, step, item)) run.control.pause ??= { at: now(), reason: 'attention' }
      } else notLaunched()
    }
    run.interruptedAt = now()
    this.save(live, true)
  }

  /** True when the step now waits for the person. */
  private reconcileScan(exec: StepExec, a: Attempt, step: Extract<Step, { kind: 'thor-scan' }>, item?: ItemRun): boolean {
    const s = a.scan && this.deps.scans.get(a.scan.id)
    a.phase = 'ended'
    if (!s) {
      a.outcome = 'not-launched'
      exec.status = 'pending'
      return false
    }
    if (s.state === 'Interrupted' && !s.launch) {
      // It was still waiting in the queue: THOR never started on it.
      a.outcome = 'not-launched'
      a.scan = { ...a.scan!, state: s.state }
      exec.status = 'pending'
      return false
    }
    const r = this.scanResult(step, a, s, false)
    a.scan = { id: s.config.id, hostname: s.config.sourceHostname, state: s.state, partial: s.partial, counts: { ...s.counts }, resultsFolder: s.config.outputDir }
    if (r.kind === 'succeeded') {
      a.outcome = 'succeeded'
      a.warnings = [...(a.warnings ?? []), 'THOR finished this scan while THOR UI was closed.']
      exec.status = 'succeeded'
      // At a restart no secret is known, so there is nothing to conceal.
      exec.outputs = r.outputs
      return false
    }
    a.outcome = 'interrupted'
    exec.status = 'failed'
    exec.attention = true
    exec.reason = s.detached
      ? `THOR kept scanning when THOR UI closed and is still running this scan (see the Scans page). Wait until it has ended before you decide: retrying${item ? ' or skipping the item' : ''} now runs the cleanup while THOR still reads the evidence.`
      : `THOR UI ended during this scan, which is now “${s.state}”. THOR does not continue an interrupted scan: retry to run a new one${item ? ', skip the item' : ''} or stop the run.`
    if (item) item.status = 'attention'
    return true
  }
}
