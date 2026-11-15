import { ChevronDown, ChevronRight, CircleAlert, CirclePause, CirclePlay, ExternalLink, FileText, FolderOpen, OctagonX, Play, Radar, RotateCcw, SkipForward } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatDuration, formatShortDateTime, plural } from '../../shared/format'
import { collectionsFor } from '../../shared/workflow/scope'
import { execWarnings, itemCounts, itemWarnings, loopOf, onlyCleanupLeft, runWarnings, scanIdsOf, type Outstanding, type RunView } from '../../shared/workflow/status'
import { placedSteps, STEP_TYPES } from '../../shared/workflow/steps'
import { isLoopExec, type Attempt, type CleanupStep, type ExecTarget, type ForEachNode, type ItemRun, type RetryPlan, type Step, type StepExec, type WorkflowDefinition, type WorkflowRun } from '../../shared/workflow/types'
import { useNow } from '../lib/hooks'
import { hrefFor, navigate } from '../lib/router'
import { useLab } from '../lib/store'
import { ATTEMPT_OUTCOME, EXEC_STATUS, isRunActive, ITEM_STATUS, ON_HOLD, useWorkflowRun } from '../lib/workflows'
import { StateBadge } from '../ui/Badges'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { FilterChips } from '../ui/Chips'
import { CopyButton } from '../ui/CopyButton'
import { ConfirmDialog } from '../ui/Dialog'
import { EmptyState } from '../ui/EmptyState'
import { Ic } from '../ui/Ic'
import { PathText } from '../ui/PathText'
import { STEP_ICONS } from './workflow/icons'
import { RunStatusBadge } from './WorkflowsPage'
import { StartDialog } from './workflow/StartDialog'
import { CommandsDialog, commandsSummary } from './workflow/WorkflowCommands'

type ActResult = { ok: boolean; error?: string; needSecrets?: string[]; notes?: string[] } | void
/**
 * Runs an action of the page. One that needs the secrets of the run (THOR UI was closed since it started) asks for them and runs again with
 * them: every decision that lets the run go on, not only Continue and Retry (audit M-42). `confirm` labels the button of that question.
 */
type Act = (work: (secrets?: Record<string, string>) => Promise<ActResult>, confirm?: string) => Promise<void>
type Live = NonNullable<RunView['liveOutput']>[string]

function Badge({ map, value }: { map: Record<string, { label: string; tone: string; icon: typeof CircleAlert; spin?: boolean }>; value: string }) {
  const s = map[value]
  return (
    <span className={`badge ${s.tone ? `badge--${s.tone}` : ''}`}>
      <Ic as={s.icon} size={14} className={s.spin ? 'spinner' : ''} />
      {s.label}
    </span>
  )
}

/** `running`: the attempt of a command that runs now; `live` is what it has written so far. */
function AttemptView({ runId, attempt, step, running, live }: { runId: string; attempt: Attempt; step: Step | CleanupStep; running?: boolean; live?: Live }) {
  const { runs } = useLab()
  const scan = attempt.scan ? runs.find((r) => r.config.id === attempt.scan!.id) : undefined
  return (
    <div className="wf-attempt">
      <div className="wf-attempt__head">
        <span className="wf-attempt__n">Attempt {attempt.n}</span>
        <span className="meta">
          {formatShortDateTime(attempt.startedAt)}
          {attempt.durationMs !== undefined && ` · ${formatDuration(attempt.durationMs)}`}
          {attempt.exitCode !== undefined && attempt.exitCode !== null && ` · exit code ${attempt.exitCode}`}
          {attempt.signal && ` · ended by ${attempt.signal}`}
          {attempt.outcome && ` · ${ATTEMPT_OUTCOME[attempt.outcome] ?? attempt.outcome.replace('-', ' ')}`}
        </span>
      </div>
      {attempt.waiting && <p className="meta">{attempt.waiting}</p>}
      {attempt.error && <p className="status--err wf-attempt__error">{attempt.error}</p>}
      {attempt.terminationUnconfirmed && <p className="status--warn">It could not be confirmed that the command and everything it started have ended.</p>}
      {attempt.preview && (
        <details className="wf-details">
          <summary>Command and inputs</summary>
          <dl className="kv wf-kv">
            <dt>Shell</dt>
            <dd className="mono">{attempt.preview.interpreter ?? attempt.preview.shell}</dd>
            {attempt.preview.workingDir && (
              <>
                <dt>Working directory</dt>
                <dd className="mono">{attempt.preview.workingDir}</dd>
              </>
            )}
            {attempt.preview.inputs.map((i) => (
              <div key={i.name} className="wf-kv__pair">
                <dt className="mono">{i.name}</dt>
                <dd className="mono">{i.sensitive ? <span className="faint">{i.value} (concealed)</span> : i.value}</dd>
              </div>
            ))}
          </dl>
          <pre className="codeblock wf-code">{attempt.preview.script}</pre>
        </details>
      )}
      {attempt.checks.length > 0 && (
        <ul className="wf-checks" aria-label="Checks">
          {attempt.checks.map((c, n) => (
            <li key={n} className={c.ok ? 'status--ok' : 'status--err'}>
              {c.ok ? '✓' : '✗'} {c.label}
              {c.detail && <span className="meta"> · {c.detail}</span>}
            </li>
          ))}
        </ul>
      )}
      {attempt.warnings?.map((w) => (
        <p key={w} className="status--warn meta">
          {w}
        </p>
      ))}
      {attempt.outcome === 'succeeded' && (step.kind === 'find-files' || step.kind === 'find-folders' || step.kind === 'input-list') && attempt.outputs?.count !== undefined && (
        <p className="meta">
          {plural(Number(attempt.outputs.count), step.kind === 'find-files' ? 'file' : step.kind === 'find-folders' ? 'folder' : 'item')} {step.kind === 'input-list' ? 'in the list' : 'found'}
        </p>
      )}
      {attempt.outputs && Object.keys(attempt.outputs).length > 0 && step.kind === 'command' && (
        <dl className="kv wf-kv">
          {Object.entries(attempt.outputs).map(([k, v]) => (
            <div key={k} className="wf-kv__pair">
              <dt className="mono">{k}</dt>
              <dd className="mono">{Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(', ') : typeof v === 'string' ? v : JSON.stringify(v)}</dd>
            </div>
          ))}
        </dl>
      )}
      {attempt.scan && (
        <div className="wf-scan">
          <a href={hrefFor({ name: 'run', id: attempt.scan.id, tab: 'findings' })} className="wf-scan__link">
            Scan {attempt.scan.hostname} <span className="mono">{attempt.scan.id}</span>
          </a>
          <StateBadge state={(scan?.state ?? attempt.scan.state) as never} />
          {(scan?.partial ?? attempt.scan.partial) && <span className="badge badge--outline">Incomplete coverage</span>}
          <span className="meta">
            {plural((scan ?? attempt.scan).counts.Alert, 'alert')} · {plural((scan ?? attempt.scan).counts.Warning, 'warning')} · {plural((scan ?? attempt.scan).counts.Notice, 'notice')}
          </span>
          {scan?.config.threads !== undefined && scan.state !== 'Queued' && (
            <span className="meta">
              {plural(scan.config.threads, 'thread')}
              {scan.config.threadsShared ? `, its share of the CPU budget with ${plural(scan.config.threadsShared - 1, 'other scan')}` : ''}
            </span>
          )}
          {scan && (
            <Button variant="ghost" size="sm" icon={FolderOpen} onClick={() => window.lab.open(scan.config.id, 'folder')}>
              Results folder
            </Button>
          )}
        </div>
      )}
      {attempt.published && attempt.published.length > 0 && (
        <ul className="wf-published" aria-label="Published files">
          {attempt.published.map((p) => (
            <li key={p.path}>
              <PathText value={p.path} className="mono" />
              <span className="meta">{p.already ? 'published before' : `${p.bytes.toLocaleString()} bytes`} · SHA-256 {p.sha256.slice(0, 12)}…</span>
              <Button variant="ghost" size="sm" iconOnly icon={FolderOpen} aria-label={`Show ${p.path} in its folder`} title="Show in folder" onClick={() => window.lab.revealPublished(runId, p.path)} />
            </li>
          ))}
        </ul>
      )}
      {/* While the command runs, the end of what it has written so far (audit L-60: "No output." until it had ended). */}
      {running && (
        <details className="wf-details" open>
          <summary>Output so far{live?.bytes ? ` (${live.bytes.toLocaleString()} bytes)` : ''}</summary>
          {live?.tail ? <pre className="codeblock wf-code wf-code--live" aria-live="off">{live.tail}</pre> : <p className="meta">No output yet. What the command writes appears here as it runs.</p>}
        </details>
      )}
      {!running && (attempt.outputTail || attempt.logFile) && (
        <details className="wf-details" open={attempt.outcome !== 'succeeded' && !!attempt.outputTail}>
          <summary>Output{attempt.outputBytes ? ` (${attempt.outputBytes.toLocaleString()} bytes)` : ''}</summary>
          {attempt.outputTail ? <pre className="codeblock wf-code">{attempt.outputTail}</pre> : <p className="meta">No output.</p>}
          <div className="wf-attempt__tools">
            {attempt.outputTail && <CopyButton text={attempt.outputTail} label="Copy output" size="sm" />}
            {attempt.logFile && (
              <Button size="sm" icon={FileText} onClick={() => void window.lab.openRunLog(runId, attempt.logFile!)}>
                Open full output
              </Button>
            )}
          </div>
        </details>
      )}
    </div>
  )
}

