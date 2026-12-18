import { ChevronLeft, ChevronRight, Eye, EyeOff, ListFilter, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { formatCount } from '../../../shared/format'
import { useAsync } from '../../lib/useAsync'
import { Button } from '../../ui/Button'
import { CopyButton } from '../../ui/CopyButton'
import { EvidenceText } from '../../ui/EvidenceText'
import { Ic } from '../../ui/Ic'

const PAGE = 20

/**
 * Every reason of a finding, searchable and paged. A finding with thousands of reasons is read in windows of
 * 20, so the panel stays responsive while nothing is dropped.
 */
export function ReasonsList({
  runId,
  seq,
  total,
  rev,
  onRule
}: {
  runId: string
  seq: number
  total: number
  /** The revision of the decisions: a rule deactivated or activated changes what the reasons say about it. */
  rev?: number
  onRule?(key: string, action: 'show' | 'off' | 'on'): void
}) {
  const [input, setInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const top = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setInput('')
    setSearch('')
    setPage(0)
  }, [runId, seq])
  useEffect(() => {
    const t = window.setTimeout(() => {
      setSearch(input)
      setPage(0)
    }, 250)
    return () => window.clearTimeout(t)
  }, [input])

  const r = useAsync(() => window.lab.reasons(runId, seq, { search, offset: page * PAGE, limit: PAGE }), [runId, seq, search, page, rev])
  const filtered = r.data?.filtered ?? total
  const pages = Math.max(1, Math.ceil(filtered / PAGE))
  const from = filtered === 0 ? 0 : page * PAGE + 1
  const to = Math.min(filtered, (page + 1) * PAGE)
  const go = (p: number) => {
    setPage(p)
    top.current?.scrollIntoView({ block: 'start' })
  }

  return (
    <div ref={top} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="searchbox">
        <Ic as={Search} size={16} />
        <input className="input" type="search" aria-label="Search reasons" placeholder="Search rule, text, tag or match" value={input} onChange={(e) => setInput(e.target.value)} />
      </div>
      <div className="pager" role="status" aria-live="polite">
        <span className="num">
          {search && r.loading ? 'Searching…' : search ? `${formatCount(filtered)} of ${formatCount(total)} reasons match` : `${formatCount(total)} ${total === 1 ? 'reason' : 'reasons'}`}
        </span>
        {filtered > PAGE && (
          <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Button size="sm" iconOnly icon={ChevronLeft} aria-label="Previous reasons" disabled={page === 0} onClick={() => go(page - 1)} />
            <span className="num pager__range">
              {formatCount(from)}–{formatCount(to)} of {formatCount(filtered)}
            </span>
            <Button size="sm" iconOnly icon={ChevronRight} aria-label="Next reasons" disabled={page >= pages - 1} onClick={() => go(page + 1)} />
          </span>
        )}
      </div>
      {r.error && <p className="status status--err">{r.error}</p>}
      {r.data && r.data.items.length === 0 && (
        <p className="muted">
          No reasons match “<EvidenceText value={search} />”.
        </p>
      )}
      <div style={{ opacity: r.loading ? 0.6 : 1 }}>
        {r.data?.items.map((x) => (
          <article className="reason" key={x.index} aria-label={`Reason ${x.index + 1}`}>
            <div className="reason__head">
              <span className="meta num">#{formatCount(x.index + 1)}</span>
              {x.ruleName && (
                <span className="reason__rule">
                  <EvidenceText value={x.ruleName} />
                </span>
              )}
              {x.kind && <span className="badge badge--outline">{x.kind}</span>}
              {x.score !== undefined && <span className="badge num">Score {x.score}</span>}
              {x.ruleOff && (
                <span className="badge badge--outline reason__off" title="You hid the matches of this rule in this scan">
                  <Ic as={EyeOff} size={12} />
                  Matches hidden
                </span>
              )}
            </div>
            {x.ruleKey && onRule && (
              <div className="reason__actions" data-noselmenu>
                <Button size="sm" variant="ghost" icon={ListFilter} onClick={() => onRule(x.ruleKey!, 'show')} title="List only the findings of this rule">
                  Findings of this rule
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={x.ruleOff ? Eye : EyeOff}
                  onClick={() => onRule(x.ruleKey!, x.ruleOff ? 'on' : 'off')}
                  title={x.ruleOff ? 'Show the matches of this rule again in this scan' : 'Hide the matches of this rule in this scan: a finding leaves the list when the matches of every rule that matched it are hidden'}
                >
                  {x.ruleOff ? 'Show matches' : 'Hide matches'}
                </Button>
              </div>
            )}
            {x.summary && (
              <div className="reason__summary">
                <EvidenceText value={x.summary} />
              </div>
            )}
            {x.description && x.description !== x.summary && !x.summary.includes(x.description) && (
              <div className="reason__summary">
                <EvidenceText value={x.description} />
              </div>
            )}
            {(x.author || x.date) && (
              <div className="meta" style={{ marginTop: 2 }}>
                <EvidenceText value={[x.author, x.date].filter(Boolean).join(' · ')} />
              </div>
            )}
            {x.tags.length > 0 && (
              <div className="reason__tags">
                {x.tags.map((t) => (
                  <span key={t} className="badge badge--outline mono">
                    <EvidenceText value={t} />
                  </span>
                ))}
              </div>
            )}
            {x.references.length > 0 && (
              <ul className="reason__refs" aria-label="References">
                {x.references.map((ref, k) => (
                  <li key={k} className="meta mono">
                    <span>
                      <EvidenceText value={ref} />
                    </span>
                    <CopyButton text={ref} label="Copy reference" />
                  </li>
                ))}
              </ul>
            )}
            {x.matched.length > 0 && (
              <div className="matched">
                {x.matched.map((m, i) => (
                  <code key={i} title={m.field ? `${m.field} @ ${m.offset ?? '?'}` : undefined}>
                    {m.field ? <span className="faint">{m.field}{m.offset !== undefined ? `@${m.offset}` : ''} </span> : null}
                    <EvidenceText value={m.data} />
                  </code>
                ))}
                {x.matchedTotal > x.matched.length && <span className="meta">+{formatCount(x.matchedTotal - x.matched.length)} more matches (see Raw JSON)</span>}
              </div>
            )}
          </article>
        ))}
      </div>
      {filtered > PAGE && (
        <div className="pager" style={{ justifyContent: 'flex-end' }}>
          <Button size="sm" icon={ChevronLeft} disabled={page === 0} onClick={() => go(page - 1)}>
            Previous
          </Button>
          <Button size="sm" disabled={page >= pages - 1} onClick={() => go(page + 1)}>
            Next
            <Ic as={ChevronRight} />
          </Button>
        </div>
      )}
    </div>
  )
}
