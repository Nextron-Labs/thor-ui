import { useEffect, useState } from 'react'
import type { RunSummary } from '../shared/types'

export function elapsed(r: RunSummary, now: number) {
  if (!r.startedAt) return '–'
  const s = Math.max(0, Math.floor(((r.endedAt ? Date.parse(r.endedAt) : now) - Date.parse(r.startedAt)) / 1000))
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m ${String(s % 60).padStart(2, '0')}s`
}

export const isActive = (r: RunSummary) => ['Starting', 'Running', 'Finalizing', 'Cancelling'].includes(r.state)

export function useNow() {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

export function Counts({ r }: { r: RunSummary }) {
  return (
    <span className="counts">
      <span className="Alert">Alerts {r.counts.Alert}</span>
      <span className="Warning">Warnings {r.counts.Warning}</span>
      <span className="Notice">Notices {r.counts.Notice}</span>
    </span>
  )
}

export function Overview({ runs, open, onNew, thorOk }: { runs: RunSummary[]; open: (id: string) => void; onNew: () => void; thorOk: boolean }) {
  const now = useNow()
  if (runs.length === 0) {
    return (
      <div className="card">
        <h2>No scans yet</h2>
        <p>{thorOk ? 'Start a Lab scan of a mounted image or extracted directory.' : 'Select a THOR folder in Settings first.'}</p>
        {thorOk && (
          <button className="primary" onClick={onNew}>
            New scan
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="card">
      {runs.map((r) => {
        const extra = r.config.roots.length - 1
        return (
          <div className="run" key={r.config.id}>
            <div>
              <strong>{r.config.sourceHostname}</strong>
              <div className="hint">{new Date(r.config.createdAt).toLocaleString()}</div>
            </div>
            <div title={r.config.roots.map((x) => x.path).join('\n')}>
              <div className="path">
                <bdi>{r.config.roots[0]?.path}</bdi>
              </div>
              {extra > 0 && <div className="hint">+{extra} more evidence director{extra === 1 ? 'y' : 'ies'}</div>}
            </div>
            <div>
              <span className="badge">{r.state}</span>
              {r.partial && <span className="badge"> partial</span>}
              <div className="hint">{elapsed(r, now)}</div>
              {isActive(r) && <div className="bar" title="Progress not reported by scanner"><i /></div>}
            </div>
            <div>
              <Counts r={r} />
              <div className={r.issueCount ? 'err' : 'hint'}>{r.issueCount ? `${r.issueCount} scan issue(s)` : 'No scan issues'}</div>
            </div>
            <button onClick={() => open(r.config.id)}>Open</button>
          </div>
        )
      })}
    </div>
  )
}
