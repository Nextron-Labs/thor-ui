import { ChevronRight, CircleAlert, CircleCheck, CircleX, FolderOpen, Plus, Radar, Settings as SettingsIcon, X } from 'lucide-react'
import { useState } from 'react'
import { formatMiB, formatShortDateTime, formatThreads, plural } from '../../shared/format'
import type { RunSummary } from '../../shared/types'
import { useNow } from '../lib/hooks'
import { hrefFor } from '../lib/router'
import { elapsedText, isActive, mappingText, matchesFilter, type StateFilter } from '../lib/runs'
import { filesText, hasTotal, percentText } from '../lib/progress'
import { useLab } from '../lib/store'
import { Button, LinkButton } from '../ui/Button'
import { Sparkline } from '../ui/Charts'
import { FilterChips } from '../ui/Chips'
import { CpuBudget } from '../ui/CpuBudget'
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

export function ScansPage() {
  const { runs, scanner } = useLab()
  const [filter, setFilter] = useState<StateFilter>('all')
  const [confirm, setConfirm] = useState<RunSummary | null>(null)
  const now = useNow(runs.some((r) => isActive(r.state)))
  const count = (f: StateFilter) => runs.filter((r) => matchesFilter(r, f)).length
  const shown = runs.filter((r) => matchesFilter(r, filter))

  if (runs.length === 0) {
    const ready = !!scanner?.ok
    return (
      <div className="page">
        <div className="page-head">
          <h1 className="h1">Scans</h1>
        </div>
        <FreeLicenseNotice />
        <EmptyState
          icon={Radar}
          title="No scans yet"
          actions={
            ready ? (
              <LinkButton variant="primary" icon={Plus} href={hrefFor({ name: 'new' })}>
                New scan
              </LinkButton>
            ) : (
              <LinkButton variant="primary" icon={SettingsIcon} href={hrefFor({ name: 'settings' })}>
                Open Settings
              </LinkButton>
            )
          }
        >
          {ready ? 'Scan a mounted image or an extracted directory. Results appear here while the scan runs.' : 'Choose the THOR folder in Settings before starting a scan.'}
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
            { value: 'all', label: 'All', count: runs.length },
            { value: 'running', label: 'Running', count: count('running') },
            { value: 'queued', label: 'Queued', count: count('queued') },
            { value: 'completed', label: 'Completed', count: count('completed') },
            { value: 'stopped', label: 'Stopped', count: count('stopped') }
          ]}
        />
      </div>
      <FreeLicenseNotice />
      {runs.some((r) => isActive(r.state) || r.state === 'Queued') && <CpuBudget />}
      {shown.length === 0 ? (
        <EmptyState icon={Radar} title="No scans in this state" actions={<Button onClick={() => setFilter('all')}>Show all scans</Button>} />
      ) : (
        <table className="table">
          <caption className="sr-only">Scans</caption>
          <colgroup>
            <col className="col-scan" />
            <col />
            <col className="col-state" />
            <col className="col-findings" />
            <col className="col-issues" />
            <col className="col-res" />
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
                          label={`Scanning ${c.sourceHostname}`}
                          percent={hasTotal(r.progress) ? r.progress.percent : undefined}
                          valueText={hasTotal(r.progress) ? filesText(r.progress) : undefined}
                          stale={r.progress.reporting && r.progress.stale}
                        />
                      )}
                      {active && r.progress.longest && !r.progress.stale && paceOf(r.progress.longest.startedAt, now) === 'hanging' && (
                        <a href={hrefFor({ name: 'run', id: c.id, tab: 'activity' })} aria-label={`Possibly hanging on ${r.progress.longest.element}. Review it in the scan's activity`}>
                          <HangingBadge />
                        </a>
                      )}
                      <span className="meta num">
                        {r.state === 'Queued'
                          ? 'Waiting for a free slot'
                          : active
                            ? [hasTotal(r.progress) ? percentText(r.progress) : undefined, elapsedText(r, now), hasTotal(r.progress) ? undefined : r.progress.phase].filter(Boolean).join(' · ')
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
                  <td>
                    <div className="actions">
                      <LinkButton size="sm" href={hrefFor({ name: 'run', id: c.id, tab: 'findings' })} aria-label={`Open scan ${c.sourceHostname}`}>
                        Open
                        <Ic as={ChevronRight} />
                      </LinkButton>
                      <Button variant="ghost" size="sm" iconOnly icon={FolderOpen} aria-label={`Open results folder for ${c.sourceHostname}`} title="Open results folder" onClick={() => window.lab.open(c.id, 'folder')} />
                      {cancellable ? (
                        <Button variant="danger" size="sm" iconOnly icon={X} aria-label={`Cancel scan ${c.sourceHostname}`} title="Cancel scan" onClick={() => setConfirm(r)} />
                      ) : (
                        <span className="actions__slot" aria-hidden="true" />
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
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
