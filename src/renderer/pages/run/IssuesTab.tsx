import { ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleX } from 'lucide-react'
import { useMemo, useState } from 'react'
import { formatDateTimeZone, formatCount, plural } from '../../../shared/format'
import type { IssueGroup } from '../../../shared/issues'
import type { RunSummary } from '../../../shared/types'
import { useAsync } from '../../lib/useAsync'
import { isFinished } from '../../lib/runs'
import { FilterChips } from '../../ui/Chips'
import { CopyValue } from '../../ui/CopyButton'
import { EvidenceText } from '../../ui/EvidenceText'
import { Ic } from '../../ui/Ic'

type LevelFilter = 'all' | 'error' | 'warning'
const ORIGIN_LABEL: Record<string, string> = { parser: 'Log reading', process: 'Process', launcher: 'Launch', user: 'Skipped by you' }
const isError = (g: IssueGroup) => g.level === 'Error' || g.level === 'Alert'
const categoryOf = (g: IssueGroup) => (g.origin === 'thor' ? g.module || 'THOR' : ORIGIN_LABEL[g.origin])

function Group({ g }: { g: IssueGroup }) {
  const [open, setOpen] = useState(false)
  const err = isError(g)
  const several = g.count > 1 || g.affected.length > 0 || g.items.some((i) => i.detail)
  return (
    <div className="igroup">
      <div className="igroup__row">
        <Ic as={err ? CircleX : CircleAlert} size={18} className={err ? 'status--err' : 'status--warn'} />
        <div style={{ minWidth: 0 }}>
          <div className="igroup__title">
            <EvidenceText value={g.title} />
          </div>
          <div className="igroup__meta">
            <span className={`badge ${err ? 'badge--alert' : 'badge--warning'}`}>{err ? 'Error' : g.level}</span>
            <span className="badge badge--outline">{categoryOf(g)}</span>
            {g.count > 1 && <span className="badge num">{formatCount(g.count)} occurrences</span>}
            <span className="meta">{g.count > 1 && g.firstTime !== g.lastTime ? `${formatDateTimeZone(g.firstTime)} – ${formatDateTimeZone(g.lastTime)}` : formatDateTimeZone(g.firstTime)}</span>
          </div>
        </div>
        {several && (
          <button className="disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Ic as={open ? ChevronDown : ChevronRight} />
            Details
          </button>
        )}
      </div>
      {open && (
        <div className="igroup__items">
          {g.affected.length > 0 && (
            <div>
              <div className="overline" style={{ marginBottom: 4 }}>
                Affected objects ({formatCount(g.affected.length)})
              </div>
              {g.affected.slice(0, 25).map((p) => (
                <CopyValue key={p} value={p} label="path" mono />
              ))}
              {g.affected.length > 25 && <div className="meta">+{formatCount(g.affected.length - 25)} more</div>}
            </div>
          )}
          {g.items.slice(0, 50).map((i) => (
            <div key={i.seq}>
              <div className="meta num">{formatDateTimeZone(i.time)}</div>
              {i.message !== g.title && (
                <div className="igroup__detail">
                  <EvidenceText value={i.message} />
                </div>
              )}
              {i.detail && (
                <div className="igroup__detail">
                  <EvidenceText value={i.detail} keepLayout />
                </div>
              )}
            </div>
          ))}
          {g.count > g.items.length && <div className="meta">+{formatCount(g.count - g.items.length)} more occurrences</div>}
        </div>
      )}
    </div>
  )
}

/** Operational problems and coverage limits. Never filtered by the severity chosen in Findings. */
export function IssuesTab({ run }: { run: RunSummary }) {
  const [level, setLevel] = useState<LevelFilter>('all')
  // Grouped in the main process, with a capped number of occurrences per group: a scan can have hundreds of thousands of issues.
  const r = useAsync(() => window.lab.issueGroups(run.config.id), [run.config.id, run.issueCount, run.state])
  const groups = useMemo(() => r.data ?? [], [r.data])
  const errors = groups.filter(isError).reduce((n, g) => n + g.count, 0)
  const warnings = groups.filter((g) => !isError(g)).reduce((n, g) => n + g.count, 0)
  const shown = groups.filter((g) => level === 'all' || (level === 'error' ? isError(g) : !isError(g)))

  return (
    <div className="tabscroll">
      <div className="tabcols">
        <div>
          <h2 className="h2">Scan issues</h2>
          <p className="muted" style={{ marginTop: 2 }}>
            Problems and limits that affected how thoroughly THOR could examine the evidence. These are separate from findings.
          </p>
        </div>
        {groups.length === 0 ? (
          <div className={`status ${isFinished(run.state) ? 'status--ok' : 'status--busy'}`}>
            <Ic as={CircleCheck} />
            {isFinished(run.state) ? 'No scan issues were reported.' : 'No scan issues so far.'}
          </div>
        ) : (
          <>
            <FilterChips<LevelFilter>
              label="Filter scan issues"
              value={level}
              onChange={setLevel}
              options={[
                { value: 'all', label: 'All', count: errors + warnings },
                { value: 'error', label: 'Errors', count: errors },
                { value: 'warning', label: 'Warnings', count: warnings }
              ]}
            />
            <div role="list" aria-label={plural(errors + warnings, 'scan issue')}>
              {shown.map((g) => (
                <Group key={g.key} g={g} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