function StepBlock({ run, exec, step, item, marker, onEnd, live }: { run: WorkflowRun; exec: StepExec; step: Step | CleanupStep; item?: ItemRun; marker: string; onEnd?: () => void; live?: RunView['liveOutput'] }) {
  // A step that succeeded with warnings (a scan with incomplete coverage, places a search could not read) is open, and says so in its header
  // (audit M-40: it was folded away under "Succeeded").
  const warnings = execWarnings(exec)
  const [open, setOpen] = useState((exec.status !== 'succeeded' && exec.status !== 'pending' && exec.status !== 'not-needed' && exec.status !== 'skipped') || warnings.length > 0)
  const last = exec.attempts[exec.attempts.length - 1]
  const output = live?.[`${item?.index ?? 'run'}:${step.id}`]
  return (
    <li className="wf-exec">
      <button type="button" className="wf-exec__head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Ic as={open ? ChevronDown : ChevronRight} size={16} />
        <Ic as={STEP_ICONS[step.kind]} size={16} className="wf-step__icon" />
        <span className="wf-step__text">
          <span className="wf-type">{STEP_TYPES[step.kind].label}</span>
          <span className="wf-step__title">{step.title}</span>
        </span>
        <span className="wf-step__marker">{marker}</span>
        {exec.status === 'blocked' && 'when' in step ? <Badge map={{ blocked: ON_HOLD }} value="blocked" /> : <Badge map={EXEC_STATUS} value={exec.status} />}
        {warnings.length > 0 && <span className="badge badge--warning">{warnings.length === 1 ? 'Warning' : `${warnings.length} warnings`}</span>}
        {exec.attempts.length > 1 && <span className="meta">{exec.attempts.length} attempts</span>}
        {last?.durationMs !== undefined && <span className="meta num">{formatDuration(last.durationMs)}</span>}
      </button>
      {exec.reason && <p className={`wf-exec__reason ${exec.status === 'failed' || exec.status === 'blocked' ? 'status--err' : exec.status === 'uncertain' ? 'status--warn' : 'meta'}`}>{exec.reason}</p>}
      {/* Stop does not end cleanup, so a cleanup command that hangs is ended here, on its own (audit M-44). */}
      {onEnd && 'when' in step && step.kind === 'command' && exec.status === 'running' && (
        <div className="wf-exec__end">
          <Button size="sm" variant="dangerOutline" icon={OctagonX} onClick={onEnd}>
            End this command
          </Button>
          <span className="meta">Stop does not end cleanup. End it if it hangs, such as an unmount of a share that is gone.</span>
        </div>
      )}
      {exec.effect && (
        <p className="meta wf-exec__reason">
          {exec.effect.handled
            ? `${exec.effect.state === 'undone' ? 'Let go of by hand' : 'Not known whether it was let go of'}: you decided about the cleanup step “${titleIn(run, exec.effect.by)}” (${formatShortDateTime(exec.effect.at)}). A retry prepares it again.`
            : exec.effect.state === 'undone'
              ? `Reversed afterwards by the cleanup step “${titleIn(run, exec.effect.by)}” (${formatShortDateTime(exec.effect.at)}).`
              : `The cleanup step “${titleIn(run, exec.effect.by)}” failed, so what this step prepared may still be in place. See Open actions.`}
        </p>
      )}
      {open && exec.attempts.length > 0 && (
        <div className="wf-exec__attempts">
          {[...exec.attempts].reverse().map((a) => (
            <AttemptView key={a.n} runId={run.id} attempt={a} step={step} running={a === last && step.kind === 'command' && exec.status === 'running'} live={a === last ? output : undefined} />
          ))}
        </div>
      )}
      {open && exec.attempts.length === 0 && item && <p className="meta wf-exec__reason">Has not run yet.</p>}
    </li>
  )
}

