import { cleanError } from '../../lib/hooks'
import { Hourglass, SkipForward } from 'lucide-react'
import { useState } from 'react'
import { formatBytes, formatDuration } from '../../../shared/format'
import type { RunSummary, WorkerLevel, WorkerSnapshot } from '../../../shared/types'
import { currentAction, currentLevel, describeWorker, isDirectoryWalk, paceOf, skipTarget } from '../../../shared/workers'
import { useNow } from '../../lib/hooks'
import { useAsync } from '../../lib/useAsync'
import { HangingBadge } from '../../ui/Badges'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/Dialog'
import { Ic } from '../../ui/Ic'
import { BreakablePath } from '../../ui/BreakablePath'
import { PathText } from '../../ui/PathText'

interface Target {
  levels: WorkerLevel[]
  /** Index of the level that will be skipped; the choices are the levels of this worker. */
  chosen: number
}

/**
 * What every busy thread is working on right now, longest first, with the means to skip an element a thread is stuck on. THOR has
 * no setting for a time limit per element, so a person decides; an element that has been in progress for 15 minutes is marked
 * "Hanging?". Skipping stops THOR's work on that one element (and what is inside it) and the scan carries on. The skipped element is
 * not scanned, which is recorded as a scan issue.
 */
export function WorkersPanel({ run }: { run: RunSummary }) {
  const id = run.config.id
  const now = useNow(true)
  const [bump, setBump] = useState(0)
  // Read again every two seconds; the previous table stays until the new one arrives.
  const snap = useAsync(() => window.lab.workers(id), [id, run.state, Math.floor(now / 2000), bump])
  const [target, setTarget] = useState<Target | null>(null)
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string }>()
  const [busy, setBusy] = useState(false)

  const data = snap.data
  const workers = data?.workers ?? []
  // The thread that walks the directory tree queues the files for the others; it is not one of the scan threads.
  const walks = workers.filter(isDirectoryWalk).length
  const starting = run.progress.phase === 'Initializing' || !run.progress.reporting
  // THOR names the step a thread is on only while it is in the progress file, which most elements finish before; show the column when it helps.
  const anyAction = workers.some((w) => currentAction(w))

  const open = (w: WorkerSnapshot) => {
    setOutcome(undefined)
    setTarget({ levels: w.levels, chosen: skipTarget(w) })
  }
  const skip = async () => {
    const level = target?.levels[target.chosen]
    if (!level?.taskId) return
    setBusy(true)
    try {
      const r = await window.lab.skip(id, level.taskId)
      setOutcome(r.ok ? { ok: true, text: `Skipping ${level.element}. THOR is stopping its work on it; the scan continues.` } : { ok: false, text: r.error ?? 'THOR could not skip it.' })
    } catch (e) {
      // A refused request is said, not swallowed with the dialog (audit L-74).
      setOutcome({ ok: false, text: `${level.element} could not be skipped: ${cleanError(e)}` })
    } finally {
      setBusy(false)
      setTarget(null)
      setBump((n) => n + 1)
    }
  }
  const chosen = target?.levels[target.chosen]
  const inside = target && chosen ? target.levels.length - 1 - target.chosen : 0
  // Only elements can be skipped; THOR's own work that a thread is in the middle of (opening an archive) is inside the element, not a choice.
  const choices = target ? target.levels.flatMap((l, i) => (l.taskId ? [i] : [])) : []

  return (
    <section aria-labelledby="workers-h">
      <div className="chartsection__head">
        <h2 className="h2" id="workers-h">
          What the threads are doing
        </h2>
        {data && workers.length > 0 && (
          <span className="meta num">
            {workers.length - walks} of {run.config.threads} threads busy{walks > 0 ? ', and the directory walk' : ''}
          </span>
        )}
      </div>
      {outcome && (
        <div style={{ marginBottom: 'var(--s-3)' }}>
          <Banner tone={outcome.ok ? 'success' : 'warning'}>{outcome.text}</Banner>
        </div>
      )}
      {workers.length === 0 ? (
        <p className="muted">
          {!data && snap.loading ? '' : starting ? 'THOR is starting up. The threads appear here once it begins to scan.' : 'No thread is busy at this moment.'}
        </p>
      ) : (
        <>
          <table className="table filetable workers">
            <caption className="sr-only">Elements THOR is working on, longest running first</caption>
            <thead>
              <tr>
                <th scope="col">Working on</th>
                <th scope="col" style={{ width: 150 }}>
                  Running for
                </th>
                {anyAction && (
                  <th scope="col" style={{ width: 170 }}>
                    Doing
                  </th>
                )}
                <th scope="col" style={{ width: 112 }}>
                  <span className="sr-only">Skip</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {workers.map((w, n) => {
                const cur = currentLevel(w)!
                const d = describeWorker(w)
                // THOR's own work is not slow or hanging because it goes on: the walk lasts as long as the directory tree is long.
                const pace = cur.internal ? 'normal' : paceOf(cur.startedAt, now)
                const age = Math.max(0, now - Date.parse(cur.startedAt))
                const skipping = w.levels.some((l) => l.skipping)
                const skipAt = skipTarget(w)
                const skippable = data!.canSkip && skipAt >= 0 && !skipping
                // Without an element there is nothing to skip, and no button.
                const nothingToSkip = data!.canSkip && skipAt < 0
                const skipName = skipAt >= 0 ? w.levels[skipAt].element : d.title
                return (
                  <tr key={w.levels.find((l) => l.taskId)?.taskId ?? `${cur.element}@${cur.startedAt}#${n}`} className={pace === 'hanging' ? 'row--hanging' : undefined}>
                    <td>
                      <PathText value={d.title} />
                      {(d.context || cur.size !== undefined) && (
                        <div className="meta">{[d.context, cur.size !== undefined ? formatBytes(cur.size) : undefined].filter(Boolean).join(' · ')}</div>
                      )}
                    </td>
                    <td>
                      <span className={`num ${pace === 'normal' ? '' : 'status--warn'}`}>{formatDuration(age)}</span>
                      {pace === 'hanging' && (
                        <div style={{ marginTop: 4 }}>
                          <HangingBadge />
                        </div>
                      )}
                    </td>
                    {anyAction && <td className="muted">{currentAction(w) ?? '–'}</td>}
                    <td title={nothingToSkip ? 'THOR’s own work, not a file: there is nothing to skip' : undefined}>
                      {nothingToSkip ? (
                        <span className="sr-only">Cannot be skipped: this is THOR’s own work, not a file.</span>
                      ) : (
                        <Button
                          size="sm"
                          variant={pace === 'hanging' ? 'dangerOutline' : 'secondary'}
                          icon={skipping ? Hourglass : SkipForward}
                          disabled={!skippable}
                          aria-label={skipping ? `Skipping ${skipName}` : `Skip ${skipName}`}
                          title={skipping ? 'THOR is stopping its work on this element' : data!.canSkip ? 'Stop working on this element and carry on with the rest of the scan' : (data!.reason ?? 'Not available')}
                          onClick={() => open(w)}
                        >
                          {skipping ? 'Skipping…' : 'Skip'}
                        </Button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="meta" style={{ marginTop: 'var(--s-2)' }}>
            {data!.canSkip
              ? 'THOR has no time limit for a single element. If a thread has been on one element for a long time and nothing moves, skipping it lets the rest of the scan finish. A skipped element is not scanned, and is listed under Scan issues.' +
                (workers.some((w) => skipTarget(w) < 0) ? ' An internal task is THOR’s own work for the scan (reading the directory tree, collecting information on files), not a file, and cannot be skipped: ending the walk would leave the files it has not reached unscanned.' : '')
              : `Elements cannot be skipped for this scan: ${data!.reason}`}
          </p>
        </>
      )}
      {target && chosen && (
        <ConfirmDialog
          title="Skip this element?"
          confirmLabel={busy ? 'Skipping…' : 'Skip element'}
          confirmDisabled={busy}
          cancelLabel="Keep waiting"
          onClose={() => setTarget(null)}
          onConfirm={() => void skip()}
        >
          <p style={{ marginBottom: 'var(--s-3)' }}>THOR stops working on it and carries on with the rest of the scan.</p>
          {choices.length > 1 ? (
            <fieldset className="skipscope">
              <legend className="overline">What to skip</legend>
              {[...choices].reverse().map((i) => {
                const l = target.levels[i]
                const last = i === target.levels.length - 1
                return (
                  <label key={l.taskId ?? i} className="skipscope__opt">
                    <input type="radio" name="skip-scope" checked={target.chosen === i} onChange={() => setTarget({ ...target, chosen: i })} />
                    <span>
                      <BreakablePath className="mono skipscope__path" value={l.element} />
                      <span className="meta">
                        {last ? ' Only this element' : ' This and everything inside it'}
                        {` · running for ${formatDuration(Math.max(0, now - Date.parse(l.startedAt)))}`}
                      </span>
                    </span>
                  </label>
                )
              })}
            </fieldset>
          ) : (
            <>
              <p>
                <BreakablePath className="mono skipscope__path" value={chosen.element} />
              </p>
              <p className="meta">
                Running for {formatDuration(Math.max(0, now - Date.parse(chosen.startedAt)))}
                {chosen.size !== undefined ? ` · ${formatBytes(chosen.size)}` : ''}
              </p>
            </>
          )}
          <p style={{ marginTop: 'var(--s-3)' }}>
            {inside > 0 ? `Everything inside it is skipped as well. ` : ''}
            It is not scanned, or only partly. THOR does not log a skipped element, so this application records it under Scan issues, and the scan is shown as completed with issues.
          </p>
        </ConfirmDialog>
      )}
    </section>
  )
}
