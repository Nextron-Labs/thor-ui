import { ChevronDown, ChevronRight, CircleAlert, CirclePause, CirclePlay, ExternalLink, FileText, FolderOpen, OctagonX, Radar, RotateCcw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { formatDuration, formatShortDateTime, plural } from '../../shared/format'
import { itemCounts, loopOf, scanIdsOf, type Outstanding } from '../../shared/workflow/status'
import { placedSteps, STEP_TYPES } from '../../shared/workflow/steps'
import { isLoopExec, type Attempt, type CleanupStep, type ExecTarget, type ItemRun, type RetryPlan, type Step, type StepExec, type WorkflowRun } from '../../shared/workflow/types'
import { useNow } from '../lib/hooks'
import { hrefFor } from '../lib/router'
import { useLab } from '../lib/store'
import { EXEC_STATUS, isRunActive, ITEM_STATUS, useWorkflowRun } from '../lib/workflows'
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

type Act = (work: () => Promise<{ ok: boolean; error?: string; needSecrets?: string[] } | void>) => Promise<void>

function Badge({ map, value }: { map: Record<string, { label: string; tone: string; icon: typeof CircleAlert; spin?: boolean }>; value: string }) {
  const s = map[value]
  return (
    <span className={`badge ${s.tone ? `badge--${s.tone}` : ''}`}>
      <Ic as={s.icon} size={14} className={s.spin ? 'spinner' : ''} />
      {s.label}
    </span>
  )
}

function AttemptView({ runId, attempt, step }: { runId: string; attempt: Attempt; step: Step | CleanupStep }) {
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
          {attempt.outcome && ` · ${attempt.outcome.replace('-', ' ')}`}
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
      {(attempt.outputTail || attempt.logFile) && (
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

function StepBlock({ run, exec, step, item, marker }: { run: WorkflowRun; exec: StepExec; step: Step | CleanupStep; item?: ItemRun; marker: string }) {
  const [open, setOpen] = useState(exec.status !== 'succeeded' && exec.status !== 'pending' && exec.status !== 'not-needed' && exec.status !== 'skipped')
  const last = exec.attempts[exec.attempts.length - 1]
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
        <Badge map={EXEC_STATUS} value={exec.status} />
        {exec.attempts.length > 1 && <span className="meta">{exec.attempts.length} attempts</span>}
        {last?.durationMs !== undefined && <span className="meta num">{formatDuration(last.durationMs)}</span>}
      </button>
      {exec.reason && <p className={`wf-exec__reason ${exec.status === 'failed' || exec.status === 'blocked' ? 'status--err' : exec.status === 'uncertain' ? 'status--warn' : 'meta'}`}>{exec.reason}</p>}
      {exec.effect && <p className="meta wf-exec__reason">{exec.effect.state === 'undone' ? 'Its effect was undone by a cleanup step.' : 'Its cleanup failed, so its state is not known.'}</p>}
      {open && exec.attempts.length > 0 && (
        <div className="wf-exec__attempts">
          {[...exec.attempts].reverse().map((a) => (
            <AttemptView key={a.n} runId={run.id} attempt={a} step={step} />
          ))}
        </div>
      )}
      {open && exec.attempts.length === 0 && item && <p className="meta wf-exec__reason">Not started.</p>}
    </li>
  )
}

type Decision = { title: string; body: string; confirm: string; run: () => Promise<{ ok: boolean; error?: string; needSecrets?: string[] } | void> }

function OutstandingPanel({ run, items, act, onRetry }: { run: WorkflowRun; items: Outstanding[]; act: Act; onRetry: (t: ExecTarget, title: string) => void }) {
  const [decision, setDecision] = useState<Decision | null>(null)
  if (!items.length) return null
  const target = (o: Outstanding): ExecTarget => ({ stepId: o.stepId!, ...(o.item !== undefined ? { item: o.item } : {}) })
  const ask = (d: Decision) => setDecision(d)
  return (
    <section className="wf-outstanding" aria-labelledby="wf-out">
      <h2 className="h2" id="wf-out">
        Open actions
      </h2>
      <ul>
        {items.map((o) => (
          <li key={o.key} className={`wf-out wf-out--${o.kind}`}>
            <Ic as={CircleAlert} size={16} className={o.kind === 'failed-step' || o.kind === 'cleanup' ? 'status--err' : 'status--warn'} />
            <div className="wf-out__body">
              <div className="wf-out__title">{o.title}</div>
              <div className="meta">{o.message}</div>
            </div>
            <div className="wf-out__actions">
              {o.actions.includes('retry') && (
                <Button size="sm" icon={RotateCcw} onClick={() => onRetry(target(o), o.title)}>
                  {o.kind === 'cleanup' ? 'Retry cleanup' : 'Retry'}
                </Button>
              )}
              {o.actions.includes('run-again') && (
                <Button size="sm" onClick={() => ask({ title: `Run “${o.title}” again?`, body: 'If the earlier attempt is still running or did part of its work, running it again can do that work twice (mount an image a second time, copy files again). Check first.', confirm: 'Run it again', run: () => window.lab.resolveStep(run.id, target(o), 'run-again') })}>
                  Run it again
                </Button>
              )}
              {o.actions.includes('treat-failed') && (
                <Button size="sm" onClick={() => ask({ title: `Treat “${o.title}” as failed?`, body: 'Its failure setting then applies: the workflow stops, the item is skipped (its cleanup runs), or it waits for you.', confirm: 'Treat as failed', run: () => window.lab.resolveStep(run.id, target(o), 'treated-as-failed') })}>
                  Treat as failed
                </Button>
              )}
              {o.actions.includes('treat-done') && (
                <Button size="sm" onClick={() => ask({ title: `Treat “${o.title}” as done?`, body: 'Do this only when you have checked that it did its work. The steps after it then go on as if it had succeeded.', confirm: 'Treat as done', run: () => window.lab.resolveStep(run.id, target(o), 'treated-as-done') })}>
                  Treat as done
                </Button>
              )}
              {o.actions.includes('run-anyway') && (
                <Button size="sm" onClick={() => ask({ title: `Run “${o.title}” now?`, body: `${o.message} If that command is still running, the cleanup may release what it is still using.`, confirm: 'Run cleanup now', run: () => window.lab.runCleanupAnyway(run.id, target(o)) })}>
                  Run cleanup anyway
                </Button>
              )}
              {o.actions.includes('skip-item') && o.item !== undefined && (
                <Button size="sm" onClick={() => ask({ title: `Skip the item ${o.title.replace(/^.*\(|\)$/g, '')}?`, body: 'Its remaining steps do not run, its cleanup runs, and the failure stays recorded with the item. The next item starts.', confirm: 'Skip the item', run: () => window.lab.skipItem(run.id, o.item!) })}>
                  Skip the item
                </Button>
              )}
              {o.actions.includes('open-folder') && o.item !== undefined && (
                <Button size="sm" icon={FolderOpen} onClick={() => void window.lab.openRunFolder(run.id, `items/${String(o.item! + 1).padStart(4, '0')}/work`)}>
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
            void act(d.run)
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
      <Button variant="primary" disabled={chosen.size === 0} onClick={() => void act(() => window.lab.chooseItems(run.id, [...chosen]))}>
        Process {plural(chosen.size, 'item')}
      </Button>
    </section>
  )
}

type ItemFilter = 'all' | 'active' | 'attention' | 'completed' | 'failed' | 'skipped' | 'cancelled' | 'pending'

export function WorkflowRunPage({ id, item }: { id: string; item?: number }) {
  const { view, error, loaded, reload } = useWorkflowRun(id)
  const [message, setMessage] = useState<string>()
  const [confirmStop, setConfirmStop] = useState(false)
  const [retry, setRetry] = useState<{ target: ExecTarget; title: string; plan?: RetryPlan } | null>(null)
  const [secretsNeeded, setSecretsNeeded] = useState<{ names: string[]; then: (s: Record<string, string>) => Promise<unknown> } | null>(null)
  const [secretValues, setSecretValues] = useState<Record<string, string>>({})
  const [filter, setFilter] = useState<ItemFilter>('all')
  const [openItem, setOpenItem] = useState<number | undefined>(item)
  const now = useNow(!!view && isRunActive(view.run.status))

  const act: Act = async (work) => {
    setMessage(undefined)
    const r = await work()
    if (r && !r.ok) {
      if (r.needSecrets?.length) setSecretsNeeded({ names: r.needSecrets, then: async () => undefined })
      else setMessage(r.error ?? 'That did not work.')
    }
    void reload()
  }

  const steps = useMemo(() => (view ? new Map(placedSteps(view.run.definition).map((p) => [p.step.id, p.step])) : new Map()), [view])
  if (!loaded) return null
  if (!view) return <div className="page"><EmptyState icon={CircleAlert} title="This run is not available" actions={<a className="btn" href={hrefFor({ name: 'workflows' })}>Back to workflows</a>}>{error ?? 'It may have been in a results folder that is no longer set.'}</EmptyState></div>

  const run = view.run
  const def = run.definition
  const loop = loopOf(run)
  const loopNode = def.steps.find((n) => n.kind === 'for-each')
  const counts = itemCounts(run)
  const scanCount = scanIdsOf(run).length
  const active = isRunActive(run.status)
  const ended = !!run.endedAt && !active
  const elapsed = (run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.createdAt)
  const pendingNote =
    run.status === 'pausing'
      ? `Pausing: ${counts?.active ? `waiting for ${plural(counts.active, 'active item')} to finish, including cleanup` : 'after the current step'}. No new item starts.`
      : run.status === 'stopping'
        ? 'Stopping: commands are being ended and scans cancelled; cleanup runs once they have.'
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
    if (e) return steps.get(e.stepId)?.title
    if (['failed', 'skipped', 'attention', 'cancelled'].includes(i.status)) {
      const at = i.steps.find((x) => ['failed', 'blocked', 'uncertain', 'cancelled'].includes(x.status))
      if (at) return `${i.status === 'cancelled' ? 'Stopped at' : 'Failed at'}: ${steps.get(at.stepId)?.title ?? 'a step'}`
    }
    if (i.cleanup.some((x) => x.status === 'failed' || x.status === 'blocked')) return 'Cleanup is outstanding'
  }

  const openRetry = async (target: ExecTarget, title: string) => {
    const plan = await window.lab.retryPlan(run.id, target)
    setRetry({ target, title, plan })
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
        <RunStatusBadge status={run.status} />
        <div className="runhead__actions">
          {(run.status === 'running' || run.status === 'needs-attention') && !run.control.pause && (
            <Button icon={CirclePause} onClick={() => void act(() => window.lab.pauseWorkflowRun(run.id))}>
              Pause
            </Button>
          )}
          {(run.status === 'paused' || run.status === 'pausing' || run.status === 'interrupted' || (run.status === 'needs-attention' && run.control.pause?.reason === 'user')) && (
            <Button
              variant="primary"
              icon={CirclePlay}
              onClick={async () => {
                const r = await window.lab.resumeWorkflowRun(run.id)
                if (!r.ok && r.needSecrets?.length) setSecretsNeeded({ names: r.needSecrets, then: (s) => window.lab.resumeWorkflowRun(run.id, s) })
                else if (!r.ok) setMessage(r.error)
                void reload()
              }}
            >
              {run.status === 'interrupted' ? 'Continue' : run.status === 'pausing' ? 'Keep running' : 'Resume'}
            </Button>
          )}
          {!ended && run.status !== 'stopping' && (
            <Button variant="dangerOutline" icon={OctagonX} onClick={() => setConfirmStop(true)}>
              Stop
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
            {counts.active ? ` · ${counts.active} active` : ''}
            {counts.notRun ? ` · ${counts.notRun} not run` : ''}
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
      {view.saveError && <Banner tone="error" title="The run could not be saved">{view.saveError}</Banner>}

      {loop?.status === 'choosing' && <ChooseItems run={run} act={act} />}
      <OutstandingPanel run={run} items={view.outstanding.filter((o) => o.kind !== 'choose-items')} act={act} onRetry={(t, title) => void openRetry(t, title)} />

      {topBefore.length > 0 && (
        <section className="wf-run-section" aria-labelledby="run-before">
          <h2 className="h2" id="run-before">
            {loop ? 'Before the items' : 'Steps'}
          </h2>
          <ol className="wf-execs">
            {topBefore.map(({ n, e }) => !isLoopExec(e) && <StepBlock key={n.id} run={run} exec={e} step={n as Step} marker="Once" />)}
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
                  { value: 'cancelled' as const, label: 'Cancelled', count: counts?.cancelled ?? 0 },
                  { value: 'pending' as const, label: 'Pending or not run', count: (counts?.pending ?? 0) + (counts?.notRun ?? 0) }
                ].filter((o) => o.count > 0 || o.value === 'all' || o.value === filter)}
              />
            )}
          </div>
          {loop.status === 'pending' && <p className="meta">The items are taken from {loopNode.collection} when the steps before have run.</p>}
          {loop.reason && <p className={loop.status === 'failed' ? 'status--err' : 'meta'}>{loop.reason}</p>}
          <ul className="wf-items">
            {shown.map((i) => {
              const isOpen = openItem === i.index
              const cur = currentStep(i)
              return (
                <li key={i.index} className="wf-item" data-open={isOpen || undefined}>
                  <button type="button" className="wf-item__head" aria-expanded={isOpen} onClick={() => setOpenItem(isOpen ? undefined : i.index)}>
                    <Ic as={isOpen ? ChevronDown : ChevronRight} size={16} />
                    <span className="wf-item__n num">{i.index + 1}</span>
                    <span className="wf-item__label mono">{i.label}</span>
                    <Badge map={ITEM_STATUS} value={i.status} />
                    {cur && <span className="meta">{cur}</span>}
                    {i.round > 1 && <span className="meta">Round {i.round}</span>}
                  </button>
                  {isOpen && (
                    <div className="wf-item__body">
                      <ol className="wf-execs">
                        {i.steps.map((e, n) => (
                          <StepBlock key={e.stepId} run={run} exec={e} step={loopNode.steps[n]} item={i} marker="Each item" />
                        ))}
                        {i.cleanup.map((e, n) => (
                          <StepBlock key={e.stepId} run={run} exec={e} step={loopNode.cleanup[n]} item={i} marker="Item cleanup" />
                        ))}
                      </ol>
                      {i.history.length > 0 && (
                        <details className="wf-details">
                          <summary>Earlier rounds ({i.history.length})</summary>
                          {i.history.map((h) => (
                            <div key={h.round}>
                              <h3 className="h3">Round {h.round}</h3>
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
            {topAfter.map(({ n, e }) => !isLoopExec(e) && <StepBlock key={n.id} run={run} exec={e} step={n as Step} marker="Once" />)}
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
              <StepBlock key={e.stepId} run={run} exec={e} step={def.cleanup[n]} marker="Cleanup" />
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
          No new item starts. Running commands are ended and running scans are cancelled (what they found so far is kept). Then the cleanup steps that apply run. Nothing is undone beyond what those steps do.
        </ConfirmDialog>
      )}
      {retry && (
        <ConfirmDialog
          title={retry.plan?.ok ? (retry.plan.mode === 'from' ? `Retry from “${retry.plan.steps[0].title}”?` : `Retry “${retry.title}”?`) : `“${retry.title}” cannot be retried`}
          confirmLabel={retry.plan?.ok ? 'Retry' : undefined}
          cancelLabel={retry.plan?.ok ? 'Cancel' : 'Close'}
          tone="primary"
          onClose={() => setRetry(null)}
          onConfirm={() => {
            const r = retry
            setRetry(null)
            if (!r.plan?.ok) return
            void (async () => {
              const res = await window.lab.retryStep(run.id, r.target)
              if (!res.ok && res.needSecrets?.length) setSecretsNeeded({ names: res.needSecrets, then: (s) => window.lab.retryStep(run.id, r.target, s) })
              else if (!res.ok) setMessage(res.error)
              void reload()
            })()
          }}
        >
          {retry.plan?.ok ? (
            <>
              {retry.plan.mode === 'from' ? <p>Steps it needs have to run again first:</p> : <p>Only this step runs again{retry.target.item !== undefined ? ', then the rest of the item and its cleanup' : ''}.</p>}
              <ol className="wf-plan">
                {retry.plan.steps.map((s) => (
                  <li key={s.stepId}>
                    <strong>{s.title}</strong> <span className="meta">{s.reason}</span>
                  </li>
                ))}
              </ol>
              <p className="meta">A THOR scan step that runs again starts a new scan; earlier scans keep their state.</p>
            </>
          ) : (
            retry.plan?.reason
          )}
        </ConfirmDialog>
      )}
      {secretsNeeded && (
        <ConfirmDialog
          title="Enter the secrets again"
          confirmLabel="Continue"
          cancelLabel="Cancel"
          tone="primary"
          onClose={() => setSecretsNeeded(null)}
          onConfirm={() => {
            const s = secretsNeeded
            setSecretsNeeded(null)
            void s.then(secretValues).then((r) => {
              const res = r as { ok?: boolean; error?: string } | undefined
              if (res && res.ok === false) setMessage(res.error ?? 'That did not work.')
              setSecretValues({})
              void reload()
            })
          }}
        >
          <p>Secrets are not kept when THOR UI ends, and this run needs them to go on.</p>
          {secretsNeeded.names.map((n) => {
            const p = def.parameters.find((x) => x.name === n)
            return (
              <label key={n} className="field">
                <span className="field__label">{p?.label || n}</span>
                <input className="input" type="password" autoComplete="off" value={secretValues[n] ?? ''} onChange={(e) => setSecretValues((v) => ({ ...v, [n]: e.target.value }))} />
              </label>
            )
          })}
        </ConfirmDialog>
      )}
    </div>
  )
}