/** The list a For each goes through, by the step that makes it: “Find the images” (files found). */
function collectionName(def: WorkflowDefinition, collection: string): string {
  const loop = def.steps.find((n): n is ForEachNode => n.kind === 'for-each')
  const c = loop && collectionsFor(def, loop).find((x) => `{{ ${x.path} }}` === collection.trim())
  return c ? `“${c.from}” (${c.label.toLowerCase()})` : collection
}

const titleIn = (run: WorkflowRun, stepId: string) => placedSteps(run.definition).find((p) => p.step.id === stepId)?.step.title ?? 'a cleanup step'

/** What "Treat as failed" will do, from the failure setting of the step. */
function failedMeans(step: Step | CleanupStep | undefined, label?: string): string {
  if (!step || 'when' in step) return 'The cleanup steps after it can then run.'
  if (step.onFailure === 'skip-item') return `“${step.title}” is set to skip the item: ${label ?? 'the item'} is skipped, its cleanup runs and the next item starts.`
  if (step.onFailure === 'pause') return `“${step.title}” is set to wait for you: ${label ?? 'the item'} keeps waiting, with Retry and Skip the item.`
  return `“${step.title}” is set to stop the workflow: no new item starts, running scans are cancelled and the cleanup steps run.`
}

type Decision = { title: string; body: string; confirm: string; run: (secrets?: Record<string, string>) => Promise<ActResult> }

