import { useEffect, useState } from 'react'
import { formatBytes, formatCount, formatDateTimeZone, formatDuration } from '../../../shared/format'
import { COUNTS_NOTE, filesText, hasTotal, moduleText, percentText } from '../../lib/progress'
import { isActive } from '../../lib/runs'
import type { RunSummary } from '../../../shared/types'
import { useAsync } from '../../lib/useAsync'
import { StateBadge } from '../../ui/Badges'
import { CopyButton } from '../../ui/CopyButton'

export function DiagnosticsTab({ run }: { run: RunSummary }) {
  const p = run.progress
  const live = isActive(run.state)
  // While THOR writes, the sizes of its files change: asked again every few seconds, not only when the state changes (audit L-54).
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!live) return
    const t = window.setInterval(() => setTick((n) => n + 1), 5000)
    return () => window.clearInterval(t)
  }, [live])
  const d = useAsync(() => window.lab.diagnostics(run.config.id), [run.config.id, run.state, tick])
  // A scan that never started has no process, no progress and no output to speak of: said as such, not as if THOR had failed to offer them.
  const notStarted = run.state === 'Queued' || (!run.startedAt && !run.launch)
  const detail = useAsync(() => (live ? window.lab.progress(run.config.id) : Promise.resolve(undefined)), [run.config.id, run.state, p.lastUpdate])
  const duration = run.startedAt && run.endedAt ? formatDuration(Date.parse(run.endedAt) - Date.parse(run.startedAt)) : undefined
  return (
    <div className="tabscroll">
      <div className="tabcols">
        <section>
          <h2 className="h2" style={{ marginBottom: 8 }}>
            Process
          </h2>
          <dl className="kv">
            <dt>State</dt>
            <dd>
              <StateBadge state={run.state} />
            </dd>
            <dt>Exit code</dt>
            <dd className="num">{run.exitCode ?? '–'}{run.signal ? ` (signal ${run.signal})` : ''}</dd>
            <dt>Started</dt>
            <dd className="num">{formatDateTimeZone(run.startedAt)}</dd>
            <dt>{run.state === 'Interrupted' ? 'Last log activity' : 'Ended'}</dt>
            <dd className="num">{formatDateTimeZone(run.endedAt)}</dd>
            {duration && (
              <>
                <dt>Duration</dt>
                <dd className="num">{duration}</dd>
              </>
            )}
          </dl>
        </section>
        <section>
          <h2 className="h2" style={{ marginBottom: 8 }}>
            Progress
          </h2>
          {!p.reporting ? (
            <p className="muted">
              {notStarted
                ? run.state === 'Queued'
                  ? 'The scan has not started yet.'
                  : 'THOR was not started for this scan, so there is no progress.'
                : run.progressFile
                  ? 'THOR has not reported progress for this scan.'
                  : 'This scan has no progress stream (the THOR build does not offer one), so only elapsed time and the current module are shown.'}
            </p>
          ) : (
            <dl className="kv">
              <dt>Module</dt>
              <dd>{moduleText(p) ?? '–'}</dd>
              <dt>Files</dt>
              <dd className="num">{hasTotal(p) ? `${filesText(p)} (${percentText(p)})` : 'Not counted yet'}</dd>
              <dt>{live ? 'Last update' : 'Last report'}</dt>
              <dd className="num">
                {formatDateTimeZone(p.lastUpdate)}
                {live && p.stale ? ' (not updating)' : ''}
              </dd>
              {detail.data?.cpuWaitPercent !== undefined && (
                <>
                  <dt>CPU wait</dt>
                  <dd className="num">{(detail.data.cpuWaitPercent * 100).toFixed(1)}%</dd>
                </>
              )}
              <dt>What this counts</dt>
              <dd>
                {COUNTS_NOTE} The counter never reaches the total before THOR ends; whether a scan completed comes from THOR’s process and log, not from this number.
              </dd>
            </dl>
          )}
          {live && <p className="meta" style={{ marginTop: 8 }}>What each thread is working on right now is shown under Activity.</p>}
        </section>
        <section>
          <h2 className="h2" style={{ marginBottom: 8 }}>
            THOR
          </h2>
          <dl className="kv">
            <dt>Version</dt>
            <dd>{run.thorVersion ?? '–'}</dd>
            <dt>Build</dt>
            <dd className="mono">{run.thorBuild ?? '–'}</dd>
            <dt>Signatures</dt>
            <dd className="mono">{run.signatureVersion ?? '–'}</dd>
            <dt>Sigma rules</dt>
            <dd className="mono">{run.sigmaVersion ?? '–'}</dd>
            <dt>Informational assessments</dt>
            <dd>
              <span className="num">{formatCount(run.infoAssessments)}</span>
              <div className="meta">THOR also logs assessments scored below Notice. They are not findings and are not listed.</div>
            </dd>
          </dl>
        </section>
        <section>
          <h2 className="h2" style={{ marginBottom: 8 }}>
            Output files
          </h2>
          <table className="table filetable">
            <thead>
              <tr>
                <th scope="col" style={{ width: 170 }}>File</th>
                <th scope="col">Location</th>
                <th scope="col" style={{ width: 112 }}>Size</th>
              </tr>
            </thead>
            <tbody>
              {d.data?.files.map((f) => (
                <tr key={f.path}>
                  <td>{f.label}</td>
                  <td>
                    <div className="valuebox">
                      <span className="valuebox__text mono">{f.path}</span>
                      <CopyButton text={f.path} label={`Copy ${f.label} path`} />
                    </div>
                  </td>
                  <td className="num">{f.exists ? formatBytes(f.size ?? 0) : <span className="faint">Not created</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.data && (
            <p className="meta" style={{ marginTop: 6 }}>
              Log read: {formatBytes(d.data.logBytesRead)}
              {d.data.logResets > 0 ? ` · the log was replaced ${d.data.logResets} time(s) and re-read` : ''}
            </p>
          )}
        </section>
        <section>
          <h2 className="h2" style={{ marginBottom: 8 }}>
            Process output
          </h2>
          {/* Loading, failed and empty apart (audit L-74): "THOR wrote nothing" only when it is known. */}
          {d.data?.stdoutTail ? (
            <div className="codeblock">
              {d.data.stdoutTail}
              <CopyButton className="copy" text={d.data.stdoutTail} label="Copy process output" />
            </div>
          ) : d.error && !d.data ? (
            <p className="status status--err">The diagnostics could not be read: {d.error}</p>
          ) : !d.data ? (
            <p className="muted">Reading…</p>
          ) : notStarted ? (
            <p className="muted">THOR has not been started for this scan.</p>
          ) : (
            <p className="muted">THOR wrote nothing to its console. Its results are in the log files above.</p>
          )}
        </section>
      </div>
    </div>
  )
}
