import { ChevronRight, CircleAlert, CircleCheck, CircleX, Copy, Download, FileUp, Pencil, Play, Plus, Trash2, Workflow, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { formatShortDateTime, plural } from '../../shared/format'
import type { ExampleInfo } from '../../shared/workflow/examples'
import { isTerminal } from '../../shared/workflow/status'
import type { RunListEntry, WorkflowDefinition, WorkflowListEntry } from '../../shared/workflow/types'
import { errorsOf, validateDefinition } from '../../shared/workflow/validate'
import { cleanError } from '../lib/hooks'
import { hrefFor, navigate } from '../lib/router'
import { CHOOSING, RUN_STATUS, useWorkflowRuns } from '../lib/workflows'
import { BetaBadge, WORKFLOWS_BETA } from '../ui/Badges'
import { Banner } from '../ui/Banner'
import { Button, LinkButton } from '../ui/Button'
import { ConfirmDialog } from '../ui/Dialog'
import { EmptyState } from '../ui/EmptyState'
import { Ic } from '../ui/Ic'
import { StartDialog } from './workflow/StartDialog'
import { needsReview, NOT_REVIEWED, ReviewDialog } from './workflow/WorkflowCommands'

/**
 * A run that waits for its items to be chosen says so: it is a planned stop, not something that went wrong. An ended run with cleanup that
 * failed or could not run says that too: a green "Completed" read as if nothing was left behind (audit L-57).
 */
export function RunStatusBadge({ status, choosing, cleanup }: { status: RunListEntry['status']; choosing?: boolean; cleanup?: number }) {
  const look = choosing && status === 'needs-attention' ? CHOOSING : RUN_STATUS[status]
  const s = cleanup && isTerminal(status) ? { ...look, label: `${look.label}, cleanup outstanding`, ...(look.tone === 'alert' ? {} : { tone: 'warning', icon: CircleAlert }) } : look
  return (
    <span className={`badge ${s.tone ? `badge--${s.tone}` : ''}`}>
      <Ic as={s.icon} size={14} className={s.spin ? 'spinner' : ''} />
      {s.label}
    </span>
  )
}

/** "12 of 40 items completed" when the run goes through items; what can be said without one otherwise. */
export function progressText(r: RunListEntry): string {
  if (!r.items) return r.scanIds.length ? plural(r.scanIds.length, 'scan') : 'No items'
  // A run whose list was empty ends "Completed": say that it processed nothing, so it is not read as a clean result.
  if (r.endedAt && r.items.total === 0) return 'No items found, nothing scanned'
  const parts = [`${r.items.completed} of ${plural(r.items.total, 'item')} completed`]
  if (r.items.failed) parts.push(`${r.items.failed} failed`)
  if (r.items.skipped) parts.push(`${r.items.skipped} skipped`)
  // Items a stop cancelled while in progress, and scans with incomplete coverage or issues: not counted as done (audit M-40, M-41).
  if (r.items.cancelled) parts.push(`${r.items.cancelled} stopped`)
  if (r.items.active) parts.push(`${r.items.active} active`)
  if (r.warnings) parts.push(`${r.warnings} with warnings`)
  return parts.join(' · ')
}

export function WorkflowsPage() {
  const [list, setList] = useState<{ entries: WorkflowListEntry[]; problems: string[] }>()
  const [examples, setExamples] = useState<ExampleInfo[]>([])
  const [showExamples, setShowExamples] = useState(false)
  const [starting, setStarting] = useState<WorkflowDefinition | null>(null)
  const [deleting, setDeleting] = useState<WorkflowDefinition | null>(null)
  /** An imported workflow being reviewed; `start`: the start dialog follows. */
  const [reviewing, setReviewing] = useState<{ def: WorkflowDefinition; start: boolean } | null>(null)
  const [done, setDone] = useState<{ text: string; tone?: 'err' } | null>(null)
  const { runs } = useWorkflowRuns()
  const [only, setOnly] = useState<string>()

  const reload = useCallback(async () => setList(await window.lab.workflows()), [])
  useEffect(() => {
    void reload()
    void window.lab.workflowExamples().then(setExamples)
  }, [reload])
  // A run ending changes the "last run" of its workflow.
  useEffect(() => {
    void reload()
  }, [runs.length, reload])

  const act = async (work: () => Promise<string | undefined>) => {
    try {
      const text = await work()
      if (text) setDone({ text })
    } catch (e) {
      setDone({ text: cleanError(e), tone: 'err' })
    }
    void reload()
  }

  const importOne = () =>
    act(async () => {
      const r = await window.lab.importWorkflow()
      if (r.cancelled) return
      if (r.error) throw new Error(r.error)
      // What it runs is shown at once (audit M-47); it does not start before it has been reviewed.
      setReviewing({ def: r.definition!, start: false })
      return `Imported “${r.definition!.name}”. Review what it runs before it first starts.`
    })

  const exportOne = (def: WorkflowDefinition) =>
    act(async () => {
      const r = await window.lab.exportWorkflow(def.id)
      if (r.cancelled) return
      if (r.error) throw new Error(r.error)
      return `Exported “${def.name}” to ${r.path}.`
    })

  const duplicate = (def: WorkflowDefinition) =>
    act(async () => {
      const copy = await window.lab.duplicateWorkflow(def.id)
      return copy ? `Saved a copy as “${copy.name}”.` : undefined
    })

  const entries = list?.entries ?? []
  // The workflow the history was narrowed to was deleted: the select can no longer show it, so the history is not narrowed either (audit
  // L-75: rows were missing while the select read "All workflows").
  const onlyGone = !!only && !!list && !entries.some((e) => e.definition.id === only)
  useEffect(() => {
    if (onlyGone) setOnly(undefined)
  }, [onlyGone])
  const shownRuns = only && !onlyGone ? runs.filter((r) => r.workflowId === only) : runs

  return (
    <div className="page workflows">
      <div className="page-head">
        <h1 className="h1 wf-title">
          Workflows
          <BetaBadge />
        </h1>
        <Button icon={FileUp} onClick={() => void importOne()}>
          Import
        </Button>
        <Button onClick={() => setShowExamples((v) => !v)} aria-expanded={showExamples}>
          New from example
        </Button>
        <LinkButton variant="primary" icon={Plus} href={hrefFor({ name: 'workflow', id: 'new' })}>
          New workflow
        </LinkButton>
      </div>
      <p className="meta wf-beta">{WORKFLOWS_BETA}</p>
      {done && (
        <p className="notice-line" role="status">
          <Ic as={done.tone === 'err' ? CircleX : CircleCheck} size={16} className={done.tone === 'err' ? 'status--err' : 'status--ok'} />
          <span>{done.text}</span>
          <Button variant="ghost" size="sm" iconOnly icon={X} aria-label="Close this message" title="Close" onClick={() => setDone(null)} />
        </p>
      )}
      {list?.problems.map((p) => (
        <Banner key={p} tone="warning" title="A saved workflow or run could not be read">
          {p}
        </Banner>
      ))}
      {showExamples && (
        <div className="wf-examples" role="list" aria-label="Examples">
          {examples.map((e) => (
            <div key={e.key} className="wf-example" role="listitem">
              <div>
                <div className="wf-example__name">{e.name}</div>
                <div className="meta">{e.description}</div>
              </div>
              <LinkButton size="sm" href={hrefFor({ name: 'workflow', id: `example-${e.key}` })}>
                Use this example
              </LinkButton>
            </div>
          ))}
        </div>
      )}

      <section className="wf-section" aria-labelledby="wf-saved">
        <h2 className="h2" id="wf-saved">
          Saved workflows
        </h2>
        {list && entries.length === 0 ? (
          <EmptyState
            icon={Workflow}
            title="No workflows yet"
            actions={
              <>
                <Button onClick={() => setShowExamples(true)}>New from example</Button>
                <LinkButton variant="primary" icon={Plus} href={hrefFor({ name: 'workflow', id: 'new' })}>
                  New workflow
                </LinkButton>
              </>
            }
          >
            A workflow repeats the same steps for many targets: find them, prepare each with your own commands, scan it with THOR and copy the reports. Start from an example to see how.
          </EmptyState>
        ) : (
          <table className="table">
            <caption className="sr-only">Saved workflows</caption>
            <colgroup>
              <col />
              <col className="wf-col-steps" />
              <col className="wf-col-last" />
              <col className="wf-col-actions" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Workflow</th>
                <th scope="col">Steps</th>
                <th scope="col">Last run</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {entries.map(({ definition: d, lastRun: listed }) => {
                // From the runs as they are now: the list of workflows is read again only when a run starts or goes (audit L-57: the badge said
                // "Running" for a run that had ended).
                const current = runs.find((r) => r.workflowId === d.id)
                const lastRun = current ?? listed
                let summary: { loop: boolean; count: number; problems: number }
                try {
                  summary = {
                    loop: d.steps.some((n) => n.kind === 'for-each'),
                    count: d.steps.reduce((n, s) => n + (s.kind === 'for-each' ? s.steps.length + s.cleanup.length : 1), 0) + d.cleanup.length,
                    problems: errorsOf(validateDefinition(d)).length
                  }
                } catch (e) {
                  // One workflow that cannot be read does not take the page with it, and can be deleted here (audit M-48).
                  return (
                    <tr key={d.id}>
                      <td colSpan={3}>
                        <span className="cell-name">{typeof d.name === 'string' && d.name ? d.name : d.id}</span>
                        <div className="meta status--err">This workflow cannot be read ({cleanError(e)}). Delete it, or import it again from its file.</div>
                      </td>
                      <td>
                        <div className="actions">
                          <Button variant="ghost" size="sm" icon={Trash2} aria-label={`Delete workflow ${d.name ?? d.id}`} onClick={() => setDeleting(d)}>
                            Delete
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                }
                const { loop, count, problems } = summary
                const unreviewed = needsReview(d)
                return (
                  <tr key={d.id}>
                    <td>
                      <a className="cell-name" href={hrefFor({ name: 'workflow', id: d.id })}>
                        {d.name}
                      </a>
                      {unreviewed && <span className="badge badge--warning wf-review-badge">{NOT_REVIEWED}</span>}
                      {d.description && <div className="meta wf-desc">{d.description}</div>}
                      {problems > 0 && (
                        <a className="meta status--err" href={hrefFor({ name: 'workflow', id: d.id })}>
                          {plural(problems, 'problem')} to solve before it can start
                        </a>
                      )}
                    </td>
                    <td className="muted">
                      {plural(count, 'step')}
                      {loop && <div className="meta">For each item</div>}
                    </td>
                    <td>
                      {lastRun ? (
                        <a href={hrefFor({ name: 'workflow-run', id: lastRun.id })} className="wf-lastrun">
                          <RunStatusBadge status={lastRun.status} choosing={lastRun.choosing} cleanup={current?.cleanupOutstanding} />
                          <span className="meta">{formatShortDateTime(lastRun.createdAt)}</span>
                        </a>
                      ) : (
                        <span className="faint">Never run</span>
                      )}
                    </td>
                    <td>
                      <div className="actions">
                        <Button variant="ghost" size="sm" iconOnly icon={Trash2} aria-label={`Delete workflow ${d.name}`} title="Delete the workflow (its runs are kept)" onClick={() => setDeleting(d)} />
                        <Button variant="ghost" size="sm" iconOnly icon={Download} aria-label={`Export workflow ${d.name}`} title="Export to a file" onClick={() => void exportOne(d)} />
                        <Button variant="ghost" size="sm" iconOnly icon={Copy} aria-label={`Duplicate workflow ${d.name}`} title="Duplicate" onClick={() => void duplicate(d)} />
                        <LinkButton variant="ghost" size="sm" iconOnly icon={Pencil} aria-label={`Edit workflow ${d.name}`} title="Edit" href={hrefFor({ name: 'workflow', id: d.id })} />
                        <Button
                          size="sm"
                          icon={Play}
                          aria-label={`Start workflow ${d.name}`}
                          disabled={problems > 0}
                          reason={problems ? `Open the workflow to solve ${plural(problems, 'problem')} first.` : undefined}
                          onClick={() => (unreviewed ? setReviewing({ def: d, start: true }) : setStarting(d))}
                        >
                          {unreviewed ? 'Review and start' : 'Start'}
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="wf-section" aria-labelledby="wf-history">
        <div className="wf-section__head">
          <h2 className="h2" id="wf-history">
            Run history
          </h2>
          {entries.length > 0 && runs.length > 0 && (
            <label className="wf-only">
              <span className="sr-only">Show the runs of</span>
              <select className="select select--sm" value={only ?? ''} onChange={(e) => setOnly(e.target.value || undefined)}>
                <option value="">All workflows</option>
                {entries.map((e) => (
                  <option key={e.definition.id} value={e.definition.id}>
                    {e.definition.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {shownRuns.length === 0 ? (
          <p className="muted">{runs.length ? 'This workflow has not been run yet.' : 'Runs appear here once a workflow has been started. They are kept with the scan results.'}</p>
        ) : (
          <table className="table">
            <caption className="sr-only">Run history</caption>
            <colgroup>
              <col />
              <col className="wf-col-status" />
              <col />
              <col className="wf-col-scans" />
              <col className="wf-col-open" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Run</th>
                <th scope="col">Status</th>
                <th scope="col">Progress</th>
                <th scope="col">Scans</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shownRuns.map((r) => (
                <tr key={r.id}>
                  <td>
                    <a className="cell-name" href={hrefFor({ name: 'workflow-run', id: r.id })}>
                      {r.name}
                    </a>
                    <div className="meta">
                      {formatShortDateTime(r.createdAt)} · <span className="mono">{r.id}</span>
                    </div>
                  </td>
                  <td>
                    <div className="wf-statuscell">
                      <RunStatusBadge status={r.status} choosing={r.choosing} cleanup={r.cleanupOutstanding} />
                      {r.outstanding > 0 && <span className="meta status--warn">{plural(r.outstanding, 'open action')}</span>}
                    </div>
                  </td>
                  <td className="muted">{progressText(r)}</td>
                  <td>{r.scanIds.length ? <a href={hrefFor({ name: 'scans', workflowRun: r.id })}>{plural(r.scanIds.length, 'scan')}</a> : <span className="faint">–</span>}</td>
                  <td>
                    <LinkButton size="sm" href={hrefFor({ name: 'workflow-run', id: r.id })} aria-label={`Open run ${r.name} (${formatShortDateTime(r.createdAt)})`}>
                      Open
                      <Ic as={ChevronRight} />
                    </LinkButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {reviewing && (
        <ReviewDialog
          def={reviewing.def}
          thenStart={reviewing.start}
          onClose={() => setReviewing(null)}
          onReviewed={(def) => {
            const then = reviewing.start
            setReviewing(null)
            void reload()
            if (then) setStarting(def)
            else setDone({ text: `“${def.name}” is marked as reviewed and can start.` })
          }}
        />
      )}
      {starting && <StartDialog definition={starting} onClose={() => setStarting(null)} onStarted={(id) => navigate({ name: 'workflow-run', id })} />}
      {deleting && (
        <ConfirmDialog
          title={`Delete the workflow “${deleting.name}”?`}
          confirmLabel="Delete workflow"
          cancelLabel="Keep it"
          onClose={() => setDeleting(null)}
          onConfirm={() => {
            const d = deleting
            setDeleting(null)
            void act(async () => {
              await window.lab.deleteWorkflow(d.id)
              return `Deleted “${d.name}”. Its runs and their scans are kept.`
            })
          }}
        >
          The workflow is removed from this list. Its runs stay in the run history, each with the steps it was started with, and their scans stay in Scans.
        </ConfirmDialog>
      )}
    </div>
  )
}