function OutstandingPanel({
  run,
  items,
  act,
  onRetry,
  busy,
  missingSecrets
}: {
  run: WorkflowRun
  items: Outstanding[]
  act: Act
  onRetry: (t: ExecTarget, title: string, cleanup: boolean) => void
  busy: boolean
  missingSecrets: string[]
}) {
  const [decision, setDecision] = useState<Decision | null>(null)
  if (!items.length) return null
  const target = (o: Outstanding): ExecTarget => ({ stepId: o.stepId!, ...(o.item !== undefined ? { item: o.item } : {}) })
  const ask = (d: Decision) => setDecision(d)
  const stepOf = (o: Outstanding) => placedSteps(run.definition).find((p) => p.step.id === o.stepId)?.step
  const labelOf = (o: Outstanding) => (o.item !== undefined ? loopOf(run)?.items[o.item]?.label : undefined)
  // Nothing of an interrupted run is decided before Continue, which also asks for the secrets again.
  const held = run.status === 'interrupted' ? 'Choose Continue first: THOR UI then asks for the secrets again, and you can decide here.' : undefined
  const doneOff = (o: Outstanding) => {
    const s = stepOf(o)
    const required = s?.kind === 'command' ? s.config.outputs.filter((x) => x.required).map((x) => x.name) : []
    return held ?? (s && s.kind !== 'command' ? 'Not possible: only a command can be treated as done; this step produces values that cannot be made up.' : required.length ? `Not possible: this command must report ${required.map((n) => `“${n}”`).join(', ')}, which only a real run gives.` : undefined)
  }
  // Say whether the run is held up by these entries or whether they can wait, and what a failed cleanup can mean.
  const waits = run.status === 'needs-attention'
  const lead = waits
    ? `The run waits for your decision: no new item starts until you have dealt with the entries marked as waiting. Items that are already active finish.${missingSecrets.length ? ' THOR UI was closed since the run started and does not keep secrets: it asks for them again before the run goes on.' : ''}`
    : run.status === 'interrupted'
      ? undefined
      : [
          items.some((o) => o.kind === 'cleanup' || o.kind === 'work-dir') && 'A cleanup that failed or could not run may have left something behind, such as an attached image or an open connection: check it, then retry the cleanup.',
          items.some((o) => o.kind === 'failed-step') && 'A failed step can be retried once its cause is fixed. Nothing happens by itself, and you can also leave it as it is.'
        ].filter(Boolean).join(' ')
  // Items with a failed step, retried together (audit M-51).
  const failedItems = items.filter((o) => o.kind === 'failed-step' && o.item !== undefined)
  const atOnce = run.definition.steps.find((n): n is ForEachNode => n.kind === 'for-each')?.maxActive ?? 1
  return (
    <section className="wf-outstanding" aria-labelledby="wf-out">
      <div className="wf-section__head">
        <h2 className="h2" id="wf-out">
          {waits ? 'Waiting for you' : 'Open actions'}
        </h2>
        {failedItems.length > 1 && (
          <Button
            size="sm"
            icon={RotateCcw}
            disabled={!!held || busy}
            reason={held}
            onClick={() =>
              ask({
                title: `Retry ${plural(failedItems.length, 'failed item')}?`,
                body: `Each starts again from the step that failed (and the steps whose values it uses), ${atOnce === 1 ? 'one item at a time' : `${atOnce} items at a time`}, as the For each allows. Fix what made them fail first.`,
                confirm: 'Retry all',
                run: (s) => window.lab.retryFailedItems(run.id, s)
              })
            }
          >
            Retry all failed items ({failedItems.length})
          </Button>
        )}
      </div>
      {lead && <p className="meta wf-outstanding__lead">{lead}</p>}
      {/* Every button below is switched off until then: the way on is said where it is seen, not only in their tooltips (audit M-58). */}
      {held && (
        <p className="status status--warn wf-outstanding__lead" role="status">
          <Ic as={CircleAlert} />
          {held}
        </p>
      )}
      <ul>
        {items.map((o) => (
          <li key={o.key} className={`wf-out wf-out--${o.kind}`}>
            <Ic as={CircleAlert} size={16} className={o.kind === 'failed-step' || o.kind === 'cleanup' ? 'status--err' : 'status--warn'} />
            <div className="wf-out__body">
              <div className="wf-out__title">
                {/* The entry leads to its item (audit L-60). */}
                {o.item !== undefined && o.kind !== 'work-dir' ? <a href={hrefFor({ name: 'workflow-run', id: run.id, item: o.item })}>{o.title}</a> : o.title}
                {(o.kind === 'attention' || (o.kind === 'uncertain' && waits)) && <span className="badge badge--warning wf-out__waits">Needs you</span>}
              </div>
              <div className="meta">{o.message}</div>
              {/* Why Treat as done is not offered, where it is seen, not only in the tooltip of a switched-off button (audit L-75). */}
              {o.actions.includes('treat-done') && !held && doneOff(o) && <div className="meta wf-out__why">{doneOff(o)}</div>}
            </div>
            {/* While an action is under way the buttons wait for it: a second click used to come back as a false error (audit L-58). */}
            <div className="wf-out__actions" aria-busy={busy || undefined} style={busy ? { pointerEvents: 'none', opacity: 0.6 } : undefined}>
              {o.actions.includes('retry') && (
                <Button size="sm" icon={RotateCcw} disabled={!!held} reason={held} onClick={() => onRetry(target(o), o.title, o.kind === 'cleanup' || !!(stepOf(o) && 'when' in stepOf(o)!))}>
                  {o.kind === 'cleanup' || (o.kind === 'uncertain' && stepOf(o) && 'when' in stepOf(o)!) ? 'Retry cleanup' : 'Retry'}
                </Button>
              )}
              {o.actions.includes('run-again') && (
                <Button size="sm" disabled={!!held} reason={held} onClick={() => ask({ title: `Run “${o.title}” again?`, body: 'If the earlier attempt is still running or did part of its work, running it again can do that work twice (mount an image a second time, copy files again). Check first.', confirm: 'Run it again', run: (s) => window.lab.resolveStep(run.id, target(o), 'run-again', s) })}>
                  Run it again
                </Button>
              )}
              {o.actions.includes('treat-failed') && (
                <Button size="sm" disabled={!!held} reason={held} onClick={() => ask({ title: `Treat “${o.title}” as failed?`, body: failedMeans(stepOf(o), labelOf(o)), confirm: 'Treat as failed', run: (s) => window.lab.resolveStep(run.id, target(o), 'treated-as-failed', s) })}>
                  Treat as failed
                </Button>
              )}
              {o.actions.includes('treat-done') && (
                <Button size="sm" disabled={!!doneOff(o)} reason={doneOff(o)} onClick={() => ask({ title: `Treat “${o.title}” as done?`, body: 'Do this only when you have checked that it did its work. The steps after it then go on as if it had succeeded.', confirm: 'Treat as done', run: (s) => window.lab.resolveStep(run.id, target(o), 'treated-as-done', s) })}>
                  Treat as done
                </Button>
              )}
              {o.actions.includes('run-anyway') && (
                <Button size="sm" disabled={!!held} reason={held} onClick={() => ask({ title: `Run “${o.title}” anyway?`, body: `${o.message} If that command is still running, the cleanup may release what it is still using.`, confirm: 'Run cleanup anyway', run: (s) => window.lab.runCleanupAnyway(run.id, target(o), s) })}>
                  Run cleanup anyway
                </Button>
              )}
              {o.actions.includes('mark-handled') && (
                <Button size="sm" disabled={!!held} reason={held} onClick={() => ask({ title: `Mark “${o.title}” as handled?`, body: 'Do this when you have checked what it should have done, or done it by hand. THOR UI does not run it again; your decision is recorded with the run, and the entry leaves the open actions.', confirm: 'Mark as handled', run: (s) => window.lab.markCleanupHandled(run.id, target(o), s) })}>
                  Mark as handled
                </Button>
              )}
              {o.actions.includes('skip-item') && o.item !== undefined && (
                <Button size="sm" disabled={!!held} reason={held} onClick={() => ask({ title: `Skip the item ${labelOf(o) ?? ''}?`, body: 'Its remaining steps do not run, its cleanup runs, and the failure stays recorded with the item. The next item starts.', confirm: 'Skip the item', run: (s) => window.lab.skipItem(run.id, o.item!, s) })}>
                  Skip the item
                </Button>
              )}
              {o.actions.includes('skip-continue') && o.item !== undefined && (
                <Button
                  size="sm"
                  icon={SkipForward}
                  disabled={!!held}
                  reason={held}
                  onClick={() =>
                    ask({
                      title: `Skip ${labelOf(o) ?? 'this item'} and continue?`,
                      body: `The failure of this item stopped the run. Skipping it lets the run go on with the items the stop left out; its failure stays recorded, and it counts as skipped. Its cleanup has already run.${run.definition.cleanup.length ? ' The workflow cleanup runs again at the new end.' : ''}`,
                      confirm: 'Skip and continue',
                      run: (s) => window.lab.skipAndContinue(run.id, o.item!, s)
                    })
                  }
                >
                  Skip this item and continue
                </Button>
              )}
              {o.actions.includes('open-folder') && o.item !== undefined && (
                <Button size="sm" icon={FolderOpen} onClick={() => void window.lab.openRunFolder(run.id, o.item)}>
                  Open folder
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {decision && (
        <ConfirmDialog
          title={decision.title}
          confirmLabel={decision.confirm}
          cancelLabel="Cancel"
          tone="primary"
          onClose={() => setDecision(null)}
          onConfirm={() => {
            const d = decision
            setDecision(null)
            void act(d.run, d.confirm)
          }}
        >
          {decision.body}
        </ConfirmDialog>
      )}
    </section>
  )
}

function ChooseItems({ run, act }: { run: WorkflowRun; act: Act }) {
  const loop = loopOf(run)!
  const [chosen, setChosen] = useState<Set<number>>(() => new Set(loop.items.map((i) => i.index)))
  const toggle = (i: number) => setChosen((s) => {
    const n = new Set(s)
    if (n.has(i)) n.delete(i)
    else n.add(i)
    return n
  })
  return (
    <section className="wf-choose" aria-labelledby="wf-choose">
      <h2 className="h2" id="wf-choose">
        Choose the items to process
      </h2>
      <p className="meta">{plural(loop.items.length, 'item')} found. Untick what should not be processed; the choice is recorded with the run.</p>
      <div className="wf-choose__tools">
        <button type="button" className="linkbtn" onClick={() => setChosen(new Set(loop.items.map((i) => i.index)))}>
          Select all
        </button>
        <button type="button" className="linkbtn" onClick={() => setChosen(new Set())}>
          Select none
        </button>
      </div>
      <ul className="wf-choose__list">
        {loop.items.map((i) => (
          <li key={i.index}>
            <label className="check">
              <input type="checkbox" checked={chosen.has(i.index)} onChange={() => toggle(i.index)} />
              <span className="mono">{i.label}</span>
            </label>
          </li>
        ))}
      </ul>
      <Button variant="primary" disabled={chosen.size === 0} onClick={() => void act((s) => window.lab.chooseItems(run.id, [...chosen], s), `Process ${plural(chosen.size, 'item')}`)}>
        Process {plural(chosen.size, 'item')}
      </Button>
    </section>
  )
}

/**
 * The secrets of a run, entered again after THOR UI was closed. What is typed lives in this dialog only: Cancel drops it (audit L-75: it was
 * kept and shown again), and Enter submits.
 */
function SecretsDialog({ def, names, confirm, onSubmit, onClose }: { def: WorkflowDefinition; names: string[]; confirm: string; onSubmit: (values: Record<string, string>) => void; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({})
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    first.current?.focus()
    return () => opener?.focus?.()
  }, [])
  const complete = names.every((n) => (values[n] ?? '').length >= 4)
  return (
    <>
      <div className="scrim scrim--dialog" onClick={onClose} />
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-secrets-title"
        onSubmit={(e) => {
          e.preventDefault()
          if (complete) onSubmit(values)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            onClose()
          }
          if (e.key === 'Tab') {
            const f = e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')
            const firstEl = f[0]
            const last = f[f.length - 1]
            if (e.shiftKey && document.activeElement === firstEl) {
              e.preventDefault()
              last.focus()
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault()
              firstEl.focus()
            }
          }
        }}
      >
        <h2 className="dialog__title" id="wf-secrets-title">
          Enter the secrets again
        </h2>
        <p className="muted">THOR UI does not keep secrets after it closes. Enter the same values as at the start; they are used for this run only and never saved. Each has at least 4 characters.</p>
        {names.map((n, i) => {
          const p = def.parameters.find((x) => x.name === n)
          return (
            <label key={n} className="field">
              <span className="field__label">{p?.label || n}</span>
              <input ref={i === 0 ? first : undefined} className="input" type="password" autoComplete="off" value={values[n] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [n]: e.target.value }))} />
            </label>
          )
        })}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn--primary" disabled={!complete}>
            {confirm}
          </button>
        </div>
      </form>
    </>
  )
}

