import { ArrowDown, ArrowUp, Eye, EyeOff, ListFilter, Radar, Search, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { formatCount, formatDateTimeZone, plural } from '../../../shared/format'
import type { RuleChangeResult, RuleDetail, RuleList, RuleRow, RunSummary, Severity } from '../../../shared/types'
import { navigate } from '../../lib/router'
import { isActive, totalFindings } from '../../lib/runs'
import { useAsync } from '../../lib/useAsync'
import { useTriage } from '../../lib/useTriage'
import { SevCount } from '../../ui/Badges'
import { Banner } from '../../ui/Banner'
import { BreakablePath } from '../../ui/BreakablePath'
import { Button } from '../../ui/Button'
import { CopyButton } from '../../ui/CopyButton'
import { EmptyState } from '../../ui/EmptyState'
import { EvidenceText } from '../../ui/EvidenceText'
import { Ic } from '../../ui/Ic'
import { bySeverityText } from './ExclusionFilters'

/**
 * The Matching rules tab: the findings of a scan seen from the rules that matched them. The rules are listed with their findings by level,
 * most findings first, so that noisy rules stand out; a rule can be deactivated here (its findings leave the list of findings when no rule
 * that is on matched them too), and its findings can be listed in the Findings tab.
 */

type Sort = 'name' | 'score' | 'findings' | 'Alert' | 'Warning' | 'Notice' | 'alone'
const DEFAULT_DIR: Record<Sort, 'asc' | 'desc'> = { name: 'asc', score: 'desc', findings: 'desc', Alert: 'desc', Warning: 'desc', Notice: 'desc', alone: 'desc' }
type Show = 'all' | 'off'

/** How the rules of a scan were looked at, kept while THOR UI runs (like the Findings tab's view). */
interface ViewState {
  search: string
  kind: string
  show: Show
  sort: Sort
  dir: 'asc' | 'desc'
  selected: string | null
}
const viewStates = new Map<string, ViewState>()

const LEVELS: Severity[] = ['Alert', 'Warning', 'Notice']

/** The rules of a scan, read again when the decisions change and, while findings arrive, at most once a second. */
function useRuleList(runId: string, findings: number, rev: number) {
  const [list, setList] = useState<RuleList | null>(null)
  const [error, setError] = useState<string>()
  const last = useRef(0)
  const current = useRef(runId)
  current.current = runId
  useEffect(() => {
    setList(null)
  }, [runId])
  useEffect(() => {
    const t = window.setTimeout(
      () => {
        last.current = Date.now()
        window.lab.rules(runId).then(
          (l) => {
            if (current.current !== runId) return
            setError(undefined)
            setList(l ?? null)
          },
          (e) => setError(String(e?.message ?? e))
        )
      },
      Math.max(0, 1000 - (Date.now() - last.current))
    )
    return () => window.clearTimeout(t)
  }, [runId, findings, rev])
  return { list, error }
}

function SortHead({ k, label, sort, dir, onSort, right, title, className }: { k: Sort; label: string; sort: Sort; dir: 'asc' | 'desc'; onSort(k: Sort): void; right?: boolean; title?: string; className?: string }) {
  const active = sort === k
  return (
    <th scope="col" aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={[right ? 'right' : '', className ?? ''].join(' ').trim() || undefined} title={title}>
      <button type="button" className={`sorthead${right ? ' right' : ''}`} data-active={active} onClick={() => onSort(k)}>
        {label}
        {active && <Ic as={dir === 'asc' ? ArrowUp : ArrowDown} size={12} />}
      </button>
    </th>
  )
}

/** "1 of them matched only this rule", "all of them", "none of them". */
const aloneText = (r: RuleRow) =>
  r.alone === r.findings ? (r.findings === 1 ? 'No other rule matched it.' : 'No other rule matched any of them.') : r.alone === 0 ? 'Every one of them was matched by another rule too.' : `${plural(r.alone, 'finding')} matched only this rule.`

interface Notice {
  id: number
  tone: 'info' | 'warning'
  text: ReactNode
  undo?: () => void | Promise<unknown>
}

export function RulesTab({ run }: { run: RunSummary }) {
  const id = run.config.id
  const total = totalFindings(run)
  const triage = useTriage(id, total)
  const { deactivateRules, activateRules } = triage
  const rev = triage.state?.rev ?? 0
  const { list, error } = useRuleList(id, total, rev)

  const [saved] = useState(() => viewStates.get(id))
  const [search, setSearch] = useState(saved?.search ?? '')
  const [kind, setKind] = useState(saved?.kind ?? '')
  const [show, setShow] = useState<Show>(saved?.show ?? 'all')
  const [sort, setSort] = useState<Sort>(saved?.sort ?? 'findings')
  const [dir, setDir] = useState<'asc' | 'desc'>(saved?.dir ?? 'desc')
  const [selected, setSelected] = useState<string | null>(saved?.selected ?? null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    viewStates.set(id, { search, kind, show, sort, dir, selected })
  })
  const tableRef = useRef<HTMLTableSectionElement>(null)

  const rules = list?.rules ?? []
  const kinds = useMemo(() => [...new Set(rules.map((r) => r.kind))].sort(), [rules])
  const offCount = rules.filter((r) => r.off).length
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    const out = rules.filter((r) => (!kind || r.kind === kind) && (show === 'all' || r.off) && (!q || r.name.toLowerCase().includes(q) || r.kind.toLowerCase().includes(q)))
    const value = (r: RuleRow): number | string =>
      sort === 'name' ? r.name : sort === 'score' ? (r.score ?? -1) : sort === 'findings' ? r.findings : sort === 'alone' ? r.alone : r.bySeverity[sort]
    const sign = dir === 'asc' ? 1 : -1
    return out.sort((a, b) => {
      const x = value(a)
      const y = value(b)
      const c = typeof x === 'string' ? x.localeCompare(y as string, undefined, { sensitivity: 'base', numeric: true }) : x - (y as number)
      // Ties: most findings first, then by name, so the order does not jump.
      return sign * c || b.findings - a.findings || a.name.localeCompare(b.name)
    })
  }, [rules, kind, show, search, sort, dir])
  const sel = selected ? rules.find((r) => r.key === selected) : undefined

  const onSort = (k: Sort) => {
    if (k === sort) setDir(dir === 'asc' ? 'desc' : 'asc')
    else {
      setSort(k)
      setDir(DEFAULT_DIR[k])
    }
  }

  const say = useCallback((n: Omit<Notice, 'id'>) => setNotice({ ...n, id: Date.now() }), [])

  /** Deactivates a rule, or activates it again, and says what that did to the list of findings, with a way back. */
  const toggle = useCallback(
    async (r: RuleRow) => {
      setBusy(r.key)
      let res: RuleChangeResult
      try {
        res = r.off ? await activateRules([r.key]) : await deactivateRules([{ key: r.key }])
      } finally {
        setBusy(null)
      }
      if (!res.ok) return say({ tone: 'warning', text: res.error ?? 'The rule could not be changed.' })
      const n = res.findings ?? 0
      const levels = res.bySeverity ? bySeverityText(res.bySeverity) : ''
      const name = <code className="xquote">{r.name}</code>
      if (r.off) {
        const was = r.off
        say({
          tone: 'info',
          text: (
            <>
              Showing the matches of {name} again. {n > 0 ? `${plural(n, 'finding')} ${n === 1 ? 'is' : 'are'} listed again${levels ? ` (${levels})` : ''}.` : 'No finding came back: a filter hides them, or they are relevant and were listed all along.'}
            </>
          ),
          undo: () => deactivateRules([{ key: r.key, createdAt: was }])
        })
      } else {
        const shared = res.shared ?? 0
        const partial = res.partial ?? 0
        const kept = res.kept ?? 0
        say({
          tone: (res.bySeverity?.Alert ?? 0) > 0 ? 'warning' : 'info',
          text: (
            <>
              Hid the matches of {name}. {n > 0 ? `That hides ${plural(n, 'finding')}${levels ? ` (${levels})` : ''}.` : 'That hides no finding now.'}
              {shared > 0 && ` ${plural(shared, 'finding')} ${shared === 1 ? 'stays' : 'stay'} in the list: another rule matched ${shared === 1 ? 'it' : 'them'} too, and its matches are not hidden.`}
              {partial > 0 && ` ${plural(partial, 'finding')} ${partial === 1 ? 'stays' : 'stay'} in the list: THOR logged only some of ${partial === 1 ? 'its' : 'their'} reasons.`}
              {kept > 0 && ` ${plural(kept, 'relevant finding')} ${kept === 1 ? 'stays' : 'stay'} in the list.`}
              {isActive(run.state) ? ' Its matches that arrive are hidden too.' : ''}
            </>
          ),
          undo: () => activateRules([r.key])
        })
      }
    },
    [activateRules, deactivateRules, say, run.state]
  )

  const showFindings = (key: string) => navigate({ name: 'run', id, tab: 'findings', rule: key })

  /** Up and Down move from rule to rule in the list (the name of each is a button). */
  const onKeys = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const i = shown.findIndex((r) => r.key === selected)
    const n = e.key === 'ArrowDown' ? Math.min(shown.length - 1, i + 1) : Math.max(0, i - 1)
    if (n < 0 || n === i) return
    e.preventDefault()
    setSelected(shown[n].key)
    window.requestAnimationFrame(() => tableRef.current?.querySelectorAll<HTMLElement>('.rname')[n]?.focus())
  }

  if (!list && !error) return <section className="rules" aria-label="Matching rules" aria-busy="true" />
  if (error && !list) {
    return (
      <section className="rules" aria-label="Matching rules">
        <Banner tone="error" title="The rules could not be read">
          {error}
        </Banner>
      </section>
    )
  }
  if (rules.length === 0) {
    return (
      <section className="rules" aria-label="Matching rules">
        <EmptyState icon={Radar} title={isActive(run.state) ? 'No rule has matched yet' : 'No rule matched'}>
          {isActive(run.state) ? 'The rules that match appear here as THOR reports findings, with their findings counted.' : 'This scan has no findings, so no rule matched anything.'}
        </EmptyState>
      </section>
    )
  }

  return (
    <section className="rules" aria-label="Matching rules">
      <div className="fbar">
        <div className="searchbox fbar__search">
          <Ic as={Search} size={16} />
          <input className="input input--sm" type="search" aria-label="Search rules" placeholder="Search rule name or type" value={search} onChange={(e) => setSearch(e.target.value)} style={{ height: 28 }} />
        </div>
        {kinds.length > 1 && (
          <select className="select select--sm" style={{ width: 160 }} aria-label="Filter by type of rule" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">All types</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        )}
        {(offCount > 0 || show === 'off') && (
          <button type="button" className="chip" aria-pressed={show === 'off'} title="List only the rules whose matches you hid" onClick={() => setShow(show === 'off' ? 'all' : 'off')}>
            <Ic as={EyeOff} size={14} />
            Matches hidden
            <span className="n">{formatCount(offCount)}</span>
          </button>
        )}
        <span className="fbar__count" role="status">
          {shown.length === rules.length ? plural(rules.length, 'rule') : `${formatCount(shown.length)} of ${plural(rules.length, 'rule')}`} · {plural(list?.findings ?? 0, 'finding')}
        </span>
      </div>
      <p className="meta rules__intro">
        Hide the matches of a noisy rule to take its findings out of the list. A finding leaves the list only when the matches of every rule that matched it are hidden, and one you marked relevant stays. THOR’s log is not changed.
      </p>
      {notice && (
        <div className="fnew" key={notice.id}>
          <Banner
            tone={notice.tone}
            actions={
              <>
                {notice.undo && (
                  <Button
                    size="sm"
                    onClick={async () => {
                      const u = notice.undo
                      setNotice(null)
                      await u?.()
                    }}
                  >
                    Undo
                  </Button>
                )}
                <Button variant="ghost" size="sm" iconOnly icon={X} aria-label="Dismiss" onClick={() => setNotice(null)} />
              </>
            }
          >
            {notice.text}
          </Banner>
        </div>
      )}
      <div className="fbody">
        <div className="rules__scroll">
          {shown.length === 0 ? (
            <EmptyState
              icon={ListFilter}
              title="No rule matches the search"
              actions={
                <Button
                  onClick={() => {
                    setSearch('')
                    setKind('')
                    setShow('all')
                  }}
                >
                  Reset view
                </Button>
              }
            >
              Nothing in this scan matches the search, the type or the Matches hidden chip.
            </EmptyState>
          ) : (
            <table className="table rtable" onKeyDown={onKeys}>
              <caption className="sr-only">Rules that matched findings of this scan</caption>
              <colgroup>
                <col />
                <col className="rtable__num rtable__score" />
                <col className="rtable__num" />
                <col className="rtable__sev" />
                <col className="rtable__sev" />
                <col className="rtable__sev" />
                <col className="rtable__num rtable__alone" />
                <col className="rtable__act" />
              </colgroup>
              <thead>
                <tr>
                  <SortHead k="name" label="Rule" sort={sort} dir={dir} onSort={onSort} />
                  <SortHead k="score" label="Score" sort={sort} dir={dir} onSort={onSort} right className="rtable__score" title="The rule’s own score (the highest, when its findings differ)" />
                  <SortHead k="findings" label="Findings" sort={sort} dir={dir} onSort={onSort} right title="Findings the rule matched, hidden and relevant ones included" />
                  <SortHead k="Alert" label="Alerts" sort={sort} dir={dir} onSort={onSort} right />
                  <SortHead k="Warning" label="Warnings" sort={sort} dir={dir} onSort={onSort} right />
                  <SortHead k="Notice" label="Notices" sort={sort} dir={dir} onSort={onSort} right />
                  <SortHead k="alone" label="Only rule" sort={sort} dir={dir} onSort={onSort} right title="Findings no other rule matched: the ones that hiding its matches takes out of the list on its own" />
                  <th scope="col">
                    <span className="sr-only">Hide or show matches</span>
                  </th>
                </tr>
              </thead>
              <tbody ref={tableRef}>
                {shown.map((r) => (
                  <tr key={r.key} aria-selected={r.key === selected} data-off={r.off ? true : undefined} onClick={() => setSelected(r.key)}>
                    <td>
                      <button type="button" className="rname" aria-label={`${r.name}, ${r.kind}${r.off ? ', matches hidden' : ''}. Show details`} onClick={() => setSelected(r.key)}>
                        <span className="rname__name mono" title={r.name}>
                          <EvidenceText value={r.name} />
                        </span>
                        <span className="rname__kind">
                          {r.kind}
                          {r.off && (
                            <span className="badge badge--outline rname__off">
                              <Ic as={EyeOff} size={12} />
                              Matches hidden
                            </span>
                          )}
                        </span>
                      </button>
                    </td>
                    <td className="num right rtable__score">{r.score === undefined ? '–' : r.scoreMin !== undefined ? `${r.scoreMin}–${r.score}` : r.score}</td>
                    <td className="num right">
                      <strong>{formatCount(r.findings)}</strong>
                    </td>
                    {LEVELS.map((l) => (
                      <td key={l} className="num right">
                        <SevCount severity={l} count={r.bySeverity[l]} />
                      </td>
                    ))}
                    <td className="num right">{formatCount(r.alone)}</td>
                    <td className="right">
                      <Button
                        size="sm"
                        variant={r.off ? 'secondary' : 'ghost'}
                        icon={r.off ? Eye : EyeOff}
                        loading={busy === r.key}
                        aria-label={`${r.off ? 'Show the matches of' : 'Hide the matches of'} ${r.name}`}
                        title={r.off ? 'Show the matches of this rule again: its findings are listed again' : 'Hide the matches of this rule: its findings leave the list, except those another rule matched too whose matches are not hidden'}
                        onClick={(e) => {
                          e.stopPropagation()
                          void toggle(r)
                        }}
                      >
                        <span className="rtable__actlabel">{r.off ? 'Show matches' : 'Hide matches'}</span>
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {sel && <RulePanel runId={id} rule={sel} rev={rev} findings={total} busy={busy === sel.key} onToggle={() => void toggle(sel)} onShowFindings={() => showFindings(sel.key)} onSelect={setSelected} onClose={() => setSelected(null)} />}
      </div>
    </section>
  )
}

/** One rule beside the list: what it says about itself, its findings in numbers and places, the rules that matched them too. */
function RulePanel({
  runId,
  rule,
  rev,
  findings,
  busy,
  onToggle,
  onShowFindings,
  onSelect,
  onClose
}: {
  runId: string
  rule: RuleRow
  rev: number
  findings: number
  busy: boolean
  onToggle(): void
  onShowFindings(): void
  onSelect(key: string): void
  onClose(): void
}) {
  const d = useAsync(() => window.lab.rule(runId, rule.key), [runId, rule.key, rev, findings])
  const detail: RuleDetail | undefined = d.data && d.data.row.key === rule.key ? d.data : undefined
  const r = detail?.row ?? rule
  const e = detail?.effect
  const showHidden = () => navigate({ name: 'run', id: runId, tab: 'findings', rule: rule.key })
  return (
    <aside className="dpanel rpanel" aria-label="Rule details" onKeyDown={(ev) => ev.key === 'Escape' && onClose()}>
      <div className="dpanel__head">
        <div className="dpanel__top">
          <span className="dpanel__tags">
            <span className="badge">{r.kind}</span>
            {r.score !== undefined && (
              <span className="badge num" title="The rule’s own score">
                Score {r.scoreMin !== undefined ? `${r.scoreMin}–${r.score}` : r.score}
              </span>
            )}
          </span>
          <span className="dpanel__actions">
            <Button size="sm" icon={ListFilter} onClick={onShowFindings} title="List the findings of this rule in the Findings tab">
              Show findings
            </Button>
            <Button size="sm" icon={r.off ? Eye : EyeOff} loading={busy} onClick={onToggle} title={r.off ? 'Show the matches of this rule again' : 'Hide the matches of this rule'}>
              {r.off ? 'Show matches' : 'Hide matches'}
            </Button>
            <CopyButton text={r.name} label="Copy rule name" />
            <Button variant="ghost" size="sm" iconOnly icon={X} aria-label="Close details" onClick={onClose} />
          </span>
        </div>
        <div className="dpanel__title mono">
          <EvidenceText value={r.name} />
        </div>
        <div className="dpanel__sub">
          {plural(r.findings, 'finding')}
          {r.findings > 0 && `: ${bySeverityText(r.bySeverity)}`}
        </div>
        {r.off && (
          <p className="dpanel__note dpanel__note--hidden">
            <Ic as={EyeOff} size={14} />
            <span>
              Matches hidden since {formatDateTimeZone(r.off)}. {r.hides > 0 ? `${plural(r.hides, 'finding')} ${r.hides === 1 ? 'is' : 'are'} hidden with it.` : 'That hides no finding.'}{' '}
              {r.hides > 0 && (
                <button type="button" className="linkbtn" onClick={showHidden}>
                  <Ic as={Eye} size={12} /> Look at them
                </button>
              )}
            </span>
          </p>
        )}
      </div>
      <div className="dpanel__body">
        {d.error && <p className="status status--err">{d.error}</p>}
        <section className="dsection" aria-label="What hiding its matches does">
          <h3 className="h2">{r.off ? 'What hiding its matches does' : 'If you hide its matches'}</h3>
          <p className="rpanel__text">{aloneText(r)}</p>
          {e && (
            <ul className="rpanel__effect">
              <li>
                <strong>{plural(e.hides, 'finding')}</strong> {r.off ? (e.hides === 1 ? 'is' : 'are') : e.hides === 1 ? 'leaves' : 'leave'} the list{r.off ? ' (hidden)' : ''}
                {e.hides > 0 ? `: ${bySeverityText(e.bySeverity)}` : ''}.
              </li>
              {e.shared > 0 && (
                <li>
                  {plural(e.shared, 'finding')} {e.shared === 1 ? 'stays' : 'stay'}: another rule matched {e.shared === 1 ? 'it' : 'them'} too, and its matches are not hidden.
                </li>
              )}
              {e.kept > 0 && (
                <li>
                  {plural(e.kept, 'relevant finding')} {e.kept === 1 ? 'stays' : 'stay'}: relevant findings are never hidden.
                </li>
              )}
              {e.filtered > 0 && (
                <li>
                  {plural(e.filtered, 'finding')} {e.filtered === 1 ? 'is' : 'are'} hidden by a text filter already.
                </li>
              )}
              {e.partial > 0 && (
                <li>
                  {plural(e.partial, 'finding')} {e.partial === 1 ? 'stays' : 'stay'}: THOR logged only some of {e.partial === 1 ? 'its' : 'their'} reasons, so the other rules are not known.
                </li>
              )}
            </ul>
          )}
          {!r.off && e && e.bySeverity.Alert + e.bySeverity.Warning > 0 && (
            <Banner tone="warning">
              It would hide {bySeverityText({ ...e.bySeverity, Notice: 0 })}. Look at them before you hide its matches: a noisy rule can also match the one file that matters.
            </Banner>
          )}
          {!r.off && e && e.bySeverity.Alert + e.bySeverity.Warning === 0 && r.bySeverity.Alert + r.bySeverity.Warning > 0 && (
            <p className="meta rpanel__label">
              None of its {bySeverityText({ ...r.bySeverity, Notice: 0 })} would be hidden: they stay in the list for the reasons above.
            </p>
          )}
        </section>
        {detail && (detail.places.length > 0 || detail.noPlace > 0) && (
          <section className="dsection" aria-label="Where its findings are">
            <h3 className="h2">Where its findings are</h3>
            {detail.places.length > 0 && (
              <ul className="rpanel__list">
                {detail.places.map((p) => (
                  <li key={p.place}>
                    <span className="mono rpanel__place">
                      <BreakablePath value={p.place} />
                    </span>
                    <span className="num rpanel__n">{formatCount(p.n)}</span>
                  </li>
                ))}
              </ul>
            )}
            {detail.placeCount > detail.places.length && <p className="meta">and {plural(detail.placeCount - detail.places.length, 'more folder')}</p>}
            {detail.noPlace > 0 && (
              <p className="meta">
                {detail.noPlace === detail.row.findings ? (detail.noPlace === 1 ? 'Its finding has' : `All ${formatCount(detail.noPlace)} of its findings have`) : `${plural(detail.noPlace, 'finding')} ${detail.noPlace === 1 ? 'has' : 'have'}`} no path in THOR’s log (a log
                line whose file THOR did not log, an event log entry, a registry value). The modules below say where they come from.
              </p>
            )}
          </section>
        )}
        {detail && detail.also.length > 0 && (
          <section className="dsection" aria-label="Rules that matched the same findings">
            <h3 className="h2">Also matched the same findings</h3>
            <ul className="rpanel__list">
              {detail.also.map((o) => (
                <li key={o.key}>
                  <button type="button" className="linkbtn rpanel__rule" onClick={() => onSelect(o.key)} title={`${o.kind}. Show this rule`}>
                    <span className="mono">
                      <EvidenceText value={o.name} />
                    </span>
                    {o.off && <span className="badge badge--outline">Matches hidden</span>}
                  </button>
                  <span className="num rpanel__n">{formatCount(o.n)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {detail && (detail.modules.length > 1 || (detail.noPlace > 0 && detail.modules.length > 0)) && (
          <section className="dsection" aria-label="Modules">
            <h3 className="h2">Modules</h3>
            <p>{detail.modules.map((m) => `${m.name} (${formatCount(m.n)})`).join(', ')}</p>
          </section>
        )}
        {detail && (
          <section className="dsection" aria-label="About the rule">
            <h3 className="h2">About the rule</h3>
            {detail.description ? (
              <p className="rpanel__text">
                <EvidenceText value={detail.description} />
              </p>
            ) : (
              <p className="muted">THOR’s log has no description of this rule.</p>
            )}
            {(detail.author || detail.date) && (
              <p className="meta">
                <EvidenceText value={[detail.author, detail.date].filter(Boolean).join(' · ')} />
              </p>
            )}
            {detail.id && (
              <p className="meta mono">
                <EvidenceText value={detail.id} />
              </p>
            )}
            {detail.tags.length > 0 && (
              <div className="reason__tags">
                {detail.tags.map((t) => (
                  <span key={t} className="badge badge--outline mono">
                    <EvidenceText value={t} />
                  </span>
                ))}
              </div>
            )}
            {detail.falsePositives.length > 0 && (
              <>
                <p className="meta rpanel__label">The rule says it can also match</p>
                <ul className="rpanel__fp">
                  {detail.falsePositives.map((f, i) => (
                    <li key={i}>
                      <EvidenceText value={f} />
                    </li>
                  ))}
                </ul>
              </>
            )}
            {detail.references.length > 0 && (
              <ul className="reason__refs" aria-label="References">
                {detail.references.map((ref, k) => (
                  <li key={k} className="meta mono">
                    <span>
                      <EvidenceText value={ref} />
                    </span>
                    <CopyButton text={ref} label="Copy reference" />
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </aside>
  )
}
