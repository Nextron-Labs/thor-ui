import { Check, Cpu, Minus, Plus, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { formatThreads, plural } from '../../shared/format'
import { cpuCeiling, cpuFloor, fairShare, oversubscribed } from '../../shared/resources'
import { cleanError } from '../lib/hooks'
import { runningTotals } from '../lib/resources'
import { useLab } from '../lib/store'
import { Button } from './Button'
import { Ic } from './Ic'

/**
 * The CPU budget: how many threads' worth of the computer all scans may use together. Changing it takes effect at once, also for
 * scans that are already running (THOR's CPU limit is set over the command channel). A scan with automatic threads starts with its share
 * of it. THOR cannot change the thread count of a running scan, so running scans share the CPU limit instead: the more scans, the less
 * each one gets, without any scan having to be touched.
 */
export function CpuBudget() {
  const { settings, capabilities, runs, saveSettings } = useLab()
  const cores = capabilities.cpuCores
  const budget = settings.threadBudget
  const [text, setText] = useState(String(budget))
  const [note, setNote] = useState<{ tone: 'ok' | 'err'; text: string }>()
  const latest = useRef({ settings, runs })
  latest.current = { settings, runs }

  useEffect(() => setText(String(budget)), [budget])
  const n = Number(text)
  const valid = /^\d+$/.test(text) && n >= 1 && n <= cores

  // Applied shortly after the last edit, so typing "12" does not briefly set the budget to 1.
  useEffect(() => {
    if (!valid || n === budget) return
    const t = window.setTimeout(async () => {
      try {
        await saveSettings({ ...latest.current.settings, threadBudget: n })
        const reached = runningTotals(latest.current.runs).connected.length
        setNote({ tone: 'ok', text: reached > 0 ? `Applied to ${plural(reached, 'running scan')}` : 'Saved' })
      } catch (e) {
        // Not saved: the field shows the budget that applies, not the one that was refused (audit L-48).
        setText(String(latest.current.settings.threadBudget))
        setNote({ tone: 'err', text: `Not changed: ${cleanError(e)}` })
      }
    }, 500)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text])
  useEffect(() => {
    if (!note) return
    const t = window.setTimeout(() => setNote(undefined), 4000)
    return () => window.clearTimeout(t)
  }, [note])

  const step = (d: number) => setText(String(Math.min(cores, Math.max(1, (valid ? n : budget) + d))))
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      step(e.key === 'ArrowUp' ? 1 : -1)
    }
  }

  const { running, cpuInUse, fixed } = runningTotals(runs)
  const over = oversubscribed(running.map((r) => r.config.threads), cores)
  const ceiling = cpuCeiling(budget, cores)
  const floor = cpuFloor(budget, cores)

  return (
    <section className="budget" aria-label="CPU budget">
      <div className="budget__control">
        <span className="budget__label">
          <Ic as={Cpu} />
          CPU budget
        </span>
        <div className="stepper" role="group" aria-label="CPU budget in threads">
          <Button size="sm" iconOnly icon={Minus} aria-label="One thread fewer" disabled={valid && n <= 1} onClick={() => step(-1)} />
          <input
            className="input input--num stepper__input"
            inputMode="numeric"
            aria-label="Threads"
            aria-invalid={!valid || undefined}
            value={text}
            onChange={(e) => setText(e.target.value.trim())}
            onKeyDown={onKey}
          />
          <Button size="sm" iconOnly icon={Plus} aria-label="One thread more" disabled={valid && n >= cores} onClick={() => step(1)} />
        </div>
        <span className="meta">
          of {cores} {cores === 1 ? 'core' : 'cores'} · {ceiling}% of this computer
        </span>
      </div>
      <div className="budget__status" aria-live="polite">
        {!valid ? (
          <span className="status status--err">Enter a whole number from 1 to {cores}</span>
        ) : (
          <>
            {running.length > 0 ? (
              <span className="num">
                {running.length === 1 ? '1 scan running' : `${running.length} scans share the budget, about ${formatThreads(Math.round(fairShare(budget, running.length) * 10) / 10)} threads each`}
                {cpuInUse !== undefined && <> · using {formatThreads(Math.round(cpuInUse * 10) / 10)} threads now</>}
              </span>
            ) : (
              <span className="muted">Applies to the next scan and to every scan that is running.</span>
            )}
            {over && (
              <span className="status status--warn" role="status">
                <Ic as={TriangleAlert} />
                {over.threads} threads are set across {plural(over.scans, 'running scan')}, but this computer has {over.cores} {over.cores === 1 ? 'core' : 'cores'}. The scans share the CPU budget, so each runs slower than it would alone.
              </span>
            )}
            {floor && (
              <span className="meta">
                THOR cannot be held below {floor.limit}% of the CPU, so up to {formatThreads(Math.round(floor.cores * 10) / 10)} threads’ worth is used, more than the budget.
              </span>
            )}
            {fixed.length > 0 && (
              <span className="meta" title={fixed[0].resources?.controlNote}>
                {plural(fixed.length, 'running scan')} cannot be adjusted while {fixed.length === 1 ? 'it runs' : 'they run'}; {fixed.length === 1 ? 'it keeps' : 'they keep'} the limit {fixed.length === 1 ? 'it' : 'they'} started with.
              </span>
            )}
            {note && (
              <span className={`status ${note.tone === 'ok' ? 'status--ok' : 'status--err'}`} role="status">
                {note.tone === 'ok' && <Ic as={Check} />}
                {note.text}
              </span>
            )}
          </>
        )}
      </div>
    </section>
  )
}
