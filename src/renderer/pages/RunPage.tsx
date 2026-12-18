import { Archive, ArchiveRestore, Ban, ChevronRight, CircleAlert, CircleCheck, CircleX, Clock, Cpu, FileText, FolderOpen, HardDrive, LoaderCircle, MemoryStick, Radar, Trash2, Unplug, Workflow, X, type LucideIcon } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { formatCount, formatDuration, formatMiB, formatThreads, plural } from '../../shared/format'
import { WITHOUT_SUBFOLDERS } from '../../shared/scanForm'
import { paceOf } from '../../shared/workers'
import type { RunSummary } from '../../shared/types'
import { useNow } from '../lib/hooks'
import { hrefFor, navigate, type RunTab } from '../lib/router'
import { barPercent, COUNTS_NOTE, filesText, hasTotal, moduleText, percentText, scanStep, secondsSince } from '../lib/progress'
import { elapsedText, isActive, isFinished, totalFindings } from '../lib/runs'
import { useLab } from '../lib/store'
import { ArchivedBadge, HangingBadge, PartialBadge, StateBadge } from '../ui/Badges'
import { Banner } from '../ui/Banner'
import { Button, LinkButton } from '../ui/Button'
import { DeleteScanDialog } from '../ui/DeleteScanDialog'
import { ConfirmDialog } from '../ui/Dialog'
import { EmptyState } from '../ui/EmptyState'
import { Ic } from '../ui/Ic'
import { PathText } from '../ui/PathText'
import { ActivityBar } from '../ui/Progress'
import { TabNav } from '../ui/Tabs'
import { formatShortDateTime } from '../../shared/format'
import { ConfigTab } from './run/ConfigTab'
import { DiagnosticsTab } from './run/DiagnosticsTab'
import { FindingsTab } from './run/FindingsTab'
import { IssuesTab } from './run/IssuesTab'
import { RulesTab } from './run/RulesTab'
import { HandoverButton } from './run/HandoverButton'
import { ActivityTab } from './run/ActivityTab'

/** One plain-language sentence about what the state means for the results. */
function stateNote(run: RunSummary): { icon: LucideIcon; tone: string; text: ReactNode } | null {
  const kept = totalFindings(run) > 0 ? ' Findings reported before it stopped are kept.' : ''
  // Coverage is part of what a stopped scan means: how far THOR had got when it last reported.
  const reached = hasTotal(run.progress) ? ` THOR had reached ${filesText(run.progress)} (${percentText(run.progress)}).` : ''
  if (run.detached && ['Starting', 'Running', 'Cancelling'].includes(run.state))
    return {
      icon: Unplug,
      tone: 'status--warn',
      text: 'THOR kept running when THOR UI closed. This window follows its log and notices when it ends. The CPU limit and skipping an element are not available for it; Cancel stops THOR.'
    }
  switch (run.state) {
    case 'Queued':
      return { icon: Clock, tone: '', text: 'Waiting for a free slot. It starts when a running scan finishes.' }
    case 'Cancelled':
      // Cancelled while it waited in the queue: THOR never ran, so there are no findings to keep (audit L-54).
      if (!run.startedAt) return { icon: Ban, tone: '', text: 'Cancelled while it was queued. THOR did not start, so nothing was scanned.' }
      return { icon: Ban, tone: '', text: `Cancelled before it finished. Findings reported before it stopped are kept; files not yet reached were not scanned.${reached}` }
    case 'Failed':
      return { icon: CircleX, tone: 'status--err', text: <>THOR stopped with an error.{kept}{reached}</> }
    case 'Interrupted':
      return { icon: Unplug, tone: 'status--warn', text: `The app closed while this scan was running. Findings written to the log before then are shown; the scan did not finish.${reached}` }
    case 'Completed with issues':
    case 'Completed':
      // A scan that completed can still have issues found later (its log is missing at a later start): then it is not "without issues".
      if (run.issueCount === 0) return { icon: CircleCheck, tone: 'status--ok', text: 'Completed without scan issues.' }
      return { icon: CircleAlert, tone: run.issueErrors > 0 ? 'status--err' : 'status--warn', text: <>Completed, but {plural(run.issueCount, 'scan issue')} may have limited coverage.</> }
    default:
      return null
  }
}

