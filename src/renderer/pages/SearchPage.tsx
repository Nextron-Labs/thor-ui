import { Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { CrossScanQuery, CrossScanResult, Severity } from '../../shared/types'
import { formatCount, formatShortDateTime, plural } from '../../shared/format'
import { cleanError } from '../lib/hooks'
import { hrefFor } from '../lib/router'
import { useLab } from '../lib/store'
import { SeverityBadge } from '../ui/Badges'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { EvidenceText } from '../ui/EvidenceText'
import { Checkbox, Field } from '../ui/Field'

// Keep the search in this app session when following a result and returning to Search.
let remembered: { query: CrossScanQuery; selected: boolean; result?: CrossScanResult; page: number; scroll?: number } | undefined
const PAGE_SIZE = 100

export function SearchPage() {
  const { runs } = useLab()
  const [text, setText] = useState(remembered?.query.text ?? '')
  const [severity, setSeverity] = useState<Severity | 'all'>(remembered?.query.severity ?? 'all')
  const [archived, setArchived] = useState(remembered?.query.includeArchived ?? false)
  const [hidden, setHidden] = useState(remembered?.query.includeHidden ?? true)
  const [selected, setSelected] = useState(remembered?.selected ?? false)
  const [ids, setIds] = useState<string[]>(remembered?.query.runIds ?? [])
  const [result, setResult] = useState(remembered?.result)
  const [page, setPage] = useState(remembered?.page ?? 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [scopeFilter, setScopeFilter] = useState('')
  const request = useRef(0)
  // Scans that were deleted since they were chosen are dropped from the choice; archived ones stay chosen but are only searched when
  // archived scans are included (audit L-70: "0 matches in 0 searched scans" with a choice of scans that were gone).
  useEffect(() => setIds((prev) => prev.filter((id) => runs.some((r) => r.config.id === id))), [runs])
  const inScope = ids.filter((id) => runs.some((r) => r.config.id === id && (archived || !r.archivedAt)))
  const query: CrossScanQuery = { text, severity, includeArchived: archived, includeHidden: hidden, ...(selected ? { runIds: inScope } : {}) }
  // Field by field: the main process hands the query back in an order of its own, so comparing the two as text said "Options
  // changed" after every search of selected scans.
  const sameQuery = (a: CrossScanQuery, b: CrossScanQuery) =>
    a.text === b.text &&
    (a.severity ?? 'all') === (b.severity ?? 'all') &&
    !!a.includeArchived === !!b.includeArchived &&
    (a.includeHidden !== false) === (b.includeHidden !== false) &&
    JSON.stringify(a.runIds ?? null) === JSON.stringify(b.runIds ?? null)
  const queryChanged = result && !sameQuery(query, result.query)
  useEffect(() => { remembered = { ...remembered, query: { text, severity, includeArchived: archived, includeHidden: hidden, ...(selected ? { runIds: ids } : {}) }, selected, result, page } }, [text, severity, archived, hidden, selected, ids, result, page])
  // Back from a result, the list is where it was (the window starts every page at the top; this comes after that).
  useEffect(() => {
    const main = document.getElementById('main')
    const at = remembered?.scroll
    const t = at ? window.setTimeout(() => main?.scrollTo(0, at), 0) : undefined
    return () => {
      if (t) window.clearTimeout(t)
      if (remembered && main) remembered.scroll = main.scrollTop
      request.current++
    }
  }, [])
  const search = async () => {
    const current = ++request.current
    setBusy(true); setError('')
    try {
      const value = await window.lab.searchRuns(query)
      if (current === request.current) { setResult(value); setPage(0) }
    } catch (e) { if (current === request.current) setError(cleanError(e)) }
    finally { if (current === request.current) setBusy(false) }
  }
  const pages = Math.ceil((result?.rows.length ?? 0) / PAGE_SIZE)
  return <div className="page cross-search">
    <div className="page-head"><h1 className="h1">Search across scans</h1></div>
    <p className="muted">Search paths, rule names, messages and file hashes in loaded scan findings. Words are combined with AND; matching ignores case. Hash searches need at least eight characters.</p>
    <form className="cross-search-form" onSubmit={e => { e.preventDefault(); void search() }}>
      <Field label="Search text">{p => <input {...p} className="input" type="search" minLength={2} maxLength={512} required value={text} onChange={e => setText(e.target.value)} placeholder="Hash, rule name, path or text" />}</Field>
      <Field label="Severity">{p => <select {...p} className="input" value={severity} onChange={e => setSeverity(e.target.value as Severity | 'all')}><option value="all">All levels</option><option>Alert</option><option>Warning</option><option>Notice</option></select>}</Field>
      <Button type="submit" variant="primary" icon={Search} disabled={busy || text.trim().length < 2 || (selected && inScope.length === 0)}>{busy ? 'Searching…' : 'Search'}</Button>
    </form>
    <div className="search-options">
      <Checkbox checked={archived} onChange={setArchived} label="Include archived scans" />
      <Checkbox checked={hidden} onChange={setHidden} label="Include findings hidden by triage filters" />
      <Checkbox checked={selected} onChange={setSelected} label="Search selected scans only" />
    </div>
    {selected && <fieldset className="search-scope"><legend>Select scans</legend>
      {/* With many scans, a filter by host name, id or date; each scan says when it was made (audit L-70). */}
      {runs.length > 8 && <input className="input search-scope__filter" type="search" aria-label="Filter the scans" placeholder="Filter by host name, scan id or date" value={scopeFilter} onChange={e => setScopeFilter(e.target.value)} />}
      {runs.filter(r => archived || !r.archivedAt).filter(r => !scopeFilter.trim() || `${r.config.sourceHostname} ${r.config.id} ${formatShortDateTime(r.config.createdAt)}`.toLowerCase().includes(scopeFilter.trim().toLowerCase())).map(r => <Checkbox key={r.config.id} checked={ids.includes(r.config.id)} onChange={on => setIds(previous => on ? [...previous, r.config.id] : previous.filter(id => id !== r.config.id))} label={`${r.config.sourceHostname} · ${formatShortDateTime(r.config.createdAt)} · ${r.config.id} · ${r.state}${r.archivedAt ? ' · Archived' : ''}`} />)}
      {inScope.length === 0 && <p className="meta">{ids.length > 0 ? 'The chosen scans are archived: include archived scans, or choose others.' : 'Select at least one scan.'}</p>}
    </fieldset>}
    {error && <Banner tone="error">{error}</Banner>}
    {result && <>
      <div className="search-summary" role="status">{formatCount(result.matched)} matches in {formatCount(result.scansSearched)} searched scans. Snapshot: {formatShortDateTime(result.searchedAt)}. Search again to include new findings.</div>
      {queryChanged && <Banner tone="info">Options changed. Press Search to update these results.</Banner>}
      {result.truncated && <Banner tone="warning">Showing the first 5,000 matches, newest scans first. Narrow your search to inspect the remaining matches.</Banner>}
      {result.rows.length === 0 ? <p className="muted">No matching findings in this search scope.</p> : <>
        <div className="search-table-wrap"><table className="search-results"><thead><tr><th>Scan</th><th>Level</th><th>Finding</th><th>Rule</th><th>Visibility</th></tr></thead><tbody>
          {result.rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(row => <tr key={`${row.runId}:${row.key}:${row.finding.seq}`}>
            <td>{row.hostname}<div className="meta">{row.runId} · {row.state}{row.archived ? ' · Archived' : ''}</div></td>
            <td><SeverityBadge severity={row.finding.severity} />{row.finding.score !== undefined && <div className="meta">Score {row.finding.score}</div>}</td>
            <td><a href={hrefFor({ name: 'run', id: row.runId, tab: 'findings', finding: row.finding.seq, findingKey: row.key })}><EvidenceText value={row.finding.name} /></a><div className="meta"><EvidenceText value={row.finding.path ?? row.finding.dir} /></div><div><EvidenceText value={row.finding.message} /></div>{row.matchedHash && <div className="meta">Found in the hash <span className="mono">{row.matchedHash}</span></div>}</td>
            <td>{row.finding.topRule ? <EvidenceText value={row.finding.topRule} /> : row.finding.module}<div className="meta">{plural(row.finding.reasonCount, 'reason')}</div></td>
            <td>{row.hidden ? 'Hidden by triage' : row.finding.relevant ? 'Relevant' : 'Visible'}</td>
          </tr>)}
        </tbody></table></div>
        {pages > 1 && <nav className="search-pagination" aria-label="Search result pages"><Button disabled={page === 0} onClick={() => setPage(p => p - 1)}>Previous</Button><span>Page {page + 1} of {pages}</span><Button disabled={page >= pages - 1} onClick={() => setPage(p => p + 1)}>Next</Button></nav>}
      </>}
    </>}
    {!result && !busy && <p className="meta">Choose all scans or a selection, then search. Searches cover indexed findings, not every clean file in an audit trail.</p>}
  </div>
}