type ItemFilter = 'all' | 'active' | 'attention' | 'completed' | 'failed' | 'skipped' | 'cancelled' | 'pending'

export function WorkflowRunPage({ id, item }: { id: string; item?: number }) {
  const { view, error, loaded, reload } = useWorkflowRun(id)
  const { runs, settings } = useLab()
  const [message, setMessage] = useState<string>()
  const [confirmStop, setConfirmStop] = useState(false)
  const [ending, setEnding] = useState<{ target: ExecTarget; title: string } | null>(null)
  const [continuing, setContinuing] = useState(false)
  const [retry, setRetry] = useState<{ target: ExecTarget; title: string; cleanup: boolean; plan?: RetryPlan } | null>(null)
  const [secretsNeeded, setSecretsNeeded] = useState<{ names: string[]; confirm: string; then: (s: Record<string, string>) => Promise<ActResult> } | null>(null)
  const [note, setNote] = useState<string>()
  const [startAgain, setStartAgain] = useState<WorkflowDefinition | null>(null)
  const [filter, setFilter] = useState<ItemFilter>('all')
  const [openItem, setOpenItem] = useState<number | undefined>(item)
  const now = useNow(!!view && isRunActive(view.run.status))

  const [busy, setBusy] = useState(false)
  const settle = (r: ActResult, confirm: string, again: (s?: Record<string, string>) => Promise<ActResult>) => {
    if (r && !r.ok && r.needSecrets?.length) setSecretsNeeded({ names: r.needSecrets, confirm, then: again })
    else if (r && !r.ok) setMessage(r.error ?? 'That did not work.')
    else if (r && r.notes?.length) setNote(`Not retried: ${r.notes.join(' ')}`)
  }
  const act: Act = async (work, confirm = 'Go on') => {
    if (busy) return
    setMessage(undefined)
    setNote(undefined)
    setBusy(true)
    try {
      settle(await work(), confirm, work)
      await reload()
    } finally {
      setBusy(false)
    }
  }

  // A link to an item (from a notification, the open actions, the scans of a run) opens it and brings it into view (audit L-60).
  const shownOnce = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (item === undefined || !view || shownOnce.current === item) return
    shownOnce.current = item
    setOpenItem(item)
    setFilter('all')
    requestAnimationFrame(() => document.getElementById(`wf-item-${item}`)?.scrollIntoView({ block: 'start' }))
  }, [item, view])

  const steps = useMemo(() => (view ? new Map(placedSteps(view.run.definition).map((p) => [p.step.id, p.step])) : new Map()), [view])
  if (!loaded) return null
  if (!view) return <div className="page"><EmptyState icon={CircleAlert} title="This run is not available" actions={<a className="btn" href={hrefFor({ name: 'workflows' })}>Back to workflows</a>}>{error ?? 'It may have been in a results folder that is no longer set.'}</EmptyState></div>

  const run = view.run
  const def = run.definition
  const loop = loopOf(run)
  const loopNode = def.steps.find((n) => n.kind === 'for-each')
  const counts = itemCounts(run)
  const warned = runWarnings(run)
  const scanCount = scanIdsOf(run).length
  const elapsed = (run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.createdAt)
  const cleanupOnly = onlyCleanupLeft(run)
  const cleanupRunning = [...run.cleanup, ...(loop?.items ?? []).flatMap((i) => i.cleanup)].some((e) => e.status === 'running')
  /** End this command, for a cleanup step that runs. */
  const endOf = (stepId: string, title: string, i?: ItemRun) => () => setEnding({ target: { stepId, ...(i ? { item: i.index } : {}) }, title: i ? `${title} (${i.label})` : title })
  const pendingNote =
    run.status === 'pausing'
      ? `Pausing: ${counts?.active ? `waiting for ${plural(counts.active, 'active item')} to finish, including cleanup` : 'after the current step'}. No new item starts.`
      : run.status === 'stopping'
        ? `Stopping: commands are being ended and scans cancelled; cleanup runs once they have.${cleanupRunning ? ' A cleanup command that does not end can be ended in its step with End this command.' : ''}`
        : run.status === 'stopped' && run.control.stop?.reason !== 'policy'
          ? `${run.control.stop?.reason === 'app-quit' ? 'Stopped when THOR UI was closed.' : 'You stopped this run.'} Its steps are not run again: start the workflow again to process the items.`
          : undefined
  const loopIdx = def.steps.findIndex((n) => n.kind === 'for-each')
  const topBefore = def.steps.map((n, i) => ({ n, e: run.nodes[i], i })).filter(({ n, i }) => n.kind !== 'for-each' && (loopIdx < 0 || i < loopIdx))
  const topAfter = def.steps.map((n, i) => ({ n, e: run.nodes[i], i })).filter(({ n, i }) => n.kind !== 'for-each' && loopIdx >= 0 && i > loopIdx)
  const shown = (loop?.items ?? []).filter((i) =>
    filter === 'all' ? true : filter === 'active' ? ['active', 'cleaning-up'].includes(i.status) : filter === 'pending' ? i.status === 'pending' || i.status === 'not-run' : i.status === filter
  )
  /** What to say beside an item: the step it is on, or where it stopped. */
  const currentStep = (i: ItemRun) => {
    const e = [...i.steps, ...i.cleanup].find((x) => ['running', 'waiting', 'retry-wait'].includes(x.status))
    if (e) {
      const title = steps.get(e.stepId)?.title ?? 'A step'
      if (e.status === 'retry-wait') return `${title} · waits to try again`
      if (e.status === 'waiting') return `${title} · waits to start`
      // A scan of an active item may still be queued behind the limit of scans at a time.
      const scanId = e.attempts[e.attempts.length - 1]?.scan?.id
      const scan = scanId ? runs.find((r) => r.config.id === scanId) : undefined
      if (scan?.state === 'Queued') return `${title} · queued until a scan slot is free (${plural(settings.maxConcurrent, 'scan')} at a time in Settings)`
      if (scan?.config.threads !== undefined) return `${title} · ${plural(scan.config.threads, 'thread')}`
      return title
    }
    if (['failed', 'skipped', 'attention', 'cancelled'].includes(i.status)) {
      const at = i.steps.find((x) => ['failed', 'blocked', 'uncertain', 'cancelled'].includes(x.status))
      if (at) return `${at.status === 'uncertain' ? 'Outcome unknown' : i.status === 'cancelled' ? 'Stopped at' : 'Failed at'}: ${steps.get(at.stepId)?.title ?? 'a step'}`
    }
    if (i.cleanup.some((x) => x.status === 'failed' || x.status === 'blocked')) return 'Cleanup is outstanding'
    if (i.steps.some((x) => x.status === 'uncertain')) return `Outcome unknown: ${steps.get(i.steps.find((x) => x.status === 'uncertain')!.stepId)?.title ?? 'a step'}`
  }

  /** What an item's scans found, in short (audit M-40: the item said only "Completed"). */
  const findingsOf = (i: ItemRun) => {
    const found = i.steps.map((e) => e.attempts.at(-1)?.scan).filter((x): x is NonNullable<typeof x> => !!x)
    if (!found.length) return undefined
    const sum = found
      .map((x) => runs.find((r) => r.config.id === x.id)?.counts ?? x.counts)
      .reduce((a, c) => ({ Alert: a.Alert + c.Alert, Warning: a.Warning + c.Warning, Notice: a.Notice + c.Notice }), { Alert: 0, Warning: 0, Notice: 0 })
    return `${plural(sum.Alert, 'alert')} · ${plural(sum.Warning, 'warning')} · ${plural(sum.Notice, 'notice')}`
  }

  const resume = () => act((s) => window.lab.resumeWorkflowRun(run.id, s), 'Continue the run')

  /** The saved workflow again, with the values of this run filled in (audit L-56). */
  const openStartAgain = async () => {
    const saved = await window.lab.workflow(def.id)
    if (!saved) return setMessage(`“${def.name}” is no longer saved, so it cannot be started again from here.`)
    setStartAgain(saved)
  }

  const openRetry = async (target: ExecTarget, title: string, cleanup: boolean) => {
    const plan = await window.lab.retryPlan(run.id, target)
    setRetry({ target, title, cleanup, plan })
  }

  return (
    <div className="page wfrun">
      <nav className="crumbs" aria-label="Breadcrumb">
        <a href={hrefFor({ name: 'workflows' })}>Workflows</a>
        <Ic as={ChevronRight} size={14} />
        <a href={hrefFor({ name: 'workflow', id: def.id })}>{def.name}</a>
        <Ic as={ChevronRight} size={14} />
        <span aria-current="page">Run {formatShortDateTime(run.createdAt)}</span>
      </nav>
      <div className="runhead__title">
        <h1 className="h1">{def.name}</h1>
        <RunStatusBadge status={run.status} choosing={loop?.status === 'choosing'} cleanup={view.outstanding.filter((o) => o.cleanup).length} />
        <div className="runhead__actions">
          {/* Not on a run that has ended, nor while only its cleanup is left: cleanup is not paused or stopped by these (audit L-57). */}
          {!run.endedAt && !cleanupOnly && (run.status === 'running' || run.status === 'needs-attention') && !run.control.pause && (
            <Button icon={CirclePause} onClick={() => void act(() => window.lab.pauseWorkflowRun(run.id))}>
              Pause
            </Button>
          )}
          {!run.endedAt && (run.status === 'paused' || run.status === 'pausing' || run.status === 'interrupted' || (run.status === 'needs-attention' && run.control.pause?.reason === 'user')) && (
            <Button
              variant="primary"
              icon={CirclePlay}
              onClick={() => (run.status === 'interrupted' ? setContinuing(true) : void resume())}
            >
              {run.status === 'interrupted' ? 'Continue' : run.status === 'pausing' ? 'Keep running' : 'Resume'}
            </Button>
          )}
          {!run.endedAt && !cleanupOnly && run.status !== 'stopping' && (
            <Button variant="dangerOutline" icon={OctagonX} onClick={() => setConfirmStop(true)}>
              Stop
            </Button>
          )}
          {run.endedAt && (
            <Button icon={Play} onClick={() => void openStartAgain()}>
              Start again
            </Button>
          )}
          <Button variant="ghost" icon={FolderOpen} onClick={() => void window.lab.openRunFolder(run.id)}>
            Run folder
          </Button>
        </div>
      </div>
      <div className="runmeta">
        <span className="runmeta__item">Started {formatShortDateTime(run.createdAt)}</span>
        <span className="runmeta__item num">{run.endedAt ? 'Took' : 'Elapsed'} {formatDuration(elapsed)}</span>
        {counts && (
          <span className="runmeta__item">
            {counts.completed} of {plural(counts.total, 'item')} completed
            {counts.failed ? ` · ${counts.failed} failed` : ''}
            {counts.skipped ? ` · ${counts.skipped} skipped` : ''}
            {counts.cancelled ? ` · ${counts.cancelled} stopped` : ''}
            {counts.active ? ` · ${counts.active} active` : ''}
            {counts.notRun ? ` · ${counts.notRun} not run` : ''}
          </span>
        )}
        {warned.items + warned.steps > 0 && (
          <span className="runmeta__item status--warn">
            {[warned.items ? plural(warned.items, 'item') : '', warned.steps ? plural(warned.steps, 'step that runs once', 'steps that run once') : ''].filter(Boolean).join(' and ')} with warnings (incomplete coverage, scan issues, places not searched)
          </span>
        )}
        {scanCount > 0 && (
          <a className="runmeta__item runmeta__link wf-scanslink" href={hrefFor({ name: 'scans', workflowRun: run.id })}>
            <Ic as={Radar} size={14} />
            {plural(scanCount, 'scan')} of this run
          </a>
        )}
        <span className="runmeta__item mono">{run.id}</span>
      </div>
      {pendingNote && <p className="notice-line" role="status">{pendingNote}</p>}
      {message && <Banner tone="error">{message}</Banner>}
      {note && <Banner tone="warning">{note}</Banner>}
      {view.saveError && <Banner tone="error" title="The run could not be saved">{view.saveError}</Banner>}

      {loop?.status === 'choosing' && <ChooseItems run={run} act={act} />}
      <OutstandingPanel run={run} items={view.outstanding.filter((o) => o.kind !== 'choose-items')} act={act} busy={busy} missingSecrets={view.missingSecrets} onRetry={(t, title, cleanup) => void openRetry(t, title, cleanup)} />

      {topBefore.length > 0 && (
        <section className="wf-run-section" aria-labelledby="run-before">
          <h2 className="h2" id="run-before">
            {loop ? 'Before the items' : 'Steps'}
          </h2>
          <ol className="wf-execs">
            {topBefore.map(({ n, e }) => !isLoopExec(e) && <StepBlock key={n.id} run={run} exec={e} step={n as Step} marker="Once" live={view.liveOutput} />)}
          </ol>
        </section>
      )}

      {loopNode && loop && (
        <section className="wf-run-section" aria-labelledby="run-items">
          <div className="wf-section__head">
            <h2 className="h2" id="run-items">
              Items
            </h2>
            {loop.items.length > 0 && (
              <FilterChips
                label="Filter items by state"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'all' as const, label: 'All', count: loop.items.length },
                  { value: 'active' as const, label: 'Active', count: counts?.active ?? 0 },
                  { value: 'attention' as const, label: 'Needs attention', count: counts?.attention ?? 0 },
                  { value: 'completed' as const, label: 'Completed', count: counts?.completed ?? 0 },
                  { value: 'failed' as const, label: 'Failed', count: counts?.failed ?? 0 },
                  { value: 'skipped' as const, label: 'Skipped', count: counts?.skipped ?? 0 },
                  { value: 'cancelled' as const, label: 'Stopped', count: counts?.cancelled ?? 0 },
                  { value: 'pending' as const, label: 'Pending or not run', count: (counts?.pending ?? 0) + (counts?.notRun ?? 0) }
                ].filter((o) => o.count > 0 || o.value === 'all' || o.value === filter)}
              />
            )}
          </div>
          {loop.status === 'pending' && <p className="meta">The items come from {collectionName(def, loopNode.collection)} once the steps before have run.</p>}
          {loop.status === 'done' && loop.items.length === 0 && !loop.reason && <p className="status--warn">No items: {collectionName(def, loopNode.collection)} gave an empty list. Nothing was processed or scanned.</p>}
          {loop.reason && <p className={loop.status === 'failed' ? 'status--err' : 'meta'}>{loop.reason}</p>}
          <ul className="wf-items">
            {shown.map((i) => {
              const isOpen = openItem === i.index
              const cur = currentStep(i)
              return (
                <li key={i.index} id={`wf-item-${i.index}`} className="wf-item" data-open={isOpen || undefined}>
                  <button type="button" className="wf-item__head" aria-expanded={isOpen} onClick={() => setOpenItem(isOpen ? undefined : i.index)}>
                    <Ic as={isOpen ? ChevronDown : ChevronRight} size={16} />
                    <span className="wf-item__n num">{i.index + 1}</span>
                    {/* Cut in the middle, where labels that share a beginning still differ (audit L-60). */}
                    <span className="wf-item__label">
                      <PathText value={i.label} maxChars={64} />
                    </span>
                    <Badge map={ITEM_STATUS} value={i.status} />
                    {itemWarnings(i).length > 0 && (
                      <span className="badge badge--warning" title={itemWarnings(i).join('\n')}>
                        {itemWarnings(i).some((w) => /coverage/i.test(w)) ? 'Incomplete coverage' : itemWarnings(i).length === 1 ? 'Warning' : `${itemWarnings(i).length} warnings`}
                      </span>
                    )}
                    {findingsOf(i) && <span className="meta num">{findingsOf(i)}</span>}
                    {cur && <span className="meta">{cur}</span>}
                    {i.round > 1 && <span className="meta">{i.round === 2 ? 'Retried once' : `Retried ${i.round - 1} times`}</span>}
                  </button>
                  {isOpen && (
                    <div className="wf-item__body">
                      <ol className="wf-execs">
                        {i.steps.map((e, n) => (
                          <StepBlock key={e.stepId} run={run} exec={e} step={loopNode.steps[n]} item={i} marker="Each item" live={view.liveOutput} />
                        ))}
                        {i.cleanup.map((e, n) => (
                          <StepBlock key={e.stepId} run={run} exec={e} step={loopNode.cleanup[n]} item={i} marker="Item cleanup" onEnd={endOf(e.stepId, loopNode.cleanup[n].title, i)} live={view.liveOutput} />
                        ))}
                      </ol>
                      {i.history.length > 0 && (
                        <details className="wf-details">
                          <summary>Steps before the retry ({i.history.length})</summary>
                          {i.history.map((h) => (
                            <div key={h.round}>
                              <h3 className="h3">{h.round === 1 ? 'First run' : `Retry ${h.round - 1}`}</h3>
                              <ol className="wf-execs">
                                {h.steps.map((e, n) => (
                                  <StepBlock key={e.stepId} run={run} exec={e} step={loopNode.steps[n]} item={i} marker="Each item" />
                                ))}
                                {h.cleanup.map((e, n) => (
                                  <StepBlock key={e.stepId} run={run} exec={e} step={loopNode.cleanup[n]} item={i} marker="Item cleanup" />
                                ))}
                              </ol>
                            </div>
                          ))}
                        </details>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {topAfter.length > 0 && (
        <section className="wf-run-section" aria-labelledby="run-after">
          <h2 className="h2" id="run-after">
            After the items
          </h2>
          <ol className="wf-execs">
            {topAfter.map(({ n, e }) => !isLoopExec(e) && <StepBlock key={n.id} run={run} exec={e} step={n as Step} marker="Once" live={view.liveOutput} />)}
          </ol>
        </section>
      )}

      {def.cleanup.length > 0 && (
        <section className="wf-run-section" aria-labelledby="run-cleanup">
          <h2 className="h2" id="run-cleanup">
            Workflow cleanup
          </h2>
          <ol className="wf-execs">
            {run.cleanup.map((e, n) => (
              <StepBlock key={e.stepId} run={run} exec={e} step={def.cleanup[n]} marker="Cleanup" onEnd={endOf(e.stepId, def.cleanup[n].title)} live={view.liveOutput} />
            ))}
          </ol>
        </section>
      )}

      <details className="wf-details wf-run-section">
        <summary>Definition and parameters used</summary>
        <p className="meta">The run keeps the workflow as it was started. Editing the workflow does not change it.</p>
        <dl className="kv wf-kv">
          {def.parameters.map((p) => {
            const v = run.params[p.name]
            return (
              <div key={p.name} className="wf-kv__pair">
                <dt>{p.label || p.name}</dt>
                <dd className="mono">{v === undefined ? '–' : typeof v === 'object' && !Array.isArray(v) ? 'Secret, not kept' : Array.isArray(v) ? v.map((x) => (Array.isArray(x) ? x.join(' · ') : x)).join('; ') : v}</dd>
              </div>
            )
          })}
        </dl>
        <a href={hrefFor({ name: 'workflow', id: def.id })} className="wf-link">
          Open the saved workflow <Ic as={ExternalLink} size={12} />
        </a>
        {run.actions.length > 0 && (
          <>
            <h3 className="h3">What was done during the run</h3>
            <ul className="wf-actions-log">
              {run.actions.map((a, n) => (
                <li key={n} className="meta">
                  {formatShortDateTime(a.at)}: {a.action}
                  {a.target ? ` (${a.target})` : ''}
                </li>
              ))}
            </ul>
          </>
        )}
      </details>

      {confirmStop && (
        <ConfirmDialog
          title={`Stop the run of “${def.name}”?`}
          confirmLabel="Stop the run"
          cancelLabel="Keep it running"
          onClose={() => setConfirmStop(false)}
          onConfirm={() => {
            setConfirmStop(false)
            void act(() => window.lab.stopWorkflowRun(run.id))
          }}
        >
          {run.status === 'interrupted'
            ? 'No new item starts and queued work is dropped. Commands that were running before THOR UI closed cannot be ended from here: the cleanup steps that depend on them wait until you have checked them. The other cleanup steps that apply run. Nothing is undone beyond what those steps do.'
            : 'No new item starts. Running commands are ended and running scans are cancelled (what they found so far is kept). Then the cleanup steps that apply run. Nothing is undone beyond what those steps do.'}
        </ConfirmDialog>
      )}
      {continuing && (
        <CommandsDialog
          title={`Continue the run of “${def.name}”?`}
          def={def}
          lead={
            <p>
              The run goes on with its own copy of the workflow, as it was started: {commandsSummary(def).replace(/^It /, 'it ')} Read them first if the run is not one you started on this
              computer, such as a run in a results folder you received.
            </p>
          }
          confirmLabel="Continue"
          cancelLabel="Not now"
          onClose={() => setContinuing(false)}
          onConfirm={() => {
            setContinuing(false)
            void resume()
          }}
        />
      )}
      {ending && (
        <ConfirmDialog
          title={`End “${ending.title}”?`}
          confirmLabel="End the command"
          cancelLabel="Let it run"
          onClose={() => setEnding(null)}
          onConfirm={() => {
            const t = ending.target
            setEnding(null)
            void act(() => window.lab.endWorkflowCommand(run.id, t))
          }}
        >
          The command and everything it started are ended. The cleanup step then counts as failed: what it should have undone may still be in place (an attached image, a connection). It stays in the open actions, with Retry cleanup and Mark as handled.
        </ConfirmDialog>
      )}
      {retry && (
        <ConfirmDialog
          title={retry.plan?.ok ? `Retry “${retry.title}”?` : `“${retry.title}” cannot be retried`}
          confirmLabel={retry.plan?.ok ? (retry.cleanup ? 'Retry cleanup' : 'Retry') : undefined}
          cancelLabel={retry.plan?.ok ? 'Cancel' : 'Close'}
          tone="primary"
          onClose={() => setRetry(null)}
          onConfirm={() => {
            const r = retry
            setRetry(null)
            if (!r.plan?.ok) return
            void act((s) => window.lab.retryStep(run.id, r.target, s), r.cleanup ? 'Retry cleanup' : 'Retry')
          }}
        >
          {retry.plan?.ok ? (
            <>
              <p>{retry.plan.mode === 'from' ? 'Steps it uses values of have to run again too. These steps run, in this order:' : 'Only this step runs again:'}</p>
              <ol className="wf-plan">
                {retry.plan.steps.map((s) => (
                  <li key={s.stepId}>
                    <strong>{s.title}</strong> <span className="meta">{s.reason}</span>
                  </li>
                ))}
              </ol>
              {retry.plan.notes?.map((n) => (
                <p key={n}>{n}</p>
              ))}
              {retry.plan.steps.some((s) => steps.get(s.stepId)?.kind === 'thor-scan') && <p className="meta">A THOR scan step that runs again starts a new scan; earlier scans keep their state.</p>}
            </>
          ) : (
            retry.plan?.reason
          )}
        </ConfirmDialog>
      )}
      {secretsNeeded && (
        <SecretsDialog
          def={def}
          names={secretsNeeded.names}
          confirm={secretsNeeded.confirm}
          onClose={() => setSecretsNeeded(null)}
          onSubmit={(values) => {
            const s = secretsNeeded
            setSecretsNeeded(null)
            void act(() => s.then(values), s.confirm)
          }}
        />
      )}
      {startAgain && (
        <StartDialog
          definition={startAgain}
          prefill={{ createdAt: run.createdAt, params: run.params }}
          onClose={() => setStartAgain(null)}
          onStarted={(rid) => {
            setStartAgain(null)
            navigate({ name: 'workflow-run', id: rid })
          }}
        />
      )}
    </div>
  )
}