export function RunPage({ id, tab, finding, findingKey, rule }: { id: string; tab: RunTab; finding?: number; findingKey?: string; rule?: string }) {
  const { runs, reloadRuns } = useLab()
  const run = runs.find((r) => r.config.id === id)
  const now = useNow(!!run && isActive(run.state))
  const [confirm, setConfirm] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [archiveError, setArchiveError] = useState<string>()
  useEffect(() => setArchiveError(undefined), [id])
  // A link can arrive before the run list does; look once more before saying the scan is gone.
  const [looked, setLooked] = useState(false)
  useEffect(() => {
    if (run || looked) return
    void reloadRuns().finally(() => setLooked(true))
  }, [run, looked, reloadRuns])

  if (!run && !looked) return null
  if (!run) {
    return (
      <div className="page">
        <EmptyState icon={Radar} title="This scan isn’t available" actions={<LinkButton href={hrefFor({ name: 'scans' })}>Back to scans</LinkButton>}>
          It may have been removed from the results folder.
        </EmptyState>
      </div>
    )
  }

  const c = run.config
  const active = isActive(run.state)
  const cancellable = run.state === 'Queued' || run.state === 'Starting' || run.state === 'Running'
  const note = stateNote(run)
  const more = c.roots.length - 1
  const issueTone = run.issueErrors > 0 ? 'err' : run.issueCount > 0 ? 'warn' : undefined
  const href = (t: RunTab) => hrefFor({ name: 'run', id, tab: t })
  const longest = run.progress.longest ?? (run.progress.activity ? { element: run.progress.activity, startedAt: undefined } : undefined)
  const pace = paceOf(longest?.startedAt, now)
  const step = scanStep(run)
  const percent = barPercent(run)

  return (
    <div className="runpage">
      <header className="runhead">
        <nav className="crumbs" aria-label="Breadcrumb">
          <a href={hrefFor({ name: 'scans' })}>Scans</a>
          <Ic as={ChevronRight} size={14} />
          <span aria-current="page">{c.sourceHostname}</span>
        </nav>
        <div className="runhead__title">
          <h1 className="h1">{c.sourceHostname}</h1>
          <StateBadge state={run.state} />
          {run.partial && !active && <PartialBadge />}
          {run.archivedAt && <ArchivedBadge />}
          {c.origin && <span className="badge badge--outline">Workflow</span>}
          <div className="runhead__actions">
            <Button size="sm" icon={FolderOpen} onClick={() => window.lab.open(id, 'folder')}>
              Open results folder
            </Button>
            <HandoverButton runId={id} />
            {run.reportPath && isFinished(run.state) && (
              <Button size="sm" icon={FileText} onClick={() => window.lab.open(id, 'report')}>
                Open report
              </Button>
            )}
            {cancellable && (
              <>
                <span className="runhead__sep" aria-hidden="true" />
                <Button variant="danger" size="sm" icon={X} onClick={() => setConfirm(true)}>
                  Cancel scan
                </Button>
              </>
            )}
            {isFinished(run.state) && (
              <>
                <span className="runhead__sep" aria-hidden="true" />
                <Button
                  size="sm"
                  icon={run.archivedAt ? ArchiveRestore : Archive}
                  title={run.archivedAt ? 'Back to the list of scans' : 'Take it out of the list of scans; the results stay where they are'}
                  onClick={async () => {
                    const r = await window.lab.archive(id, !run.archivedAt)
                    setArchiveError(r.ok ? undefined : r.error)
                  }}
                >
                  {run.archivedAt ? 'Unarchive' : 'Archive'}
                </Button>
                <Button variant="dangerOutline" size="sm" icon={Trash2} onClick={() => setRemoving(true)}>
                  Delete
                </Button>
              </>
            )}
          </div>
        </div>
        <div className="runmeta">
          <span className="runmeta__item" title={c.roots.map((r) => (r.withoutSubfolders ? `${r.path} (${WITHOUT_SUBFOLDERS.toLowerCase()})` : r.path)).join('\n')}>
            <Ic as={HardDrive} size={14} />
            <PathText value={c.roots[0]?.path ?? ''} maxChars={56} />
            {more > 0 && <span>+{more} more</span>}
          </span>
          {c.mappings.length > 0 && (
            <span className="runmeta__item" title={c.mappings.map((m) => `${m.original} ← ${m.current}`).join('\n')}>
              Original location {c.mappings.map((m) => m.original).join(', ')}
            </span>
          )}
          {run.startedAt && <span className="runmeta__item num">Elapsed {elapsedText(run, now)}</span>}
          <span className="runmeta__item">{run.startedAt ? 'Started' : 'Queued'} {formatShortDateTime(run.startedAt ?? c.createdAt)}</span>
          <span className="runmeta__item mono">{c.id}</span>
          {c.origin && (
            <a
              className="runmeta__item runmeta__link"
              href={hrefFor({ name: 'workflow-run', id: c.origin.workflowRunId, ...(c.origin.itemIndex !== undefined ? { item: c.origin.itemIndex } : {}) })}
              title={`Started by the step “${c.origin.stepTitle}” of the workflow “${c.origin.workflowName}”. Open the workflow run.`}
            >
              <Ic as={Workflow} size={14} />
              <span>
                Workflow run “{c.origin.workflowName}”
                {c.origin.itemLabel !== undefined && `, item ${c.origin.itemLabel}`}
              </span>
            </a>
          )}
          {active && (
            <a className="runmeta__item runmeta__link" href={href('activity')} title="What the threads are doing, and CPU and memory of this scan">
              <Ic as={Cpu} size={14} />
              <span className="num">
                {run.resources?.cpuCores !== undefined ? `${formatThreads(Math.round(run.resources.cpuCores * 10) / 10)} of ${c.threads} threads` : `${c.threads} threads`}
              </span>
              {run.resources?.memoryMiB !== undefined && (
                <>
                  <Ic as={MemoryStick} size={14} />
                  <span className="num">{formatMiB(run.resources.memoryMiB)}</span>
                </>
              )}
            </a>
          )}
        </div>
        {archiveError && (
          <p className="notice-line" role="alert" style={{ marginBottom: 'var(--s-3)' }}>
            <Ic as={CircleX} size={16} className="status--err" />
            <span className="status--err">{archiveError}</span>
          </p>
        )}
        {run.sourceCoverageUncertain && (
          <div style={{ marginBottom: 'var(--s-3)' }}>
            <Banner tone="warning" title="Evidence source problems may have limited coverage">
              Check Scan issues. Reconnecting a source does not recover missed files. Automatic resume is not available.
            </Banner>
          </div>
        )}
        {active ? (
          <div className="runstatus">
            <span className="status status--busy" title={step?.hint}>
              <Ic as={LoaderCircle} className="spinner" />
              {step?.label}
            </span>
            <ActivityBar
              label={step?.label}
              width={180}
              percent={percent}
              valueText={step?.step === 'gathering' ? `${formatCount(run.progress.total ?? 0)} files to scan` : hasTotal(run.progress) ? filesText(run.progress) : undefined}
              stale={run.progress.reporting && run.progress.stale}
            />
            {step?.step === 'gathering' ? (
              <span className="num" title={COUNTS_NOTE}>
                {formatCount(run.progress.total ?? 0)} files to scan
              </span>
            ) : hasTotal(run.progress) ? (
              <span className="num" title={COUNTS_NOTE}>
                <strong>{percentText(run.progress)}</strong> · {filesText(run.progress)}
              </span>
            ) : null}
            {step?.note ? (
              <span className="meta" title={step.hint}>
                {step.note}
              </span>
            ) : (
              moduleText(run.progress) && run.progress.phase !== 'Initializing' && <span className="meta">{hasTotal(run.progress) ? moduleText(run.progress) : `Module: ${moduleText(run.progress)}`}</span>
            )}
            {run.progress.reporting && run.progress.stale && <span className="meta status--warn">No update for {secondsSince(run.progress.lastUpdate, now)} s</span>}
            {longest && !run.progress.stale && (
              <span className="meta runstatus__now" title={`${longest.element}\nThe element that has been in progress longest. It explains a counter that does not move.`}>
                Longest running: <PathText value={longest.element} maxChars={46} />
                {longest.startedAt && (
                  <>
                    {' · '}
                    <span className={pace === 'normal' ? 'num' : 'num status--warn'}>{formatDuration(Math.max(0, now - Date.parse(longest.startedAt)))}</span>
                  </>
                )}
                {pace === 'hanging' && (
                  <>
                    {' '}
                    <a href={href('activity')} aria-label="Possibly hanging. Open the activity of this scan to review it">
                      <HangingBadge />
                    </a>
                  </>
                )}
              </span>
            )}
          </div>
        ) : null}
        {active && run.detached && note && (
          <p className="notice-line" style={{ marginBottom: 'var(--s-3)' }}>
            <Ic as={note.icon} size={16} className={note.tone} />
            <span>{note.text}</span>
          </p>
        )}
        {!active && (
          note && (
            <p className="notice-line" style={{ marginBottom: 'var(--s-3)' }}>
              <Ic as={note.icon} size={16} className={note.tone} />
              <span>
                {note.text}
                {(run.state === 'Completed with issues' || run.state === 'Completed' || run.state === 'Failed') && run.issueCount > 0 && (
                  <>
                    {' '}
                    <a href={href('issues')}>Review scan issues</a>
                    {run.state === 'Failed' && (
                      <>
                        {' · '}
                        <a href={href('diagnostics')}>Diagnostics</a>
                      </>
                    )}
                  </>
                )}
              </span>
            </p>
          )
        )}
      </header>
      <div className="runtabs">
        <TabNav<RunTab>
          label="Scan sections"
          current={tab}
          items={[
            { key: 'findings', label: 'Findings', count: totalFindings(run), href: href('findings') },
            { key: 'rules', label: 'Matching rules', href: href('rules') },
            { key: 'issues', label: 'Scan issues', count: run.issueCount, tone: issueTone, href: href('issues') },
            { key: 'activity', label: 'Activity', href: href('activity') },
            { key: 'config', label: 'Configuration', href: href('config') },
            { key: 'diagnostics', label: 'Diagnostics', href: href('diagnostics') }
          ]}
        />
      </div>
      {/* Findings stays mounted so filters, scroll position and the open finding survive tab changes. */}
      <div className="runbody" hidden={tab !== 'findings'}>
        <FindingsTab run={run} initialFinding={finding} initialKey={findingKey} initialRule={rule} />
      </div>
      {tab === 'rules' && (
        <div className="runbody">
          <RulesTab run={run} />
        </div>
      )}
      {tab === 'issues' && (
        <div className="runbody">
          <IssuesTab run={run} />
        </div>
      )}
      {tab === 'activity' && (
        <div className="runbody">
          <ActivityTab run={run} />
        </div>
      )}
      {tab === 'config' && (
        <div className="runbody">
          <ConfigTab run={run} />
        </div>
      )}
      {tab === 'diagnostics' && (
        <div className="runbody">
          <DiagnosticsTab run={run} />
        </div>
      )}
      {removing && (
        <DeleteScanDialog
          run={run}
          onClose={() => setRemoving(false)}
          onDeleted={() => {
            navigate({ name: 'scans' })
            void reloadRuns()
          }}
          onArchive={async () => {
            setRemoving(false)
            const r = await window.lab.archive(id, true)
            setArchiveError(r.ok ? undefined : r.error)
          }}
        />
      )}
      {confirm && (
        <ConfirmDialog
          title={`Cancel the scan of ${c.sourceHostname}?`}
          confirmLabel="Cancel scan"
          cancelLabel="Keep scanning"
          onClose={() => setConfirm(false)}
          onConfirm={() => {
            window.lab.cancel(id)
            setConfirm(false)
          }}
        >
          <p className="mono" style={{ marginBottom: 8, overflowWrap: 'anywhere' }}>
            {c.roots[0]?.path} · {c.id}
          </p>
          {run.state === 'Queued' ? 'The scan has not started and will be removed from the queue.' : 'THOR stops and the findings reported so far are kept as partial results. Files not yet reached are not scanned.'}
        </ConfirmDialog>
      )}
    </div>
  )
}
