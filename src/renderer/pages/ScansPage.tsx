import { Archive, ArchiveRestore, ChevronRight, CircleAlert, CircleCheck, CircleX, FolderOpen, Plus, Radar, Trash2, Workflow, Wrench, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { formatBytes, formatMiB, formatShortDateTime, formatThreads, plural } from '../../shared/format'
import type { RunSummary, UnreadableScan } from '../../shared/types'
import { useNow } from '../lib/hooks'
import { hrefFor, navigate } from '../lib/router'
import { elapsedText, isActive, isFinished, mappingText, matchesFilter, type StateFilter } from '../lib/runs'
import { barPercent, filesText, hasTotal, percentText, scanStep } from '../lib/progress'
import { useLab } from '../lib/store'
import { Banner } from '../ui/Banner'
import { Button, LinkButton } from '../ui/Button'
import { Sparkline } from '../ui/Charts'
import { FilterChips } from '../ui/Chips'
import { CpuBudget } from '../ui/CpuBudget'
import { DeleteScanDialog } from '../ui/DeleteScanDialog'
import { ConfirmDialog } from '../ui/Dialog'
import { EmptyState } from '../ui/EmptyState'
import { FreeLicenseNotice } from '../ui/FreeLicenseNotice'
import { Ic } from '../ui/Ic'
import { PathText } from '../ui/PathText'
import { paceOf } from '../../shared/workers'
import { ActivityBar } from '../ui/Progress'
import { HangingBadge, PartialBadge, SevCount, StateBadge } from '../ui/Badges'

export function IssueIndicator({ run }: { run: RunSummary }) {
  if (run.issueCount === 0) {
    return (
      <span className="issue-none">
        <Ic as={CircleCheck} size={14} />
        None
      </span>
    )
  }
  const hasErrors = run.issueErrors > 0
  return (
    <a className={`issue-link ${hasErrors ? 'issue-link--err' : 'issue-link--warn'}`} href={hrefFor({ name: 'run', id: run.config.id, tab: 'issues' })} aria-label={`${plural(run.issueCount, 'scan issue')} for ${run.config.sourceHostname}. Open scan issues`}>
      <Ic as={hasErrors ? CircleX : CircleAlert} size={14} />
      {plural(run.issueCount, 'issue')}
    </a>
  )
}

/** Threads and memory of a scan: live while it runs, the highest memory afterwards. */
function ResourceCell({ run }: { run: RunSummary }) {
  const c = run.config
  const r = run.resources
  if (run.state === 'Queued') return <span className="muted num">{c.threads} threads</span>
  if (isActive(run.state)) {
    const cpu = r?.cpuCores
    return (
      <div className="rescell">
        <span className="num" title={`THOR was started with ${c.threads} threads${cpu !== undefined ? ` and is using the CPU of ${formatThreads(Math.round(cpu * 10) / 10)} of them right now` : ''}. Running scans share the CPU budget.`}>
          {cpu !== undefined ? (
            <>
              <strong>{formatThreads(Math.round(cpu * 10) / 10)}</strong> of {c.threads} threads
            </>
          ) : (
            `${c.threads} threads`
          )}
        </span>
        <span className="rescell__mem">
          {r?.memoryMiB !== undefined ? (
            <>
              <span className="num">{formatMiB(r.memoryMiB)}</span>
              <Sparkline values={r.trail ?? []} label={`Memory of ${c.sourceHostname} over the scan so far`} />
            </>
          ) : (
            <span className="faint">{r?.samplingFailed ? 'Not measured' : 'Measuring…'}</span>
          )}
        </span>
      </div>
    )
  }
  return (
    <div className="rescell">
      <span className="muted num">{c.threads} threads</span>
      {r?.peakMemoryMiB !== undefined && <span className="meta num">Peak {formatMiB(r.peakMemoryMiB)}</span>}
    </div>
  )
}

/** "WKS007 (23 Oct, 11:43)": a host is often scanned more than once, so the time tells the scans apart. */
const scanName = (r: RunSummary) => `${r.config.sourceHostname} (${formatShortDateTime(r.startedAt ?? r.config.createdAt)})`

/**
 * Scan folders whose run.json could not be used at the start (damaged, of another program, of a newer version, a copy of a listed scan).
 * They are not in the list, so the page says that they are there and why, instead of leaving them out without a word.
 */
function UnreadableScans() {
  const [list, setList] = useState<UnreadableScan[]>([])
  const [openError, setOpenError] = useState<string>()
  useEffect(() => {
    window.lab.unreadableRuns().then(setList, () => undefined)
  }, [])
  if (!list.length) return null
  const open = async (dir: string) => {
    const err = await window.lab.openUnreadableRun(dir).catch((e) => String(e?.message ?? e))
    setOpenError(err || undefined)
  }
  const rows = (
    <ul className="unreadable-scans">
      {list.map((u) => (
        <li key={u.dir}>
          <div className="unreadable-scans__text">
            <strong className="mono" title={u.dir}>
              {u.dir.split(/[\\/]/).pop()}
            </strong>
            <span className="muted">{u.reason.charAt(0).toUpperCase() + u.reason.slice(1)}.</span>
          </div>
          <Button size="sm" icon={FolderOpen} onClick={() => void open(u.dir)}>
            Open folder
          </Button>
        </li>
      ))}
    </ul>
  )
  return (
    <div className="unreadable-notice">
      <Banner tone="warning" title={`${plural(list.length, 'scan folder')} in the results folder could not be listed`}>
        <p>Nothing in them was changed or deleted; their logs and reports are still there. They are left out of the list for the reason given.</p>
        {list.length > 3 ? (
          <details>
            <summary>Show the folders</summary>
            {rows}
          </details>
        ) : (
          rows
        )}
        {openError && <p className="status--err">{openError}</p>}
      </Banner>
    </div>
  )
}

export function ScansPage({ workflowRun }: { workflowRun?: string }) {
  const { runs: allRuns, scanner, reloadRuns, openSetup } = useLab()
  // Scans of one workflow run, when the page was opened for one (from the run, or with the filter below).
  const runs = workflowRun ? allRuns.filter((r) => r.config.origin?.workflowRunId === workflowRun) : allRuns
  const origins = [...new Map(allRuns.filter((r) => r.config.origin).map((r) => [r.config.origin!.workflowRunId, r])).values()]
  const [filter, setFilter] = useState<StateFilter>('all')
  const [confirm, setConfirm] = useState<RunSummary | null>(null)
  const [removing, setRemoving] = useState<RunSummary | null>(null)
  // What the last archive or delete did, with a way back where there is one.
  const [done, setDone] = useState<{ text: string; tone?: 'err'; undo?: () => void } | null>(null)
  const now = useNow(runs.some((r) => isActive(r.state)))
  const count = (f: StateFilter) => runs.filter((r) => matchesFilter(r, f)).length
  const shown = runs.filter((r) => matchesFilter(r, filter))

  useEffect(() => {
    if (!done || done.tone === 'err') return
    const t = setTimeout(() => setDone(null), 10_000)
    return () => clearTimeout(t)
  }, [done])

  const archive = async (r: RunSummary, on: boolean) => {
    const res = await window.lab.archive(r.config.id, on)
    if (!res.ok) return setDone({ text: res.error ?? 'The scan could not be archived.', tone: 'err' })
    setDone({ text: on ? `Archived ${scanName(r)}.` : `${scanName(r)} is back in the list of scans.`, undo: () => void archive(r, !on) })
  }

  const doneLine = done && (
    <p className="notice-line scans__done" role="status">
      <Ic as={done.tone === 'err' ? CircleX : CircleCheck} size={16} className={done.tone === 'err' ? 'status--err' : 'status--ok'} />
      <span>{done.text}</span>
      {done.undo && (
        <button type="button" className="linkbtn" onClick={done.undo}>
          Undo
        </button>
      )}
      <Button variant="ghost" size="sm" iconOnly icon={X} aria-label="Close this message" title="Close" onClick={() => setDone(null)} />
    </p>
  )

  if (allRuns.length === 0) {
    const ready = !!scanner?.ok
    return (
      <div className="page">
        <div className="page-head">
          <h1 className="h1">Scans</h1>
        </div>
        {doneLine}
        <FreeLicenseNotice />
        <UnreadableScans />
        <EmptyState
          icon={Radar}
          title="No scans yet"
          actions={
            ready ? (
              <LinkButton variant="primary" icon={Plus} href={hrefFor({ name: 'new' })}>
                New scan
              </LinkButton>
            ) : (
              <Button variant="primary" icon={Wrench} onClick={openSetup}>
                Set up THOR…
              </Button>
            )
          }
        >
          {ready
            ? 'Scan a mounted image or an extracted directory. Results appear here while the scan runs.'
            : 'THOR UI needs the THOR program and a license for this workstation. Set up THOR can download both with a Customer Portal API key, download THOR for a license file you have, or use a THOR folder you already have.'}
        </EmptyState>
      </div>
    )
  }

  return (
    <div className="page scans">
      <div className="page-head">
        <h1 className="h1">Scans</h1>
        <FilterChips
          label="Filter scans by state"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All', count: count('all') },
            { value: 'running', label: 'Running', count: count('running') },
            { value: 'queued', label: 'Queued', count: count('queued') },
            { value: 'completed', label: 'Completed', count: count('completed') },
            { value: 'stopped', label: 'Stopped', count: count('stopped') },
            { value: 'archived', label: 'Archived', count: count('archived') }
          ]}
        />
        {origins.length > 0 && (
          <label className="scans__wfrun">
            <span className="meta">Workflow run</span>
            <select className="select select--sm" value={workflowRun ?? ''} onChange={(e) => navigate({ name: 'scans', ...(e.target.value ? { workflowRun: e.target.value } : {}) })}>
              <option value="">All</option>
              {origins.map((r) => (
                <option key={r.config.origin!.workflowRunId} value={r.config.origin!.workflowRunId}>
                  {formatShortDateTime(r.config.createdAt)} · {r.config.origin!.workflowName}
                </option>
              ))}
              {workflowRun && !origins.some((r) => r.config.origin!.workflowRunId === workflowRun) && <option value={workflowRun}>Workflow run {workflowRun}</option>}
            </select>
          </label>
        )}
      </div>
      {workflowRun && (
        <p className="notice-line" role="status">
          <Ic as={Workflow} size={16} />
          <span>
            Showing the {plural(runs.length, 'scan')} of the workflow run{runs[0]?.config.origin ? ` “${runs[0].config.origin.workflowName}”` : ''}.
          </span>
          <a href={hrefFor({ name: 'workflow-run', id: workflowRun })}>Open the run</a>
          <a href={hrefFor({ name: 'scans' })}>Show all scans</a>
        </p>
      )}
      {doneLine}
      <FreeLicenseNotice />
      <UnreadableScans />
      {runs.some((r) => isActive(r.state) || r.state === 'Queued') && <CpuBudget />}
      {shown.length === 0 ? (
        workflowRun && runs.length === 0 ? (
          <EmptyState icon={Workflow} title="No scans of this workflow run" actions={<LinkButton href={hrefFor({ name: 'scans' })}>Show all scans</LinkButton>}>
            The run has not started a scan yet, or its scans were deleted.
          </EmptyState>
        ) : filter === 'all' ? (
          <EmptyState icon={Archive} title="All scans are archived" actions={<Button onClick={() => setFilter('archived')}>Show archived scans</Button>} />
        ) : (
          <EmptyState icon={Radar} title={filter === 'archived' ? 'No archived scans' : 'No scans in this state'} actions={<Button onClick={() => setFilter('all')}>Show all scans</Button>}>
            {filter === 'archived' ? 'Archive a scan that has ended to take it out of the list. Its results stay where they are.' : undefined}
          </EmptyState>
        )
      ) : (
        <div className="scans__table">
        <table className="table">
          <caption className="sr-only">Scans</caption>
          <colgroup>
            <col className="col-scan" />
            <col />
            <col className="col-state" />
            <col className="col-findings" />
            <col className="col-issues" />
            <col className="col-res" />
            <col className="col-size" />
            <col className="col-actions" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Scan</th>
              <th scope="col">Evidence</th>
              <th scope="col">State</th>
              <th scope="col">Findings</th>
              <th scope="col">Scan issues</th>
              <th scope="col" className="col-res">
                Resources
              </th>
              <th scope="col" className="col-size" title="Size of the results folder, everything in it">
                Size
              </th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const c = r.config
              const more = c.roots.length - 1
              const active = isActive(r.state)
              const cancellable = r.state === 'Queued' || r.state === 'Starting' || r.state === 'Running'
              const step = scanStep(r)
              // The badge says Running; what THOR is doing before the first file is done is said next to the time.
              const stepLabel = r.state === 'Running' && step && step.step !== 'scanning' ? (step.short ?? step.label) : undefined
              return (
                <tr key={c.id}>
                  <td>
                    <a className="cell-name" href={hrefFor({ name: 'run', id: c.id, tab: 'findings' })}>
                      {c.sourceHostname}
                    </a>
                    <div className="meta">
                      {formatShortDateTime(r.startedAt ?? c.createdAt)}
                      <span className="scanmeta__sep"> · </span>
                      <span className="mono scanmeta__id">{c.id}</span>
                    </div>
                    {c.origin && (
                      <div className="meta scans__origin">
                        <span className="badge badge--outline">Workflow</span>
                        <a
                          href={hrefFor({ name: 'workflow-run', id: c.origin.workflowRunId, ...(c.origin.itemIndex !== undefined ? { item: c.origin.itemIndex } : {}) })}
                          title={`Started by the step “${c.origin.stepTitle}” of the workflow “${c.origin.workflowName}”`}
                        >
                          {c.origin.workflowName}
                          {c.origin.itemLabel !== undefined && ` · ${c.origin.itemLabel}`}
                        </a>
                      </div>
                    )}
                  </td>
                  <td>
                    <PathText value={c.roots[0]?.path ?? ''} className="mono" />
                    <div className="meta" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={mappingText(r)}>
                      {[more > 0 ? `+${more} more ${more === 1 ? 'directory' : 'directories'}` : '', c.mappings.length ? `Original location ${c.mappings.map((m) => m.original).join(', ')}` : ''].filter(Boolean).join(' · ') || 'No original-location mapping'}
                    </div>
                  </td>
                  <td>
                    <div className="statuscell">
                      <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                        <StateBadge state={r.state} />
                        {r.partial && !active && <PartialBadge />}
                      </span>
                      {active && (
                        <ActivityBar
                          width={96}
                          label={`${step?.label ?? 'Scanning'} ${c.sourceHostname}`}
                          percent={barPercent(r)}
                          valueText={barPercent(r) !== undefined ? filesText(r.progress) : undefined}
                          stale={r.progress.reporting && r.progress.stale}
                        />
                      )}
                      {active && r.progress.longest && !r.progress.stale && paceOf(r.progress.longest.startedAt, now) === 'hanging' && (
                        <a href={hrefFor({ name: 'run', id: c.id, tab: 'activity' })} aria-label={`Possibly hanging on ${r.progress.longest.element}. Review it in the scan's activity`}>
                          <HangingBadge />
                        </a>
                      )}
                      <span className="meta num" title={stepLabel ? step?.hint : undefined}>
                        {r.state === 'Queued'
                          ? 'Waiting for a free slot'
                          : active
                            ? stepLabel
                              ? [stepLabel, elapsedText(r, now)].filter(Boolean).join(' · ')
                              : [hasTotal(r.progress) ? percentText(r.progress) : undefined, elapsedText(r, now), hasTotal(r.progress) ? undefined : r.progress.phase].filter(Boolean).join(' · ')
                            : [elapsedText(r, now), r.partial && hasTotal(r.progress) ? `reached ${percentText(r.progress)}` : undefined].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                  </td>
                  <td>
                    <div className="sevcounts" role="group" aria-label={`Findings for ${c.sourceHostname}`}>
                      <SevCount severity="Alert" count={r.counts.Alert} />
                      <SevCount severity="Warning" count={r.counts.Warning} />
                      <SevCount severity="Notice" count={r.counts.Notice} />
                    </div>
                  </td>
                  <td>
                    <IssueIndicator run={r} />
                  </td>
                  <td className="col-res">
                    <ResourceCell run={r} />
                  </td>
                  <td className="col-size" title={`Results folder: ${c.outputDir}`}>
                    {r.diskBytes !== undefined ? <span className={isActive(r.state) ? 'num' : 'muted num'}>{formatBytes(r.diskBytes)}</span> : <span className="faint">–</span>}
                  </td>
                  <td>
                    {/* Open on the right, Delete the furthest from it; each icon keeps its place whether or not the scan has ended. */}
                    <div className="actions">
                      {isFinished(r.state) ? (
                        <Button variant="ghost" size="sm" iconOnly icon={Trash2} className="btn--delete" aria-label={`Delete scan ${scanName(r)}`} title="Delete the results folder for good" onClick={() => setRemoving(r)} />
                      ) : (
                        <span className="actions__slot" aria-hidden="true" />
                      )}
                      {cancellable ? (
                        <Button variant="danger" size="sm" iconOnly icon={X} aria-label={`Cancel scan ${c.sourceHostname}`} title="Cancel scan" onClick={() => setConfirm(r)} />
                      ) : isFinished(r.state) ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          icon={r.archivedAt ? ArchiveRestore : Archive}
                          aria-label={`${r.archivedAt ? 'Unarchive' : 'Archive'} scan ${scanName(r)}`}
                          title={r.archivedAt ? 'Unarchive: back to the list of scans' : 'Archive: take it out of the list, keep the results'}
                          onClick={() => void archive(r, !r.archivedAt)}
                        />
                      ) : (
                        <span className="actions__slot" aria-hidden="true" />
                      )}
                      <Button variant="ghost" size="sm" iconOnly icon={FolderOpen} aria-label={`Open results folder for ${c.sourceHostname}`} title="Open results folder" onClick={() => window.lab.open(c.id, 'folder')} />
                      <LinkButton size="sm" href={hrefFor({ name: 'run', id: c.id, tab: 'findings' })} aria-label={`Open scan ${c.sourceHostname}`}>
                        Open
                        <Ic as={ChevronRight} />
                      </LinkButton>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        </div>
      )}
      {removing && (
        <DeleteScanDialog
          run={removing}
          onClose={() => setRemoving(null)}
          onDeleted={() => {
            setDone({ text: `Deleted ${scanName(removing)}.` })
            setRemoving(null)
            void reloadRuns()
          }}
          onArchive={() => {
            setRemoving(null)
            void archive(removing, true)
          }}
        />
      )}
      {confirm && (
        <ConfirmDialog
          title={`Cancel the scan of ${confirm.config.sourceHostname}?`}
          confirmLabel="Cancel scan"
          cancelLabel="Keep scanning"
          onClose={() => setConfirm(null)}
          onConfirm={() => {
            window.lab.cancel(confirm.config.id)
            setConfirm(null)
          }}
        >
          <p className="mono" style={{ marginBottom: 8, overflowWrap: 'anywhere' }}>
            {confirm.config.roots[0]?.path} · {confirm.config.id}
          </p>
          {confirm.state === 'Queued' ? 'The scan has not started and will be removed from the queue.' : 'THOR stops and the findings reported so far are kept as partial results. Files not yet reached are not scanned.'}
        </ConfirmDialog>
      )}
    </div>
  )
}
