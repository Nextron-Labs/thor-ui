import { useEffect, useState } from 'react'
import type { FindingRow, IssueRow, RunSummary } from '../shared/types'
import { Counts, elapsed, isActive, useNow } from './Overview'

const PAGE = 200

export function RunDetail({ run }: { run: RunSummary }) {
  const id = run.config.id
  const now = useNow()
  const [search, setSearch] = useState('')
  const [severity, setSeverity] = useState('all')
  const [rows, setRows] = useState<FindingRow[]>([])
  const [filtered, setFiltered] = useState(0)
  const [limit, setLimit] = useState(PAGE)
  const [issues, setIssues] = useState<IssueRow[]>([])
  const [open, setOpen] = useState<number | null>(null)
  const [cmd, setCmd] = useState<string>()
  const total = run.counts.Alert + run.counts.Warning + run.counts.Notice

  // Re-query when counters change; the selected finding is keyed by seq so it stays put as rows arrive.
  useEffect(() => {
    window.lab.findings(id, { search, severity, offset: 0, limit }).then((r) => {
      setRows(r.rows)
      setFiltered(r.filtered)
    })
  }, [id, search, severity, limit, total, run.state])
  useEffect(() => {
    window.lab.issues(id).then(setIssues)
  }, [id, run.issueCount, run.state])

  const done = !isActive(run) && run.state !== 'Queued'
  const clean = run.state === 'Completed' && run.issueCount === 0
  return (
    <div>
      <div className="card">
        <h2>
          {run.config.sourceHostname} <span className="badge">{run.state}</span>
          {run.partial && <span className="badge"> partial results</span>}
        </h2>
        <div className="hint">Elapsed {elapsed(run, now)}{run.exitCode != null && ` · exit code ${run.exitCode}`}</div>
        {isActive(run) && (
          <>
            <div className="bar" style={{ margin: '8px 0' }}><i /></div>
            <div className="hint">Scanner has not reported numeric progress; showing activity only.</div>
          </>
        )}
        <div className="row">
          {['Queued', 'Starting', 'Running'].includes(run.state) && <button onClick={() => window.lab.cancel(id)}>Cancel this scan</button>}
          <button onClick={() => window.lab.open(id, 'folder')}>Open results folder</button>
          {run.reportPath && done && <button onClick={() => window.lab.open(id, 'report')}>Open report</button>}
          <button className="link" onClick={async () => setCmd(cmd ? undefined : await window.lab.command(id))}>Technical details</button>
        </div>
        {cmd && (
          <pre className="mono">{cmd}{'\n\n'}Evidence: {run.config.roots.map((r) => r.path).join(', ')}{'\n'}Mappings: {run.config.mappings.map((m) => `${m.current} → ${m.original}`).join(', ') || 'none'}{'\n'}Excludes: {run.config.excludePaths.join(', ') || 'none'}{run.config.fileSizeLimit ? `\nFile size limit: ${run.config.fileSizeLimit} (reduces coverage)` : ''}</pre>
        )}
      </div>

      {done && clean && total === 0 && <div className="card ok">Completed with no findings and no scan issues.</div>}
      {done && !clean && run.state !== 'Failed' && run.state !== 'Cancelled' && run.state !== 'Interrupted' && total === 0 && (
        <div className="card err">No findings, but the scan reported issues — coverage may be incomplete. Not a clean result.</div>
      )}

      <div className="card">
        <h2>Findings <Counts r={run} /></h2>
        <div className="row">
          <input placeholder="Search message, path, module, rule…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select value={severity} onChange={(e) => setSeverity(e.target.value)}>
            <option value="all">All severities</option><option>Alert</option><option>Warning</option><option>Notice</option>
          </select>
        </div>
        <div className="hint">Showing {rows.length} of {filtered} matching · {total} total in this run</div>
        <table>
          <thead><tr><th>Level</th><th>Score</th><th>Object</th><th>Module</th><th>Message</th></tr></thead>
          <tbody>
            {rows.map((f) => (
              <>
                <tr key={f.seq} className="click" onClick={() => setOpen(open === f.seq ? null : f.seq)}>
                  <td className={`sev ${f.severity}`}>{f.severity}</td><td>{f.score ?? ''}</td>
                  <td className="cell mono">{f.path}</td><td>{f.module}</td>
                  <td>{f.message}{f.reasonCount > 1 && <span className="hint"> · {f.reasonCount} reasons</span>}</td>
                </tr>
                {open === f.seq && (
                  <tr key={`d${f.seq}`}><td colSpan={5}><FindingDetail f={f} /></td></tr>
                )}
              </>
            ))}
          </tbody>
        </table>
        {rows.length < filtered && <button onClick={() => setLimit(limit + PAGE)}>Show more</button>}
      </div>

      <div className="card">
        <h2>Scan issues {issues.length > 0 && <span className="err">({issues.length})</span>}</h2>
        {issues.length === 0 && <div className="hint">None reported.</div>}
        <table>
          <tbody>
            {issues.map((i) => (
              <tr key={i.seq}>
                <td className={i.level === 'Error' ? 'err' : 'Warning'}>{i.level}</td><td>{i.origin}</td><td>{i.module}</td>
                <td className="cell">{i.message}{i.detail && <div className="mono hint">{i.detail}</div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function FindingDetail({ f }: { f: FindingRow }) {
  const [raw, setRaw] = useState(false)
  const reasons: any[] = (f.raw as any)?.reasons ?? []
  return (
    <div>
      <div className="hint">{f.time}</div>
      {reasons.map((r, i) => (
        <div key={i} style={{ margin: '6px 0' }}>
          <strong>{r.signature?.rule_name ?? r.summary}</strong>
          {r.signature?.score != null && <span className="hint"> · score {r.signature.score}</span>}
          <div>{r.summary}</div>
          {(r.matched ?? []).map((m: any, k: number) => (
            <div key={k} className="mono hint">{m.field}: {typeof m.data?.data === 'string' ? m.data.data.slice(0, 300) : ''}</div>
          ))}
        </div>
      ))}
      <button className="link" onClick={() => setRaw(!raw)}>{raw ? 'Hide' : 'Show'} raw JSON</button>
      {raw && <pre className="mono">{JSON.stringify(f.raw, null, 2)}</pre>}
    </div>
  )
}
