import { Check, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleX, ClipboardCopy, LoaderCircle, RotateCcw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { cleanError } from '../../lib/hooks'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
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

const ROW = 30
const BOX = 320

/** A long list of paths in a box of its own: only the rows in view are drawn, so tens of thousands stay quick. */
function PathList({ paths }: { paths: string[] }) {
  const [top, setTop] = useState(0)
  const first = Math.max(0, Math.floor(top / ROW) - 5)
  const last = Math.min(paths.length, Math.ceil((top + BOX) / ROW) + 5)
  return (
    <div className="issuepaths" style={{ height: Math.min(BOX, paths.length * ROW) }} onScroll={(e) => setTop(e.currentTarget.scrollTop)} tabIndex={0} role="list" aria-label={plural(paths.length, 'affected object')}>
      <div style={{ height: paths.length * ROW, position: 'relative' }}>
        {paths.slice(first, last).map((p, k) => (
          <div key={first + k} role="listitem" style={{ position: 'absolute', top: (first + k) * ROW, left: 0, right: 0, height: ROW }}>
            <CopyValue value={p} label="path" mono />
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * The objects a group of issues names. The count is the real one; all of them can be shown and copied, which is what the tab is for:
 * which files were not examined (audit M-36). The group carries the first 200; the rest is asked for when wanted.
 */
function Affected({ runId, g }: { runId: string; g: IssueGroup }) {
  const total = g.affectedCount ?? g.affected.length
  const [all, setAll] = useState<string[]>()
  const [busy, setBusy] = useState<'show' | 'copy'>()
  const [note, setNote] = useState<{ ok: boolean; text: string }>()
  const fetchAll = async () => (all && all.length === total ? all : window.lab.issuePaths(runId, g.key).then((p) => (setAll(p), p)))
  const show = async () => {
    setBusy('show')
    setNote(undefined)
    try {
      await fetchAll()
    } catch (e) {
      setNote({ ok: false, text: `The paths could not be read: ${cleanError(e)}` })
    } finally {
      setBusy(undefined)
    }
  }
  const copy = async () => {
    setBusy('copy')
    setNote(undefined)
    try {
      const paths = await fetchAll()
      await window.lab.copy(paths.join('\n'))
      setNote({ ok: true, text: `Copied ${plural(paths.length, 'path')}, one per line.` })
    } catch (e) {
      setNote({ ok: false, text: `The paths could not be copied: ${cleanError(e)}` })
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <div>
      <div className="overline" style={{ marginBottom: 4 }}>
        Affected objects ({formatCount(total)})
      </div>
      {all ? <PathList paths={all} /> : g.affected.slice(0, 25).map((p) => <CopyValue key={p} value={p} label="path" mono />)}
      <div className="input-row" style={{ justifyContent: 'flex-start', marginTop: 4 }}>
        {!all && total > 25 && (
          <Button size="sm" variant="ghost" loading={busy === 'show'} onClick={() => void show()}>
            Show all {formatCount(total)}
          </Button>
        )}
        {total > 1 && (
          <Button size="sm" variant="ghost" icon={note?.ok ? Check : ClipboardCopy} loading={busy === 'copy'} onClick={() => void copy()}>
            Copy all paths
          </Button>
        )}
        {note && (
          <span className={`meta ${note.ok ? '' : 'status--err'}`} role="status">
            {note.text}
          </span>
        )}
      </div>
    </div>
  )
}

function Group({ g, runId }: { g: IssueGroup; runId: string }) {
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
          {g.affected.length > 0 && <Affected runId={runId} g={g} />}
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
  const [attempt, setAttempt] = useState(0)
  const r = useAsync(() => window.lab.issueGroups(run.config.id), [run.config.id, run.issueCount, run.state, attempt])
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
        {/* Loading, failed and empty are three different things: "no issues" is said only when the answer says so (audit L-74). */}
        {r.error && !r.data ? (
          <Banner
            tone="error"
            title="The scan issues could not be read"
            actions={
              <Button size="sm" icon={RotateCcw} onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </Button>
            }
          >
            {r.error}
          </Banner>
        ) : !r.data ? (
          <div className="status status--busy" role="status">
            <Ic as={LoaderCircle} className="spinner" />
            Reading the scan issues…
          </div>
        ) : groups.length === 0 ? (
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
                <Group key={g.key} g={g} runId={run.config.id} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
