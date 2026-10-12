import { useState } from 'react'
import type { PathMapping, Settings, TargetOs } from '../shared/types'

interface Issue {
  field: string
  message: string
}

export function NewScan({ settings, onStarted }: { settings: Settings; onStarted: (id: string) => void }) {
  const [host, setHost] = useState('')
  const [roots, setRoots] = useState<string[]>([''])
  const [mappings, setMappings] = useState<PathMapping[]>([])
  const [targetOs, setTargetOs] = useState<TargetOs>('auto')
  const [advanced, setAdvanced] = useState(false)
  const [threads, setThreads] = useState(Math.max(1, Math.floor(settings.threadBudget / settings.maxConcurrent)))
  const [sizeLimit, setSizeLimit] = useState('')
  const [excludes, setExcludes] = useState('')
  const [audit, setAudit] = useState(false)
  const [issues, setIssues] = useState<Issue[]>([])
  const [busy, setBusy] = useState(false)

  const pick = async (i: number) => {
    const p = await window.lab.pickFolder('Evidence directory')
    if (p) setRoots(roots.map((r, j) => (j === i ? p : r)))
  }
  const draft = () => ({
    sourceHostname: host,
    roots: roots.filter((r) => r.trim()),
    mappings: mappings.filter((m) => m.current.trim() || m.original.trim()),
    targetOs,
    threads,
    fileSizeLimit: sizeLimit.trim() || undefined,
    excludePaths: excludes.split('\n').map((s) => s.trim()).filter(Boolean),
    auditTrail: audit
  })
  const start = async () => {
    setBusy(true)
    const r = await window.lab.start(draft())
    setBusy(false)
    if (r.summary) onStarted(r.summary.config.id)
    else setIssues(r.issues)
  }
  const err = (f: string) => issues.filter((i) => i.field === f).map((i, k) => <div key={k} className="err">{i.message}</div>)

  return (
    <div>
      <div className="card">
        <h2>Evidence</h2>
        <label className="f">Source host name or evidence label</label>
        <div className="hint">Written into this run's results. The workstation's own name is never used.</div>
        <div className="row"><input value={host} onChange={(e) => setHost(e.target.value)} placeholder="e.g. WKS001" /></div>
        {err('sourceHostname')}

        <label className="f">Evidence directories to scan</label>
        <div className="hint">Everything inside these folders is scanned. Use a read-only mount where possible.</div>
        {roots.map((r, i) => (
          <div className="row" key={i}>
            <input value={r} onChange={(e) => setRoots(roots.map((x, j) => (j === i ? e.target.value : x)))} placeholder="Folder to scan" />
            <button onClick={() => pick(i)}>Choose…</button>
            {roots.length > 1 && <button onClick={() => setRoots(roots.filter((_, j) => j !== i))}>Remove</button>}
          </div>
        ))}
        <button onClick={() => setRoots([...roots, ''])}>Add another evidence directory</button>
        {err('roots')}
      </div>

      <div className="card">
        <h2>Original locations (optional)</h2>
        <div className="hint">
          Tells THOR where the accessible folder lived on the source system, so paths in the findings read C:\… or /… . A mapping only translates paths; it
          never adds a folder to the scan.
        </div>
        {mappings.length === 0 && <div className="hint">No mapping — findings show the paths as mounted.</div>}
        {mappings.map((m, i) => (
          <div className="row" key={i}>
            <select value={m.current} onChange={(e) => setMappings(mappings.map((x, j) => (j === i ? { ...x, current: e.target.value } : x)))}>
              <option value="">Accessible folder…</option>
              {roots.filter(Boolean).map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <span>was</span>
            <input value={m.original} placeholder="C:\ or /" style={{ flex: '0 0 120px' }} onChange={(e) => setMappings(mappings.map((x, j) => (j === i ? { ...x, original: e.target.value } : x)))} />
            <button onClick={() => setMappings(mappings.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
        <button onClick={() => setMappings([...mappings, { current: roots.find(Boolean) ?? '', original: '' }])}>Add original location</button>
        {err('mappings')}
      </div>

      <div className="card">
        <h2>Results</h2>
        <div className="row"><span className="mono">{settings.resultsDir}</span></div>
        <div className="hint">Each run gets its own subfolder automatically.</div>
        {err('outputDir')}
      </div>

      <div className="card">
        <button className="link" onClick={() => setAdvanced(!advanced)}>{advanced ? '▾' : '▸'} Advanced</button>
        {advanced && (
          <div>
            <label className="f">Source operating system</label>
            <select value={targetOs} onChange={(e) => setTargetOs(e.target.value as TargetOs)}>
              <option value="auto">Detect from original locations</option>
              <option value="Windows">Windows</option>
              <option value="Linux">Linux</option>
            </select>
            <label className="f">Threads for this scan</label>
            <input type="number" min={1} max={256} value={threads} onChange={(e) => setThreads(Number(e.target.value))} />
            <div className="hint">Lab mode would otherwise use every core. Budget: {settings.threadBudget} threads across all running scans.</div>
            <label className="f">File size limit</label>
            <input value={sizeLimit} onChange={(e) => setSizeLimit(e.target.value)} placeholder="Default (Lab mode), e.g. 200MB" />
            <div className="hint">Files above the limit are skipped. A lower value reduces coverage and is recorded with the run.</div>
            <label className="f">Exclude paths (regular expressions, one per line)</label>
            <textarea rows={3} style={{ width: '100%' }} value={excludes} onChange={(e) => setExcludes(e.target.value)} />
            <div className="hint">Matched against the original (remapped) path. Excluded paths are recorded with the run.</div>
            <label className="f"><input type="checkbox" checked={audit} onChange={(e) => setAudit(e.target.checked)} /> Write audit trail</label>
            <div className="hint">Records every assessment including clean files. Produces a large additional file.</div>
          </div>
        )}
      </div>

      <button className="primary" disabled={busy} onClick={start}>Start scan</button>
    </div>
  )
}
